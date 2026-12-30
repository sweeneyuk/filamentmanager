const mqtt = require('mqtt');
const { db, allQuery, getQuery, runQuery } = require('./database');
const { getPrinterEnergyUsage, getEnergyRate } = require('./ha');
const { getBambuVariantId } = require('./bambuCatalog');
const { createAmsSync, ROLL_ID_WAIT_MS } = require('./amsSync');
const { broadcastArchiveUpdated, broadcastSpoolUpdated, broadcastSpoolAdded } = require('./broadcast');
const fs = require('fs');
const path = require('path');
const { savePrintFile, loadUsage } = require('./printFile');
const { detectPlateNumber } = require('./ftp');
const { writeThumbnail, reuseThumbnail } = require('./thumbnails');
const { rememberVideos, waitForTimelapse } = require('./timelapse');
const { settleUsage } = require('./settleUsage');
const { findTakeoverSource } = require('./takeover');
const { usageUpTo } = require('./gcodeUsage');
const { mergePurifier, unknownApsKeys } = require('./purifier');
const { createPrintAlerts, RUNOUT_STAGE } = require('./printAlerts');
const { sendAlert } = require('./push');
const loggedApsKeys = new Set();

const clients = {}; // printer_id -> mqtt client
const amsDataMap = {}; // printer_id -> ams data
const printStates = {}; // printer_id -> state
let ioInstance = null;

const alerts = createPrintAlerts({
  allQuery,
  getQuery,
  sendAlert,
  unitsOf: (pid) => amsDataMap[pid],
  printerCount: () => Object.keys(printStates).length,
  onChange: (pid, state) => ioInstance?.emit('print_state_update', { printer_id: pid, state }),
});
const logAlertError = (err) => console.error('[ALERTS]', err.message);

const IDLE_STATE = () => ({
  status: 'IDLE',
  name: '',
  progress: 0,
  remainingTime: 0,
  startTime: null,
  startEnergy: undefined,
  currentEnergy: 0,
  currentEnergyCost: 0,
  energyRate: 0,
  predictedWeights: [],
  slicerFilaments: [],
  layerFilamentMap: null,
  layerCounts: null,
  rawMappingTrays: [],
  validMappingTrays: [],
  activeSlotTrays: {},
  initialAssignments: {},
  takeoverMap: {},
  runoutSpools: {},
  spoolDeductedGrams: {},
  slotDeductedGrams: {},
  totalGramsDeducted: 0,
  maxLayerReached: -1,
  usageTable: null,
  activeTrays: [],
  trayProgress: {},
  lastTrackedProgress: 0,
  takeovers: [],
  spoolWarnings: [],
  currentTrayId: null,
  lastFeedingTrayId: null,
  activeExtruder: 0,
  extruderInfo: null,
  sawRunoutStage: false,
  nozzleTemp: 0,
  nozzleTarget: 0,
  nozzleLeftTemp: undefined,
  nozzleRightTemp: undefined,
  nozzleLeftTarget: undefined,
  nozzleRightTarget: undefined,
  bedTemp: 0,
  bedTarget: 0,
  chamberTemp: 0,
  chamberTarget: 0,
  light: false,
  layerNum: 0,
  totalLayerNum: 0,
  stage: 'Idle',
  activeGcodeFile: null,
  purifier: null,
  raw: null
});

// Helper to decode packed or scaled temperature telemetry (e.g. CTC chamber heater, packed dual nozzle)
const decodeTemperature = (val, explicitTarget = 0) => {
  if (val === undefined || val === null) return { temp: undefined, target: explicitTarget || 0 };
  val = Number(val);
  if (isNaN(val)) return { temp: 0, target: explicitTarget || 0 };
  if (val <= 150) return { temp: val, target: explicitTarget || 0 };

  // 32-bit packed: uint16 current, uint16 target (e.g. (50 << 16) | 35 = 3276835)
  if (val > 65535) {
    const low16 = val & 0xFFFF;
    const high16 = (val >> 16) & 0xFFFF;
    if (low16 <= 150 && high16 <= 150) {
      if (explicitTarget && explicitTarget === low16) {
        return { temp: high16, target: low16 };
      }
      return { temp: low16, target: high16 };
    }
  }

  // 16-bit packed: uint8 current, uint8 target (e.g. (50 << 8) | 35 = 12835)
  const low8 = val & 0xFF;
  const high8 = (val >> 8) & 0xFF;
  if (low8 <= 150 && high8 <= 150 && (high8 > 0 || low8 > 0)) {
    if (explicitTarget && explicitTarget === low8) {
      return { temp: high8, target: low8 };
    }
    return { temp: low8, target: high8 };
  }

  // Millidegrees (e.g. 35000 -> 35)
  if (val <= 150000 && (val / 1000) <= 150) {
    return { temp: Math.round(val / 1000), target: explicitTarget || 0 };
  }

  // Fallback mask to lower 16 bits
  return { temp: val & 0xFFFF, target: explicitTarget || ((val >> 16) & 0xFFFF) || 0 };
};

const PRINT_STAGES = {
  "-1": "Idle", "0": "Printing", "1": "Auto Bed Leveling", "2": "Heating Bed", "3": "Sweeping XY Mech Mode",
  "4": "Changing Filament", "5": "M400 Pause", "6": "Paused (Filament Runout)", "7": "Heating Hotend",
  "8": "Calibrating Extrusion", "9": "Scanning Bed Surface", "10": "Inspecting First Layer", "11": "Identifying Build Plate",
  "12": "Calibrating Micro Lidar", "13": "Homing Toolhead", "14": "Cleaning Nozzle Tip", "15": "Checking Extruder Temp",
  "16": "Paused (User)", "17": "Pause (Front Cover Falling)", "18": "Calibrating Micro Lidar", "19": "Calibrating Extrusion Flow",
  "20": "Paused (Nozzle Temp Malfunction)", "21": "Paused (Bed Temp Malfunction)"
};

const disconnectPrinter = (id) => {
  if (clients[id]) {
    clients[id].end();
    delete clients[id];
  }
  delete printStates[id];
  delete amsDataMap[id];
};

const FULL_STATUS_INTERVAL_MS = 10 * 60 * 1000;

const requestFullStatus = (client, serial) => {
  if (!client.connected) return;
  const request = { pushing: { sequence_id: '0', command: 'pushall', version: 1, push_target: 1 } };
  client.publish(`device/${serial}/request`, JSON.stringify(request), (err) => {
    if (err) console.warn(`[MQTT] Full status request to ${serial} failed:`, err.message);
  });
};

const connectPrinter = (printer) => {
  const { id, ip, serial, access_code, name } = printer;
  
  disconnectPrinter(id);
  
  if (!ip || !serial || !access_code) {
    console.log(`[MQTT] Printer ${id} (${name}) missing credentials.`);
    return;
  }

  printStates[id] = IDLE_STATE();
  printStates[id].isFirstPayload = true;
  amsDataMap[id] = {};

  const brokerUrl = `mqtts://${ip}:8883`;
  console.log(`[MQTT] Connecting to printer ${id} (${name}) at ${brokerUrl}...`);

  const client = mqtt.connect(brokerUrl, {
    username: 'bblp',
    password: access_code,
    rejectUnauthorized: false,
    reconnectPeriod: 5000,
  });

  clients[id] = client;

  // Delta reports leave some fields out (such as the E1 purifier's filter usage),
  // so ask for a full report now and then. This only reads state; it changes nothing.
  const fullStatusTimer = setInterval(() => requestFullStatus(client, serial), FULL_STATUS_INTERVAL_MS);
  client.on('end', () => clearInterval(fullStatusTimer));

  client.on('connect', () => {
    console.log(`[MQTT] Connected to printer ${id} (${name}).`);
    client.subscribe(`device/${serial}/report`);
    requestFullStatus(client, serial);
  });

  client.on('message', async (topic, message) => {
    try {
      const payload = JSON.parse(message.toString());
      if (payload.print) {
        handlePrintStatus(printer, payload.print);
      }
    } catch (err) {
      console.error(`[MQTT] Error parsing message from printer ${id}:`, err);
    }
  });

  client.on('error', (err) => {
    console.error(`[MQTT] Connection error for printer ${id}:`, err.message);
  });
};

