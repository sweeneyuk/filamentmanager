// Replays prints through the real mqtt.js handler with stubbed MQTT, FTP, Home Assistant,
// camera and AI. Each call to createSim() gets its own temp data dir; call it once per file.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const EventEmitter = require('events');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-sim-'));
process.env.FM_DATA_DIR = dataDir;
process.env.FM_FILE_RETRY_MS = '10';

process.env.FM_SPOOL_CHECK_MS = '0';
process.env.FM_SPOOL_ALERT_DELAY_MS = '20';
process.env.FM_PAUSE_ALERT_DELAY_MS = '20';

const sentAlerts = [];
let fakeClient = null;
const origLoad = Module._load;
Module._load = function (req) {
  if (req === 'mqtt') {
    return { connect: () => (fakeClient = Object.assign(new EventEmitter(), { subscribe() {}, end() {} })) };
  }
  if (req === './ha') return { getPrinterEnergyUsage: async () => 0, getEnergyRate: async () => 0 };
  if (req === './camera') return { captureCameraSnapshot: async () => null, extractFrameFromMp4: async () => null };
  if (req === './push') return { sendAlert: async (type, message, { printer } = {}) => { sentAlerts.push({ type, ...message, printerId: printer?.id }); return 1; } };
  if (req === './ai') return { analyzePrint: async () => null };
  return origLoad.apply(this, arguments);
};

const AdmZip = require('adm-zip');
const ftp = require('basic-ftp');
const remoteFiles = {};
ftp.Client.prototype.access = async function () {};
ftp.Client.prototype.close = function () {};
ftp.Client.prototype.size = async function (p) { if (remoteFiles[p]) return 1; throw new Error('550'); };
ftp.Client.prototype.list = async function () { return []; };
ftp.Client.prototype.downloadTo = async function (local, p) {
  if (!remoteFiles[p]) throw new Error('550');
  fs.copyFileSync(remoteFiles[p], local);
};

const dbm = require('../../database');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// G-code with `layers` layers of filament 0; layer 0 has a heavier first layer.
function syntheticGcode(layers = 175) {
  const out = ['; filament_diameter: 1.75', '; filament_density: 1.26', 'M83', 'M620 S0A', 'G1 X1 E400'];
  for (let l = 1; l < layers; l++) out.push(`M73 L${l}`, `G1 X1 E${l < 4 ? 400 : 100}`);
  return out.join('\n');
}

function addRemote3mf(remotePath, gcodeText, sliceInfo) {
  const zip = new AdmZip();
  zip.addFile('Metadata/plate_1.gcode', Buffer.from(gcodeText));
  zip.addFile('Metadata/slice_info.config', Buffer.from(sliceInfo ||
    '<config><plate><metadata key="index" value="1"/><filament id="1" type="PLA" used_g="56.74"/></plate></config>'));
  const local = path.join(dataDir, `remote_${Object.keys(remoteFiles).length}.3mf`);
  zip.writeZip(local);
  remoteFiles[remotePath] = local;
}

async function createSim() {
  await dbm.initDb();
  let mqtt = require('../../mqtt');
  await dbm.runQuery('DELETE FROM spools');
  await dbm.runQuery('DELETE FROM ams_assignments');
  await dbm.runQuery('DELETE FROM archives');
  await dbm.runQuery('DELETE FROM archive_spools');
  await dbm.runQuery('DELETE FROM printers');
  await dbm.runQuery("INSERT INTO printers (name, ip, serial, access_code) VALUES ('X2D','1.2.3.4','SER','code')");
  const printer = await dbm.getQuery('SELECT * FROM printers ORDER BY id DESC LIMIT 1');
  const sp = await dbm.runQuery("INSERT INTO spools (color, total_weight, empty_weight, used_weight) VALUES ('#3F8E43', 1000, 250, 0)");
  const spoolId = sp.lastID;
  await dbm.runQuery('INSERT INTO ams_assignments (printer_id, tray_id, spool_id) VALUES (?,?,?)', [printer.id, '0-2', spoolId]);

  const quiet = () => { const o = console.log; console.log = () => {}; return () => { console.log = o; }; };
  mqtt.connectPrinter(printer);

  const base = (file = '/cache/plate.gcode.3mf') => ({
    gcode_file: file, subtask_name: 'plate',
    ams_mapping: [2],
    ams: { ams: [{ id: '0', tray: [{ id: '0' }, { id: '1' }, { id: '2', tray_type: 'PLA' }, { id: '3' }] }], tray_now: '2' },
  });

  const sim = {
    printer, spoolId, dbm,
    base,
    async send(print, wait = 3) {
      const restore = quiet();
      try {
        fakeClient.emit('message', 't', Buffer.from(JSON.stringify({ print })));
        await sleep(wait);
      } finally { restore(); }
    },
    // Runs PREPARE then RUNNING layers fromLayer..toLayer (layer_num is 1-based "printing layer n").
    async runLayers(fromLayer, toLayer, total = 175, extra = {}) {
      for (let l = fromLayer; l <= toLayer; l++) {
        await sim.send({ gcode_state: 'RUNNING', ...base(), layer_num: l, total_layer_num: total, mc_percent: Math.round((100 * l) / total), ...extra }, l === fromLayer ? 150 : 2);
      }
    },
    async spoolUsed() { return (await dbm.getQuery('SELECT used_weight FROM spools WHERE id = ?', [spoolId])).used_weight; },
    archives: () => dbm.allQuery('SELECT * FROM archives ORDER BY id'),
    archiveSpools: () => dbm.allQuery('SELECT * FROM archive_spools ORDER BY id'),
    state: () => mqtt.getPrintState()[printer.id],
    // Simulates a server restart: fresh mqtt module, same database and files.
    restart() {
      mqtt.disconnectPrinter(printer.id);
      delete require.cache[require.resolve('../../mqtt')];
      mqtt = require('../../mqtt');
      mqtt.connectPrinter(printer);
    },
    stop() { mqtt.disconnectPrinter(printer.id); },
  };
  return sim;
}

module.exports = { createSim, addRemote3mf, syntheticGcode, sleep, dataDir, sentAlerts };