const reconnectPrinter = (id, printer) => {
  printer.id = id;
  connectPrinter(printer);
};

const connectMqtt = async () => {
  try {
    const printers = await allQuery('SELECT * FROM printers');
    for (const printer of printers) {
      connectPrinter(printer);
    }
  } catch (err) {
    console.error('[MQTT] Failed to load printers from DB:', err.message);
  }
};

/**
 * Synchronize state.activeSlotTrays so each slicer filament slot (0..N-1) is accurately mapped
 * to its physical AMS tray ID, handling non-contiguous project filament IDs and dual-nozzle setups.
 */
const syncSlotTrays = (pid, state) => {
  if (!state.activeSlotTrays) state.activeSlotTrays = {};
  const numSlots = Math.max(
    state.slicerFilaments?.length || 0,
    state.predictedWeights?.length || 0,
    state.validMappingTrays?.length || 0
  );
  if (numSlots === 0) return;

  const rawTrays = state.rawMappingTrays || [];
  const validTrays = state.validMappingTrays || [];
  const amsList = amsDataMap[pid] || [];

  for (let slotIdx = 0; slotIdx < numSlots; slotIdx++) {
    // Do not overwrite if this slot was already redirected by a confirmed auto-refill takeover
    const currentMapped = state.activeSlotTrays[slotIdx];
    if (currentMapped && state.takeoverMap) {
      if (state.takeoverMap[currentMapped]) {
        // currentMapped is the takeover tray; keep it
        continue;
      }
      const takeoverToTray = Object.keys(state.takeoverMap).find(to => state.takeoverMap[to] === currentMapped);
      if (takeoverToTray) {
        state.activeSlotTrays[slotIdx] = takeoverToTray;
        continue;
      }
    }

    const fil = state.slicerFilaments?.[slotIdx];
    const projIdx = (fil && fil.id !== undefined) ? parseInt(fil.id, 10) - 1 : -1;

    let resolvedTray = null;

    // 1. If rawMappingTrays is indexed by project filament ID and has more slots than the plate's used filaments
    if (projIdx >= 0 && rawTrays.length > (state.slicerFilaments?.length || 0) && rawTrays[projIdx]) {
      resolvedTray = rawTrays[projIdx];
    }
    // 2. Otherwise if validTrays has a direct 1-to-1 positional entry
    else if (validTrays[slotIdx]) {
      resolvedTray = validTrays[slotIdx];
    }
    // 3. Fallback to rawTrays[projIdx] if present
    else if (projIdx >= 0 && rawTrays[projIdx]) {
      resolvedTray = rawTrays[projIdx];
    }
    // 4. Fallback: match by slicer filament material type & hex colour against loaded AMS trays
    else if (fil && (fil.type || fil.color) && Array.isArray(amsList)) {
      const targetType = (fil.type || '').toUpperCase().trim();
      const targetHex = (fil.color || '').replace('#', '').substring(0, 6).toUpperCase();
      const usedTrays = new Set(Object.values(state.activeSlotTrays));

      let bestTray = null;
      for (const unit of amsList) {
        if (!Array.isArray(unit.tray)) continue;
        for (const t of unit.tray) {
          if (!t.tray_type) continue;
          const tId = `${unit.id}-${t.id}`;
          const tType = (t.tray_type || '').toUpperCase().trim();
          const tHex = (t.tray_color || '').replace('#', '').substring(0, 6).toUpperCase();
          if (targetType && tType === targetType && targetHex && tHex === targetHex) {
            if (!usedTrays.has(tId)) {
              bestTray = tId;
              break;
            } else if (!bestTray) {
              bestTray = tId;
            }
          }
        }
        if (bestTray && !usedTrays.has(bestTray)) break;
      }
      if (bestTray) resolvedTray = bestTray;
    }

    if (resolvedTray) {
      state.activeSlotTrays[slotIdx] = resolvedTray;
      if (state.activeTrays && !state.activeTrays.includes(resolvedTray)) {
        state.activeTrays.push(resolvedTray);
      }
    }
  }
};

const CANCEL_PRINT_ERROR = 50348044; // Bambu: "print task was cancelled" (0x0300400C)
const FILE_RETRY_MS = () => parseInt(process.env.FM_FILE_RETRY_MS || '15000', 10);

// Follow auto-refill takeovers back to the tray a slot started on (settleUsage re-applies them per layer).
const originalTray = (state, tray) => {
  const seen = new Set();
  let t = tray;
  while (t && state.takeoverMap?.[t] && !seen.has(t)) { seen.add(t); t = state.takeoverMap[t]; }
  return t;
};

/**
 * Tray for each filament the print uses, resolved from live state.
 * Keys are project filament indices (G-code table) or slicer slot indices (slicer fallback).
 * Returns { trays, confident } — confident entries come from a real mapping, not a guess.
 */
const resolveTrays = (state, { table, slicer }) => {
  const trays = {};
  const confident = {};
  const slicerFilaments = slicer?.filaments || state.slicerFilaments || [];
  const guess = state.validMappingTrays?.length === 1 ? state.validMappingTrays[0] : (state.activeTrays?.[0] || state.currentTrayId || null);
  if (table && table.layers) {
    for (const f of Object.keys(table.totals || {})) {
      const i = slicerFilaments.findIndex(x => x && x.id !== undefined && parseInt(x.id, 10) - 1 === Number(f));
      const fromSlot = i !== -1 ? state.activeSlotTrays?.[i] : null;
      const fromMapping = state.rawMappingTrays?.[f];
      const tray = fromSlot || fromMapping;
      if (tray) { trays[f] = originalTray(state, tray); confident[f] = true; }
      else if (guess) trays[f] = guess;
    }
  } else {
    (slicer?.weights || state.predictedWeights || []).forEach((_, i) => {
      const tray = state.activeSlotTrays?.[i] || state.activeTrays?.[i];
      if (tray) { trays[i] = originalTray(state, tray); confident[i] = true; }
      else if (i === 0 && guess) trays[i] = guess;
    });
  }
  return { trays, confident };
};

// Trays for the spool check: a guess is only good enough when the print uses one filament.
const confidentTrays = (state) => {
  const { trays, confident } = resolveTrays(state, { table: state.usageTable, slicer: null });
  const filaments = state.usageTable ? Object.keys(state.usageTable.totals || {}).length : (state.predictedWeights || []).length;
  return Object.fromEntries(Object.entries(trays).filter(([k]) => confident[k] || filaments === 1));
};

// Store confidently-known trays on the archive so a restart can still settle correctly.
const persistTrays = async (state) => {
  const archiveId = state.archiveId;
  if (!archiveId || (!state.usageTable && !state.predictedWeights?.length)) return;
  const { trays, confident } = resolveTrays(state, { table: state.usageTable, slicer: null });
  const known = Object.fromEntries(Object.entries(trays).filter(([k]) => confident[k]));
  const json = JSON.stringify(known);
  if (!Object.keys(known).length || json === state.persistedTrays) return;
  state.persistedTrays = json;
  try {
    const row = await getQuery('SELECT filament_trays FROM archives WHERE id = ?', [archiveId]);
    const merged = { ...(row?.filament_trays ? JSON.parse(row.filament_trays) : {}), ...known };
    await runQuery('UPDATE archives SET filament_trays = ? WHERE id = ?', [JSON.stringify(merged), archiveId]);
  } catch (_) {}
};

/**
 * Live grams for display (Print Status, Stream Deck). Never writes to spools.
 */
const updateLiveUsage = (state) => {
  let total = 0;
  if (state.usageTable) {
    const used = (state.maxLayerReached ?? -1) >= 0 ? usageUpTo(state.usageTable, state.maxLayerReached) : {};
    state.slotDeductedGrams = used;
    total = Object.values(used).reduce((a, b) => a + b, 0);
  } else if (state.predictedWeights?.length) {
    const sum = state.predictedWeights.reduce((a, b) => a + (b || 0), 0);
    total = sum * Math.min(1, Math.max(0, (state.progress || 0) / 100));
  }
  state.totalGramsDeducted = total;
};

/**
 * Save the print file and load its usage table. Retries while the printer is still writing it.
 * Resolves when usage is loaded or attempts are exhausted.
 */
const loadPrintUsage = async (printer, state, printData, archiveId) => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (state.archiveId !== archiveId) return; // a different print has started
    const res = await savePrintFile(printer, { gcodeFile: printData.gcode_file, subtaskName: printData.subtask_name, fileName: state.printFileName, archiveId });
    if (state.archiveId !== archiveId) return;
    if (res.filePath) {
      state.usageTable = res.table;
      state.predictedWeights = res.slicer?.weights || [];
      state.slicerFilaments = res.slicer?.filaments || [];
      state.layerFilamentMap = res.slicer?.layerMap || null;
      state.layerCounts = res.slicer?.layerCounts || null;
      state.activeGcodeFile = res.filePath;
      syncSlotTrays(printer.id, state);
      persistTrays(state);
      if (res.thumbnailBuffer && !state.thumbnailPath) {
        try {
          state.thumbnailPath = writeThumbnail(res.thumbnailBuffer);
          await runQuery('UPDATE archives SET thumbnail_path = ? WHERE id = ?', [state.thumbnailPath, archiveId]);
          broadcastArchiveUpdated(archiveId);
        } catch (e) { console.log(`[MQTT ${printer.id}] Thumbnail save failed:`, e.message); }
      }
      updateLiveUsage(state);
      console.log(`[MQTT ${printer.id}] Print usage loaded from ${state.usageTable ? 'G-code' : 'slicer weights'}`);
      return;
    }
    if (attempt < 3) {
      console.log(`[MQTT ${printer.id}] Print file not found (attempt ${attempt}), retrying...`);
      await new Promise(r => setTimeout(r, attempt * FILE_RETRY_MS()));
    }
  }
  console.log(`[MQTT ${printer.id}] No print file found; filament usage will be unknown for this print.`);
};

const captureArchiveMedia = async (printer, archiveId, archivedState, durationSeconds) => {
  let rtspSuccessPath = null;
  try {
    const { captureCameraSnapshot } = require('./camera');
    rtspSuccessPath = await captureCameraSnapshot(printer, archiveId);
    if (rtspSuccessPath) {
      db.run('UPDATE archives SET photo_path = ? WHERE id = ?', [rtspSuccessPath, archiveId]);
      const path = require('path');
      const absolutePhotoPath = path.join(__dirname, 'data', rtspSuccessPath.replace(/^\//, ''));
      const absoluteThumbPath = archivedState.thumbnailPath ? path.join(__dirname, 'data', archivedState.thumbnailPath.replace(/^\//, '')) : null;
      const { analyzePrint } = require('./ai');
      const aiResult = await analyzePrint(absolutePhotoPath, absoluteThumbPath, archivedState.name, durationSeconds);
      if (aiResult) {
        db.run('UPDATE archives SET ai_analysis = ? WHERE id = ?', [JSON.stringify(aiResult), archiveId]);
      }
      broadcastArchiveUpdated(archiveId);
    }
  } catch (camErr) {}

  const timelapse = await waitForTimelapse(printer, archiveId).catch(() => null);
  if (!timelapse || rtspSuccessPath) return;
  // No camera picture: use the end of the video instead.
  try {
    const { extractFrameFromMp4 } = require('./camera');
    const photoPath = `/media/${archiveId}_photo.jpg`;
    const extracted = await extractFrameFromMp4(timelapse.localPath, path.join(__dirname, 'data', photoPath));
    if (!extracted) return;
    await runQuery('UPDATE archives SET photo_path = ? WHERE id = ?', [photoPath, archiveId]);
    const absoluteThumbPath = archivedState.thumbnailPath ? path.join(__dirname, 'data', archivedState.thumbnailPath.replace(/^\//, '')) : null;
    const { analyzePrint } = require('./ai');
    const aiResult = await analyzePrint(extracted, absoluteThumbPath, archivedState.name, durationSeconds);
    if (aiResult) await runQuery('UPDATE archives SET ai_analysis = ? WHERE id = ?', [JSON.stringify(aiResult), archiveId]);
    broadcastArchiveUpdated(archiveId);
  } catch (e) { console.log(`[MQTT ${printer.id}] Picture from timelapse failed:`, e.message); }
};

/** The name in a "project_file" report's address, which the printer sends just before a print starts. */
const announcedFileName = (printData) => {
  if (printData.command !== 'project_file' || typeof printData.url !== 'string') return null;
  if (printData.result && String(printData.result).toUpperCase() !== 'SUCCESS') return null;
  let name = printData.url.split(/[?#]/)[0].split('/').pop();
  try { name = decodeURIComponent(name); } catch { /* a plain % in the name */ }
  return /\.3mf$/i.test(name) && !/^project_file\./i.test(name) ? name : null;
};

const handlePrintStatus = async (printer, printData) => {
  const pid = printer.id;
  const state = printStates[pid];

  let amsList = Array.isArray(amsDataMap[pid]) ? [...amsDataMap[pid]] : [];
  let updated = false;



  if (printData.ams && Array.isArray(printData.ams.ams)) {
    // Keep external trays (254, 255), replace real AMS units
    amsList = amsList.filter(a => a.id === "254" || a.id === "255");
    amsList.unshift(...printData.ams.ams);
    updated = true;
  }

  // Handle vir_slot (X2D dual-nozzle external spools)
  if (Array.isArray(printData.vir_slot)) {
    // Remove old external spools
    amsList = amsList.filter(a => a.id !== "254" && a.id !== "255");
    
    printData.vir_slot.forEach(slot => {
      let unitId = String(slot.id);
      // Bambu sometimes uses 255 for a single external spool, remap to 254
      if (printData.vir_slot.length === 1 && unitId === "255") {
        unitId = "254";
      }
      amsList.push({
        id: unitId,
        tray: [{ ...slot, id: "0" }]
      });
    });
    updated = true;
  } else {
    // Handle vt_tray (single-nozzle external spool fallback)
    const rawVtTray = printData.vt_tray || (printData.ams && printData.ams.vt_tray);
    if (rawVtTray) {
      // Remove old external spool
      amsList = amsList.filter(a => a.id !== "254");
      
      // Bambu uses id=255 to mean empty/unloaded for the external spool
      if (rawVtTray.id !== 255 && Object.keys(rawVtTray).length > 1) {
        amsList.push({
          id: "254",
          tray: [{ ...rawVtTray, id: "0" }]
        });
      } else {
        amsList.push({
          id: "254",
          tray: [{ id: "0", tray_type: "", tray_color: "000000FF" }]
        });
      }
      updated = true;
    }
  }

  if (updated) {
    const oldAmsStr = JSON.stringify(amsDataMap[pid]);
    const newAmsStr = JSON.stringify(amsList);
    
    amsDataMap[pid] = amsList;
    
    if (oldAmsStr !== newAmsStr) {
      syncAmsSpools(pid, amsList).catch(err => console.error('[MQTT] AMS Sync Error:', err.message));
    }
  }

  if (printData.command === 'project_file') {
    state.announcedFile = announcedFileName(printData);
    console.log(`[MQTT ${pid}] Printer announced a print file: ${String(printData.url).split('?')[0]}`);
  }

  const newStatus = printData.gcode_state;
  const subTaskName = printData.subtask_name;
  
  if (newStatus && state.isFirstPayload) {
    state.isFirstPayload = false;
    if (newStatus === 'RUNNING') {
      // Allow the RUNNING transition block below to initialize weights/mappings and recover any In Progress archive
      state.recoveredMidPrint = true;
    } else {
      state.status = newStatus;
      // Server came back after the print ended: settle it once the message has been merged below.
      if (newStatus === 'FINISH' || newStatus === 'FAILED') state.settleOnFirstPayload = true;
    }
  }

  // Deep-merge raw telemetry so delta MQTT packets do not wipe out device.extruder.info or fan speeds
  if (!state.raw) {
    state.raw = { ...printData };
  } else {
    const mergedDevice = state.raw.device || printData.device ? {
      ...(state.raw.device || {}),
      ...(printData.device || {}),
      extruder: (state.raw.device?.extruder || printData.device?.extruder) ? {
        ...(state.raw.device?.extruder || {}),
        ...(printData.device?.extruder || {})
      } : undefined,
      ctc: (state.raw.device?.ctc || printData.device?.ctc) ? {
        ...(state.raw.device?.ctc || {}),
        ...(printData.device?.ctc || {})
      } : undefined,
      aps: (state.raw.device?.aps || printData.device?.aps) ? {
        ...(state.raw.device?.aps || {}),
        ...(printData.device?.aps || {})
      } : undefined
    } : undefined;
    state.raw = {
      ...state.raw,
      ...printData,
      ...(mergedDevice ? { device: mergedDevice } : {})
    };
  }

  // E1 air purifier, reported inside the printer's own report (print.device.aps)
  state.purifier = mergePurifier(state.purifier, printData);
  for (const key of unknownApsKeys(printData)) {
    if (loggedApsKeys.has(key)) continue;
    loggedApsKeys.add(key);
    console.log(`[MQTT ${pid}] Air purifier sent an unread field: ${key}=${JSON.stringify(printData.device.aps[key])}`);
  }

  // Live Telemetry
  if (printData.mc_percent !== undefined) state.progress = printData.mc_percent;
  if (printData.mc_remaining_time !== undefined) state.remainingTime = printData.mc_remaining_time;
  if (printData.nozzle_temper !== undefined) state.nozzleTemp = printData.nozzle_temper;
  if (printData.nozzle_target_temper !== undefined) state.nozzleTarget = printData.nozzle_target_temper;
  if (printData.bed_temper !== undefined) state.bedTemp = printData.bed_temper;
  if (printData.bed_target_temper !== undefined) state.bedTarget = printData.bed_target_temper;
  if (printData.lights_report && printData.lights_report.length > 0) {
    state.light = printData.lights_report[0].mode === "on";
  }
  if (printData.layer_num !== undefined) {
    // At the start of a print the printer keeps reporting the previous print's final layer
    // for a few messages. Ignore that value until the new print reports a different one.
    if (state.staleLayerNum !== undefined && printData.layer_num === state.staleLayerNum) {
      // stale value from the previous print; keep the reset layerNum
    } else {
      state.layerNum = printData.layer_num;
      state.staleLayerNum = undefined;
    }
  }
  if (printData.total_layer_num !== undefined) state.totalLayerNum = printData.total_layer_num;
  const previousStage = state.stage;
  if (printData.stg_cur !== undefined) {
    state.stage = PRINT_STAGES[printData.stg_cur.toString()] || `Stage ${printData.stg_cur}`;
  }
  
  // Chamber Temperature & Target (handles CTC module active heating mode & packed 32-bit values)
  const explicitChamberTarget = printData.chamber_target_temper !== undefined
    ? printData.chamber_target_temper
    : (printData.device?.ctc?.info?.htar !== undefined
      ? printData.device.ctc.info.htar
      : (printData.device?.ctc?.htar !== undefined ? printData.device.ctc.htar : undefined));

  let rawChamberTemp = undefined;
  if (printData.device?.ctc?.info?.temp !== undefined) {
    rawChamberTemp = printData.device.ctc.info.temp;
  } else if (printData.chamber_temper !== undefined) {
    rawChamberTemp = printData.chamber_temper;
  }

  if (rawChamberTemp !== undefined) {
    const decodedChamber = decodeTemperature(rawChamberTemp, explicitChamberTarget !== undefined ? explicitChamberTarget : state.chamberTarget);
    state.chamberTemp = decodedChamber.temp;
    if (decodedChamber.target > 0 || explicitChamberTarget !== undefined) {
      state.chamberTarget = explicitChamberTarget !== undefined ? explicitChamberTarget : decodedChamber.target;
    }
  } else if (explicitChamberTarget !== undefined) {
    state.chamberTarget = explicitChamberTarget;
  }

  if (printData.device?.extruder?.state !== undefined) {
    state.activeExtruder = (printData.device.extruder.state >> 8) & 1;
  }
  if (printData.device?.extruder?.info && Array.isArray(printData.device.extruder.info)) {
    state.extruderInfo = printData.device.extruder.info;
  }
  const activeExtruder = state.activeExtruder || 0;
  const extruderInfo = state.extruderInfo;

  if (extruderInfo && Array.isArray(extruderInfo) && extruderInfo.length > 1) {
    const leftExt = extruderInfo.find(e => e.id === 1) || extruderInfo[1];
    const rightExt = extruderInfo.find(e => e.id === 0) || extruderInfo[0];
    if (leftExt && leftExt.temp !== undefined) {
      state.nozzleLeftTemp = leftExt.temp > 1000 ? ((leftExt.temp >> 16) & 0xFFFF) : leftExt.temp;
      const tgt = leftExt.temp & 0xFFFF;
      state.nozzleLeftTarget = (tgt <= 350 && leftExt.temp > 1000) ? tgt : (activeExtruder === 1 ? state.nozzleTarget : 0);
    }
    if (rightExt && rightExt.temp !== undefined) {
      state.nozzleRightTemp = rightExt.temp > 1000 ? ((rightExt.temp >> 16) & 0xFFFF) : rightExt.temp;
      const tgt = rightExt.temp & 0xFFFF;
      state.nozzleRightTarget = (tgt <= 350 && rightExt.temp > 1000) ? tgt : (activeExtruder === 0 ? state.nozzleTarget : 0);
    }
  }

  if (printData.stg_cur === 6 || printData.stg_cur === "6") {
    state.sawRunoutStage = true;
  }

  const decodeTrayId = (m, activeExt = 0) => {
    if (m === 255 || m === 65535 || m === 65279 || (m & 0xFF) === 255) return null;
    
    if (m === 254 || m === -1) {
      // 254 (or -1 from slicer mapping) is generic external spool.
      if (activeExt === 0 && extruderInfo?.length > 1) {
        return '255-0';
      }
      return '254-0';
    }
    
    // AMS HT units use IDs 128 to 135 (single slot)
    if (m >= 128 && m <= 135) return `${m}-0`;
    
    // Snow encoded values (e.g. from ams_mapping)
    if (m >= 256) {
      const unit = m >> 8;
      const slot = m & 0xFF;
      if (slot === 255 || unit === 255) return null;
      return `${unit}-${slot}`;
    }
    
    // Regular AMS slots (0-15)
    return `${Math.floor(m / 4)}-${m % 4}`;
  };

  const mappingArray = printData.mapping || printData.ams_mapping;
  if (mappingArray && Array.isArray(mappingArray)) {
    const rawDecoded = mappingArray.map(m => decodeTrayId(m, activeExtruder));
    const validTrays = rawDecoded.filter(Boolean);
    state.rawMappingTrays = rawDecoded;
    if (validTrays.length > 0) {
      state.validMappingTrays = validTrays;
      state.activeTrays = Array.from(new Set([...(state.activeTrays || []), ...validTrays]));
      syncSlotTrays(pid, state);
    }
  } else if (printData.vt_tray && printData.vt_tray.id !== 255) {
    const vtId = `0-${printData.vt_tray.id}`;
    if (!state.activeTrays || state.activeTrays.length === 0) {
      state.activeTrays = [vtId];
    }
    if (!state.activeSlotTrays) state.activeSlotTrays = {};
    if (!state.activeSlotTrays[0]) state.activeSlotTrays[0] = vtId;
  }

  const previousTrayId = state.currentTrayId;

  // On dual-nozzle printers (X2D/H2D), extruderInfo[activeExtruder].snow is the authoritative global tray ID.
  // Do NOT allow delta packets with only printData.ams.tray_now (which only reports the 4-slot AMS selector)
  // to overwrite an active snow tray (such as 128-0 on the other nozzle).
  if (extruderInfo && extruderInfo.length > 1) {
    const snowTray = extruderInfo[activeExtruder]?.snow;
    if (snowTray !== undefined && snowTray !== null && snowTray !== 255 && snowTray !== 65535 && snowTray !== 65279 && (snowTray & 0xFF) !== 255) {
      state.currentTrayId = decodeTrayId(snowTray, activeExtruder);
    } else if (snowTray === 255 || snowTray === 65535 || snowTray === 65279 || (snowTray & 0xFF) === 255) {
      // Active extruder has no filament loaded
      state.currentTrayId = null;
    }
  } else if (printData.ams && printData.ams.tray_now !== undefined) {
    let m = parseInt(printData.ams.tray_now, 10);
    state.currentTrayId = !isNaN(m) ? decodeTrayId(m, activeExtruder) : null;
  }
  
  if (state.currentTrayId && state.activeTrays && !state.activeTrays.includes(state.currentTrayId)) {
    state.activeTrays.push(state.currentTrayId);
  }

  // Dynamic dual-nozzle / unmapped slot learning:
  // If a slicer slot on the current layer has no tray mapped yet (e.g. X2D second nozzle reported 65279 in ams_mapping)
  // and currentTrayId is not yet mapped to any slot on this layer, bind the unmapped slot to currentTrayId!
  if (state.status === 'RUNNING' && state.currentTrayId && !state.currentTrayId.includes('255') && state.layerFilamentMap && state.layerNum !== undefined) {
    const layerSlots = state.layerFilamentMap[state.layerNum];
    if (Array.isArray(layerSlots) && layerSlots.length > 0) {
      if (!state.activeSlotTrays) state.activeSlotTrays = {};
      const alreadyMappedOnLayer = layerSlots.some(sIdx => state.activeSlotTrays[sIdx] === state.currentTrayId);
      if (!alreadyMappedOnLayer) {
        const unmappedSlots = layerSlots.filter(sIdx => !state.activeSlotTrays[sIdx]);
        if (unmappedSlots.length === 1) {
          const targetSlot = unmappedSlots[0];
          state.activeSlotTrays[targetSlot] = state.currentTrayId;
          console.log(`[MQTT ${pid}] Dynamically mapped slicer slot ${targetSlot} to active tray ${state.currentTrayId} on layer ${state.layerNum}`);
          persistTrays(state);
        }
      }
    }
  }

  // --- Real-time Extrusion & Progress Tracking per Tray ---
  if (state.status === 'RUNNING' && state.currentTrayId) {
    const curProg = Math.max(0, Math.min(100, state.progress || 0));
    const prevProg = state.lastTrackedProgress !== undefined ? state.lastTrackedProgress : curProg;
    const delta = curProg - prevProg;
    if (delta > 0) {
      if (!state.trayProgress) state.trayProgress = {};
      state.trayProgress[state.currentTrayId] = (state.trayProgress[state.currentTrayId] || 0) + delta;
      state.lastTrackedProgress = curProg;
    } else if (state.lastTrackedProgress === undefined) {
      state.lastTrackedProgress = curProg;
    }
  }

  // --- Spool Takeover & Switch Detection ---
  const isValidTray = (t) => t && typeof t === 'string' && !t.includes('255');

  if (isValidTray(state.currentTrayId)) {
    const previousFeedingTrayId = state.lastFeedingTrayId;
    if (!state.lastFeedingTrayId) {
      state.lastFeedingTrayId = state.currentTrayId;
    } else if (state.status === 'RUNNING' && isValidTray(previousFeedingTrayId) && previousFeedingTrayId !== state.currentTrayId) {
      console.log(`[MQTT ${pid}] Spool Switch detected: from tray ${previousFeedingTrayId} to ${state.currentTrayId} at ${state.progress}% (layer ${state.layerNum})`);

      const isActivelyPrinting = (state.progress || 0) > 0 || (state.layerNum || 0) > 0;

      // A tray the print already uses is a normal multi-colour/multi-tool swap.
      const mappedSlotTrays = Object.values(state.activeSlotTrays || {});
      const isNormalSlotSwap = mappedSlotTrays.includes(state.currentTrayId);
      // Otherwise it may be an auto-refill. The tray that ran out is the print's tray holding the same filament,
      // not necessarily the one feeding just before (on a multi-colour print that is usually another colour).
      const fromTray = !isNormalSlotSwap && isActivelyPrinting
        ? findTakeoverSource(state.currentTrayId, mappedSlotTrays, amsDataMap[pid])
        : null;
      if (!isNormalSlotSwap && isActivelyPrinting && !fromTray) {
        console.log(`[MQTT ${pid}] Tray ${state.currentTrayId} is not one this print was mapped to and matches none of its trays; not treating it as a run-out.`);
      }

      if (fromTray) {
        const toTray = state.currentTrayId;
        state.sawRunoutStage = false;
        // Record the takeover now, so the next message already sees the refill tray as one of the print's.
        console.log(`[MQTT ${pid}] Auto-refill takeover confirmed: from tray ${fromTray} to ${toTray} at ${state.progress}%`);
        if (!state.takeovers) state.takeovers = [];
        state.takeovers.push({
          fromTray,
          toTray,
          layer: state.layerNum || 0,
          progress: state.progress || 0,
          timestamp: new Date().toISOString()
        });
        if (!state.takeoverMap) state.takeoverMap = {};
        state.takeoverMap[toTray] = fromTray;
        for (const [slot, tId] of Object.entries(state.activeSlotTrays || {})) {
          if (tId === fromTray) {
            state.activeSlotTrays[slot] = toTray;
            console.log(`[MQTT ${pid}] Auto-refill takeover: slot ${slot} (${fromTray}) taken over by ${toTray}`);
          }
        }
        if (ioInstance) {
          ioInstance.emit('spool_takeover', { printer_id: pid, from_tray: fromTray, to_tray: toTray, progress: state.progress });
        }

        const printName = state.name;
        db.get('SELECT spool_id FROM ams_assignments WHERE printer_id = ? AND tray_id = ?', [pid, fromTray], (err, row) => {
          const knownSpoolId = (row && row.spool_id) || state.initialAssignments?.[fromTray];
          if (!knownSpoolId) return;
          if (!state.runoutSpools) state.runoutSpools = {};
          state.runoutSpools[fromTray] = knownSpoolId;
          console.log(`[MQTT ${pid}] Spool ${knownSpoolId} in tray ${fromTray} ran out (auto-refill from ${toTray}); marking it empty.`);
          db.run('UPDATE spools SET used_weight = total_weight, last_used_at = CURRENT_TIMESTAMP, last_print_name = ? WHERE id = ?',
            [printName, knownSpoolId], () => broadcastSpoolUpdated(knownSpoolId));
          if (ioInstance) {
            ioInstance.emit('spool_runout', { printer_id: pid, tray_id: fromTray, spool_id: knownSpoolId, progress: state.progress });
          }
          alerts.refilled(printer, state, { fromTray, toTray, spoolId: knownSpoolId }).catch(logAlertError);
        });
      }

      state.lastFeedingTrayId = state.currentTrayId;
    }
  }

  // --- Stage 6: Filament Runout Pause Detection ---
  if (state.stage === RUNOUT_STAGE && previousStage !== RUNOUT_STAGE) {
    alerts.ranOut(printer, state, state.currentTrayId || state.lastFeedingTrayId).catch(logAlertError);
  }
  if (printData.stg_cur === 6 || printData.stg_cur === "6") {
    if (state.currentTrayId) {
      console.log(`[MQTT ${pid}] Stage 6: Filament Runout detected on tray ${state.currentTrayId} at ${state.progress}%`);
      db.get('SELECT aa.spool_id, s.total_weight, s.used_weight FROM ams_assignments aa LEFT JOIN spools s ON aa.spool_id = s.id WHERE aa.printer_id = ? AND aa.tray_id = ?', [pid, state.currentTrayId], (err, row) => {
        const knownSpoolId = (row && row.spool_id) || state.initialAssignments?.[state.currentTrayId];
        if (knownSpoolId) {
          if (!state.runoutSpools) state.runoutSpools = {};
          state.runoutSpools[state.currentTrayId] = knownSpoolId;
          if (ioInstance) {
            ioInstance.emit('spool_runout', {
              printer_id: pid,
              tray_id: state.currentTrayId,
              spool_id: knownSpoolId,
              progress: state.progress
            });
          }
        }
      });
    }
  }

  // --- Layer tracking (display only; spools are deducted once when the print ends) ---
  if ((state.status === 'RUNNING' || state.status === 'PAUSE') && Number.isFinite(state.layerNum)) {
    if (state.layerNum > (state.maxLayerReached ?? -1)) {
      state.maxLayerReached = state.layerNum;
      if (state.archiveId && state.maxLayerReached - (state.persistedMaxLayer ?? -100) >= 5) {
        state.persistedMaxLayer = state.maxLayerReached;
        runQuery('UPDATE archives SET max_layer_reached = ? WHERE id = ?', [state.maxLayerReached, state.archiveId]).catch(() => {});
      }
    }
    updateLiveUsage(state);
  }

  const decodeMappingInto = () => {
    const runMapping = printData.mapping || printData.ams_mapping;
    if (runMapping && Array.isArray(runMapping)) {
      const rawDecoded = runMapping.map(m => decodeTrayId(m, activeExtruder));
      const validTrays = rawDecoded.filter(Boolean);
      state.rawMappingTrays = rawDecoded;
      if (validTrays.length > 0) {
        state.validMappingTrays = validTrays;
        state.activeTrays = [...validTrays];
        syncSlotTrays(pid, state);
      }
    } else if (printData.vt_tray && printData.vt_tray.id !== 255) {
      state.activeTrays = [`0-${printData.vt_tray.id}`];
      if (!state.activeSlotTrays) state.activeSlotTrays = {};
      state.activeSlotTrays[0] = state.activeTrays[0];
    }
  };

  const printTaskId = () => {
    const id = printData.subtask_id ?? printData.task_id ?? state.raw?.subtask_id ?? state.raw?.task_id;
    return id !== undefined && id !== null && String(id) !== '' && String(id) !== '0' ? String(id) : null;
  };
  const printError = () => Number(printData.print_error ?? state.raw?.print_error);
  const outcomeFor = (status) => (status === 'FAILED' && printError() === CANCEL_PRINT_ERROR ? 'CANCELLED' : status);

  // Everything a settlement needs from live state, copied before any await so later messages can't change it.
  const snapshot = () => ({
    archiveId: state.archiveId,
    maxLayer: state.maxLayerReached ?? -1,
    name: state.name,
    startTime: state.startTime,
    startEnergy: state.startEnergy,
    progress: state.progress,
    thumbnailPath: state.thumbnailPath,
    takeovers: [...(state.takeovers || [])],
    takeoverMap: { ...(state.takeoverMap || {}) },
    initialAssignments: { ...(state.initialAssignments || {}) },
    runoutSpools: { ...(state.runoutSpools || {}) },
    usageReady: state._usageReady,
  });

  /**
   * Settle one print, once. Claims the archive atomically, then reads the usage table from the saved
   * cache and trays from live state (if this print is still current) or from what was stored on the archive.
   */
  const settleArchive = async (archiveId, outcome, snap, { reportedLayer } = {}) => {
    const claim = await runQuery('UPDATE archives SET deducted_at = CURRENT_TIMESTAMP WHERE id = ? AND deducted_at IS NULL', [archiveId]);
    if (!claim || claim.changes !== 1) {
      console.log(`[MQTT ${pid}] Print ${archiveId} already settled; skipping.`);
      return false;
    }
    if (snap?.usageReady) await snap.usageReady;

    const row = await getQuery('SELECT print_name, created_at, max_layer_reached, filament_trays, thumbnail_path FROM archives WHERE id = ?', [archiveId]);
    const cache = loadUsage(archiveId);
    const table = cache && cache.layers ? cache : null;
    const slicer = cache?.slicer || null;

    const live = state.archiveId === archiveId
      ? resolveTrays(state, { table, slicer })
      : { trays: {}, confident: {} };
    const stored = row?.filament_trays ? JSON.parse(row.filament_trays) : {};
    const slotTrays = {};
    for (const k of new Set([...Object.keys(live.trays), ...Object.keys(stored)])) {
      slotTrays[k] = live.confident[k] ? live.trays[k] : (stored[k] || live.trays[k]);
    }

    const assignMap = { ...(snap?.initialAssignments || {}) };
    try {
      (await allQuery('SELECT tray_id, spool_id FROM ams_assignments WHERE printer_id = ?', [pid])).forEach(r => {
        if (r.tray_id && r.spool_id && !assignMap[r.tray_id]) assignMap[r.tray_id] = r.spool_id;
      });
    } catch (_) {}
    for (const [tId, sId] of Object.entries(snap?.runoutSpools || {})) if (!assignMap[tId]) assignMap[tId] = sId;

    const maxLayer = Math.max(snap?.maxLayer ?? -1, row?.max_layer_reached ?? -1, Number.isFinite(reportedLayer) ? reportedLayer : -1);
    const result = settleUsage({
      table,
      slicerWeights: slicer?.weights || null,
      outcome,
      maxLayer,
      progress: snap?.progress ?? state.progress,
      slotTrays,
      takeovers: snap?.takeovers || [],
      assignMap,
    });
    console.log(`[MQTT ${pid}] Settling ${outcome} print ${archiveId}: ${result.total.toFixed(2)}g from ${result.source} (layer ${maxLayer})`, result.perSpool);

    const costMap = {};
    try {
      (await allQuery('SELECT id, cost, total_weight FROM spools')).forEach(s => {
        costMap[s.id] = (s.cost > 0 && s.total_weight > 0) ? (s.cost / s.total_weight) : 0;
      });
    } catch (_) {}
    let filamentCost = 0;
    const name = snap?.name || row?.print_name || subTaskName || 'Unknown Print';
    for (const [sIdStr, grams] of Object.entries(result.perSpool)) {
      const spoolId = parseInt(sIdStr, 10);
      filamentCost += grams * (costMap[spoolId] || 0);
      await runQuery('UPDATE spools SET used_weight = MIN(total_weight, used_weight + ?), last_used_at = CURRENT_TIMESTAMP, last_print_name = ? WHERE id = ?',
        [grams, name, spoolId]);
      broadcastSpoolUpdated(spoolId);
    }

    const startTime = snap?.startTime || (row?.created_at ? new Date(String(row.created_at).replace(' ', 'T') + 'Z') : new Date());
    const durationSeconds = Math.max(0, Math.round((Date.now() - startTime.getTime()) / 1000));
    let energyUsed = 0;
    let energyCost = 0;
    if (snap?.startEnergy !== undefined) {
      energyUsed = Math.max(0, (await getPrinterEnergyUsage()) - snap.startEnergy);
      energyCost = energyUsed * (await getEnergyRate());
    }
    const filamentUsed = result.source === 'none' ? null : result.total;
    const thumbnailPath = snap?.thumbnailPath || null;

    await runQuery(`
      UPDATE archives SET status = ?, duration_seconds = ?, energy_kwh = ?, energy_cost = ?, filament_used_g = ?, filament_cost = ?,
        total_cost = ?, thumbnail_path = COALESCE(?, thumbnail_path), usage_source = ?, max_layer_reached = ?
      WHERE id = ?
    `, [outcome, durationSeconds, energyUsed, energyCost, filamentUsed, filamentCost, energyCost + filamentCost, thumbnailPath,
      result.source, maxLayer, archiveId]);
    for (const [sIdStr, grams] of Object.entries(result.perSpool)) {
      await runQuery('INSERT INTO archive_spools (archive_id, spool_id, weight_used_g) VALUES (?, ?, ?)', [archiveId, parseInt(sIdStr, 10), grams]);
    }
    if (state.archiveId === archiveId) {
      state.totalGramsDeducted = result.total;
      state.archiveId = null;
    }
    console.log(`[MQTT ${pid}] Print ${name} archived with ID ${archiveId}.`);
    broadcastArchiveUpdated(archiveId);
    captureArchiveMedia(printer, archiveId, { name, thumbnailPath: thumbnailPath || row?.thumbnail_path }, durationSeconds).catch(() => {});
    return true;
  };

  // The unsettled "In Progress" record for the print the printer is reporting (matched by name, and task id when known).
  const findPendingArchive = async () => {
    const rows = await allQuery('SELECT id, created_at, thumbnail_path, max_layer_reached, print_task_id FROM archives WHERE printer_id = ? AND status = "In Progress" AND deducted_at IS NULL AND print_name = ? ORDER BY id DESC',
      [pid, subTaskName || 'Unknown Print']).catch(() => []);
    const taskId = printTaskId();
    return (rows || []).find(r => !taskId || !r.print_task_id || String(r.print_task_id) === taskId) || null;
  };

  const startPrint = async () => {
    const isMidPrintRecovery = !!state.recoveredMidPrint;
    state.recoveredMidPrint = false;
    state.status = 'RUNNING';
    if (!isMidPrintRecovery) {
      // A fresh print starts at layer 0; whatever layer_num we hold belongs to the previous print.
      state.staleLayerNum = state.layerNum;
      state.layerNum = 0;
    }
    // An interrupted print that isn't resuming is settled as failed up to where it got.
    const interrupted = state.interruptedArchiveId && state.archiveId === state.interruptedArchiveId ? snapshot() : null;
    // Reset per-print tracking before any await so concurrent messages never see the previous print.
    Object.assign(state, {
      name: subTaskName || 'Unknown Print',
      startTime: new Date(),
      predictedWeights: [], slicerFilaments: [], layerFilamentMap: null, layerCounts: null,
      usageTable: null, persistedTrays: null,
      maxLayerReached: isMidPrintRecovery ? (state.layerNum || 0) : -1, persistedMaxLayer: undefined,
      rawMappingTrays: [], validMappingTrays: [], activeSlotTrays: {}, initialAssignments: {},
      takeoverMap: {}, runoutSpools: {}, totalGramsDeducted: 0, slotDeductedGrams: {},
      activeTrays: [], takeovers: [], spoolWarnings: [], sawRunoutStage: false,
      lastFeedingTrayId: null, interruptedArchiveId: null, archiveId: null, thumbnailPath: null, _usageReady: null,
      printFileName: state.announcedFile || null, announcedFile: null,
    });
    const plate = detectPlateNumber(printData.gcode_file ?? state.raw?.gcode_file, subTaskName);
    decodeMappingInto();
    if (interrupted) {
      settleArchive(interrupted.archiveId, 'FAILED', interrupted).catch(err => console.error(`[MQTT ${pid}] Settling interrupted print failed:`, err.message));
    }

    try {
      const rows = await allQuery('SELECT tray_id, spool_id FROM ams_assignments WHERE printer_id = ?', [pid]);
      (rows || []).forEach(r => { if (r.tray_id && r.spool_id) state.initialAssignments[r.tray_id] = r.spool_id; });
    } catch (_) {}

    const existing = isMidPrintRecovery ? await findPendingArchive() : null;
    if (existing) {
      state.archiveId = existing.id;
      if (existing.created_at) state.startTime = new Date(String(existing.created_at).replace(' ', 'T') + 'Z');
      if (existing.thumbnail_path) state.thumbnailPath = existing.thumbnail_path;
      state.maxLayerReached = Math.max(state.maxLayerReached, existing.max_layer_reached ?? -1);
      console.log(`[MQTT ${pid}] Recovered in-progress archive record ID ${state.archiveId}`);
    } else {
      const r = await runQuery(`INSERT INTO archives (printer_id, print_name, status, created_at, print_task_id, plate_number) VALUES (?, ?, 'In Progress', CURRENT_TIMESTAMP, ?, ?)`,
        [pid, state.name, printTaskId(), plate]);
      state.archiveId = r.lastID;
      console.log(`[MQTT ${pid}] Created in-progress archive record with ID ${state.archiveId}`);
      broadcastArchiveUpdated(state.archiveId);
    }
    const archiveId = state.archiveId;
    const printName = state.name;
    alerts.printStarted(printer, { known: Boolean(existing) });

    const cached = existing ? loadUsage(archiveId) : null;
    if (cached) {
      state.usageTable = cached.layers ? cached : null;
      state.slicerFilaments = cached.slicer?.filaments || [];
      state.predictedWeights = cached.slicer?.weights || [];
      state.layerFilamentMap = cached.slicer?.layerMap || null;
      state.layerCounts = cached.slicer?.layerCounts || null;
      syncSlotTrays(pid, state);
      persistTrays(state);
      updateLiveUsage(state);
      state._usageReady = Promise.resolve();
    } else {
      state._usageReady = loadPrintUsage(printer, state, printData, archiveId).catch(err => {
        console.error(`[MQTT ${pid}] Loading print usage failed:`, err.message);
      });
    }
    // One connection at a time: once the print file is in, sort out the picture and note the videos on the card.
    const fresh = !isMidPrintRecovery;
    state._usageReady.then(async () => {
      if (state.archiveId === archiveId && !state.thumbnailPath) {
        const reused = await reuseThumbnail({ printerId: pid, name: printName, plate, archiveId });
        if (reused) {
          await runQuery('UPDATE archives SET thumbnail_path = ? WHERE id = ?', [reused, archiveId]);
          if (state.archiveId === archiveId) state.thumbnailPath = reused;
          broadcastArchiveUpdated(archiveId);
        }
      }
      if (fresh) await rememberVideos(printer, archiveId);
    }).catch(err => console.error(`[MQTT ${pid}] Preparing print media failed:`, err.message));

    state.startEnergy = await getPrinterEnergyUsage();
    state.currentEnergy = 0;
    state.currentEnergyCost = 0;
    try { state.energyRate = await getEnergyRate(); } catch (e) { state.energyRate = 0; }
  };

  const endPrint = async (newStatus) => {
    const outcome = outcomeFor(newStatus);
    if (!state.rawMappingTrays?.length && !state.activeTrays?.length) decodeMappingInto();
    const snap = snapshot();
    let archiveId = snap.archiveId;
    if (!archiveId) archiveId = (await findPendingArchive())?.id;
    if (!archiveId) {
      console.log(`[MQTT ${pid}] ${outcome} with no tracked print; nothing to record.`);
      return;
    }
    const settled = await settleArchive(archiveId, outcome, snap.archiveId === archiveId ? snap : null, { reportedLayer: Number(printData.layer_num) });
    return settled ? { archiveId, outcome, progress: snap.progress } : null;
  };

  // The first message after a (re)start already says the print ended: settle what was in progress.
  if (state.settleOnFirstPayload) {
    state.settleOnFirstPayload = false;
    try { await endPrint(state.status); } catch (err) { console.error(`[MQTT ${pid}] Failed to settle print:`, err.message); }
  }

  if (newStatus && newStatus !== state.status) {
    console.log(`[MQTT ${pid}] Print status changed from ${state.status} to ${newStatus}`);

    if (newStatus === 'RUNNING' && state.status !== 'RUNNING' && state.status !== 'PAUSE') {
      const taskId = printTaskId();
      const reported = Number(printData.layer_num);
      const isResume = state.interruptedArchiveId && state.archiveId === state.interruptedArchiveId
        && state.name === (subTaskName || 'Unknown Print')
        && (!taskId || !state.taskId || taskId === state.taskId)
        && !(Number.isFinite(reported) && reported < (state.maxLayerReached ?? -1) - 1);
      if (isResume) {
        // Brief IDLE report mid-print: carry on with the same print.
        state.interruptedArchiveId = null;
        state.status = 'RUNNING';
        console.log(`[MQTT ${pid}] Resumed print ${state.archiveId} after a brief IDLE report`);
      } else {
        await startPrint();
        state.taskId = printTaskId();
      }
    } else if ((newStatus === 'FINISH' || newStatus === 'FAILED') && state.status !== 'FINISH' && state.status !== 'FAILED') {
      state.status = newStatus;
      state.spoolWarnings = [];
      try {
        const ended = await endPrint(newStatus);
        if (ended) alerts.ended(printer, ended).catch(logAlertError);
      } catch (err) {
        console.error(`[MQTT ${pid}] Failed to settle print:`, err.message);
      }
    } else if (newStatus === 'IDLE' && state.status !== 'IDLE') {
      if ((state.status === 'RUNNING' || state.status === 'PAUSE') && state.archiveId) {
        // Keep the print's tracking; a RUNNING report for the same print resumes it.
        state.interruptedArchiveId = state.archiveId;
        state.status = 'IDLE';
      } else {
        const firstPayload = state.isFirstPayload;
        const preservedRaw = state.raw;
        const preservedPurifier = state.purifier;
        Object.assign(state, IDLE_STATE());
        state.isFirstPayload = firstPayload;
        state.raw = preservedRaw;
        state.purifier = preservedPurifier;
      }
    } else {
      if (newStatus === 'PAUSE') alerts.paused(printer, state);
      state.status = newStatus;
    }
  }

  // Force progress to 0% if the print has finished or failed
  if (state.status === 'FINISH' || state.status === 'FAILED') {
    state.progress = 0;
  }

  if (state.status === 'RUNNING' || state.status === 'PAUSE') {
    alerts.watchSpools(printer, state, confidentTrays(state));
  }

  if (ioInstance) {
    ioInstance.emit('print_state_update', { printer_id: pid, state });
    ioInstance.emit('ams_update', { printer_id: pid, ams: amsDataMap[pid] });
  }
};

const amsSync = createAmsSync({
  getQuery,
  allQuery,
  runQuery,
  getVariantId: getBambuVariantId,
  isPrinting: (pid) => ['RUNNING', 'PAUSE'].includes(printStates[pid]?.status),
  // Send the whole spool record, as the API routes do; screens merge it in place.
  onSpoolAdded: (id) => broadcastSpoolAdded(id),
  onSpoolUpdated: (id) => broadcastSpoolUpdated(id)
});

// Reports are only applied when they change, so a roll that is waiting gets another look by itself.
const amsRechecks = {};
function recheckAms(pid) {
  if (amsRechecks[pid] || !amsSync.isWaiting(pid)) return;
  amsRechecks[pid] = setTimeout(() => {
    delete amsRechecks[pid];
    if (amsDataMap[pid]) syncAmsSpools(pid, amsDataMap[pid]).catch(err => console.error('[MQTT] AMS Sync Error:', err.message));
  }, ROLL_ID_WAIT_MS + 1000);
  amsRechecks[pid].unref();
}

async function syncAmsSpools(pid, amsDataArray) {
  const didChangeAssignments = await amsSync.sync(pid, amsDataArray);
  recheckAms(pid);

  // Broadcast updated assignments if they changed
  if (didChangeAssignments && ioInstance) {
    try {
      const assignmentsData = await allQuery('SELECT printer_id, tray_id, spool_id FROM ams_assignments');
      const assignmentsMap = {};
      assignmentsData.forEach(r => {
        if (!assignmentsMap[r.printer_id]) assignmentsMap[r.printer_id] = {};
        assignmentsMap[r.printer_id][r.tray_id] = r.spool_id;
      });
      ioInstance.emit('ams_assignments_update', assignmentsMap);
    } catch (e) {
      console.error('[MQTT] Failed to broadcast AMS assignments:', e.message);
    }
  }
}

// A spool chosen by hand for a slot; takes over the identity of whatever roll is in it.
const assignSpoolToTray = (pid, trayId, spoolId) => {
  const units = Array.isArray(amsDataMap[pid]) ? amsDataMap[pid] : [];
  const tray = units
    .flatMap(unit => (unit.tray || []).map(t => ({ ...t, key: `${unit.id}-${t.id}` })))
    .find(t => t.key === trayId);
  return amsSync.assign(pid, trayId, spoolId, tray);
};

const getAmsStatus = () => {
  return amsDataMap;
};

const getPrintState = () => {
  return printStates;
};

const setIo = (io) => {
  ioInstance = io;
};

// Poll energy usage and cost for running prints every 30 seconds
setInterval(async () => {
  for (const pid of Object.keys(printStates)) {
    const state = printStates[pid];
    if (state.status === 'RUNNING' && state.startEnergy !== undefined) {
      try {
        const { getPrinterEnergyUsage, getEnergyRate } = require('./ha');
        const currentTotal = await getPrinterEnergyUsage();
        if (currentTotal !== undefined && currentTotal !== null) {
          state.currentEnergy = Math.max(0, currentTotal - state.startEnergy);
          const rate = await getEnergyRate();
          state.energyRate = rate;
          state.currentEnergyCost = state.currentEnergy * rate;
          if (ioInstance) {
            ioInstance.emit('print_state_update', { printer_id: pid, state });
          }
        }
      } catch (e) {
        console.error('[MQTT] Live energy polling error:', e.message);
      }
    }
  }
}, 30000);

module.exports = {
  connectMqtt,
  connectPrinter,
  reconnectPrinter,
  disconnectPrinter,
  getAmsStatus,
  getPrintState,
  assignSpoolToTray,
  setIo
};
