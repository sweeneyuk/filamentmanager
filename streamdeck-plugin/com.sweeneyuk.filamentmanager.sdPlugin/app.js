// Polyfill for roundRect on older CEF versions
if (!CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
    if (w < 2 * r) r = w / 2;
    if (h < 2 * r) r = h / 2;
    this.moveTo(x+r, y);
    this.arcTo(x+w, y,   x+w, y+h, r);
    this.arcTo(x+w, y+h, x,   y+h, r);
    this.arcTo(x,   y+h, x,   y,   r);
    this.arcTo(x,   y,   x+w, y,   r);
    return this;
  }
}

let websocket = null;
let pluginUUID = null;
let ioClient = null;
let serverUrl = "http://localhost:3000";
let apiUsername = "";
let apiPassword = "";
let currentToken = null;
let isPolling = false;
let elgatoConnectParams = null;
let activeContexts = {}; // uuid -> { action, context, settings }
let printStates = {}; // printer_id -> state
let amsData = {}; // printer_id -> ams

// Canvas for drawing images
const canvas = document.createElement("canvas");
canvas.width = 144;
canvas.height = 144;
const ctx = canvas.getContext("2d");

function connectElgatoStreamDeckSocket(port, uuid, registerEvent, info, actionInfo) {
  elgatoConnectParams = { port, uuid, registerEvent, info, actionInfo };
  pluginUUID = uuid;
  websocket = new WebSocket("ws://127.0.0.1:" + port);

  websocket.onopen = function() {
    websocket.send(JSON.stringify({
      event: registerEvent,
      uuid: pluginUUID
    }));
    // Request global settings
    websocket.send(JSON.stringify({
      event: "getGlobalSettings",
      context: pluginUUID
    }));
  };

  websocket.onclose = function() {
    console.warn("Elgato StreamDeck websocket closed. Retrying in 2s...");
    setTimeout(() => {
      if (elgatoConnectParams) {
        connectElgatoStreamDeckSocket(
          elgatoConnectParams.port,
          elgatoConnectParams.uuid,
          elgatoConnectParams.registerEvent,
          elgatoConnectParams.info,
          elgatoConnectParams.actionInfo
        );
      }
    }, 2000);
  };

  websocket.onerror = function(err) {
    console.error("Elgato StreamDeck websocket error:", err);
  };

  websocket.onmessage = function(evt) {
    const jsonObj = JSON.parse(evt.data);
    const event = jsonObj.event;
    const action = jsonObj.action;
    const context = jsonObj.context;

    if (event === "didReceiveGlobalSettings") {
      const payload = jsonObj.payload.settings;
      if (payload) {
        if (payload.serverUrl) serverUrl = payload.serverUrl;
        if (payload.username) apiUsername = payload.username;
        if (payload.password) apiPassword = payload.password;
      }
      connectSocketIO();
    } else if (event === "willAppear") {
      const settings = jsonObj.payload.settings;
      activeContexts[context] = { action, context, settings };
      updateAllKeys();
    } else if (event === "willDisappear") {
      delete activeContexts[context];
    } else if (event === "didReceiveSettings") {
      if (activeContexts[context]) {
        activeContexts[context].settings = jsonObj.payload.settings;
        updateAllKeys();
      }
    } else if (event === "keyUp") {
      // No interactive actions currently
    }
  };
}

async function loginAndGetToken() {
  if (!serverUrl) return null;
  if (!serverUrl.startsWith("http")) {
    serverUrl = "http://" + serverUrl;
  }
  if (!apiUsername || !apiPassword) return null;

  try {
    const response = await fetch(serverUrl + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: apiUsername, password: apiPassword })
    });
    const data = await response.json();
    if (data.success && data.token) {
      currentToken = data.token;
      return currentToken;
    } else {
      console.error("StreamDeck login failed:", data.error);
    }
  } catch (e) {
    console.error("StreamDeck login fetch error:", e);
  }
  return null;
}

async function pollState() {
  if (!serverUrl || isPolling) return;
  if (!serverUrl.startsWith("http")) {
    serverUrl = "http://" + serverUrl;
  }

  isPolling = true;
  try {
    const headers = {};
    if (currentToken) {
      headers['Authorization'] = `Bearer ${currentToken}`;
    }

    const res = await fetch(serverUrl + '/api/print_status', { headers });
    if (res.status === 401 || res.status === 403) {
      const newToken = await loginAndGetToken();
      if (newToken && ioClient) {
        ioClient.auth = { token: newToken };
      }
      isPolling = false;
      return;
    }

    if (res.ok) {
      const data = await res.json();
      if (data && typeof data === 'object') {
        printStates = data;
        updateAllKeys();
      }
    }

    const amsRes = await fetch(serverUrl + '/api/ams', { headers });
    if (amsRes.ok) {
      const ams = await amsRes.json();
      if (ams && typeof ams === 'object') {
        amsData = ams;
        updateAllKeys();
      }
    }
  } catch (err) {
    // Network or server temporarily unavailable
  } finally {
    isPolling = false;
  }
}

async function connectSocketIO() {
  if (ioClient) {
    try {
      ioClient.removeAllListeners();
      ioClient.disconnect();
    } catch (_) {}
    ioClient = null;
  }
  
  if (!serverUrl.startsWith("http")) {
    serverUrl = "http://" + serverUrl;
  }
  
  await loginAndGetToken();

  const ioOptions = {
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: Infinity,
    timeout: 10000
  };
  if (currentToken) {
    ioOptions.auth = { token: currentToken };
  }

  ioClient = io(serverUrl, ioOptions);

  ioClient.on("connect", () => {
    console.log("Connected to Filament Manager Socket.IO");
    pollState();
  });

  ioClient.on("connect_error", async (err) => {
    console.warn("Socket.IO connect_error:", err.message);
    if (err.message && err.message.toLowerCase().includes("auth")) {
      const newToken = await loginAndGetToken();
      if (newToken && ioClient) {
        ioClient.auth = { token: newToken };
      }
    }
  });

  ioClient.on("disconnect", (reason) => {
    console.warn("Socket.IO disconnected:", reason);
  });

  ioClient.on("print_state_update", (data) => {
    if (data && data.printer_id) {
      printStates[data.printer_id] = data.state;
      updateAllKeys();
    }
  });

  ioClient.on("ams_update", (data) => {
    if (data && data.printer_id) {
      amsData[data.printer_id] = data.ams;
      updateAllKeys();
    }
  });

  pollState();
}

// Sleep / Wake detection via timer drift
let lastHeartbeat = Date.now();
setInterval(() => {
  const now = Date.now();
  const diff = now - lastHeartbeat;
  lastHeartbeat = now;
  if (diff > 4000) {
    console.log(`[StreamDeck] System wake detected (time jump ${diff}ms). Refreshing connection...`);
    if (websocket && websocket.readyState !== WebSocket.OPEN && elgatoConnectParams) {
      connectElgatoStreamDeckSocket(
        elgatoConnectParams.port,
        elgatoConnectParams.uuid,
        elgatoConnectParams.registerEvent,
        elgatoConnectParams.info,
        elgatoConnectParams.actionInfo
      );
    }
    if (!ioClient || !ioClient.connected) {
      connectSocketIO();
    } else {
      pollState();
    }
  }
}, 1500);

// Fallback HTTP polling heartbeat every 8 seconds
setInterval(() => {
  pollState();
}, 8000);

function getActivePrinterState() {
  const ids = Object.keys(printStates);
  if (ids.length === 0) return null;
  // Prefer RUNNING printer
  for (let id of ids) {
    if (printStates[id].status === "RUNNING") return printStates[id];
  }
  return printStates[ids[0]];
}

function getActiveAms() {
  const ids = Object.keys(amsData);
  if (ids.length === 0) return null;
  return amsData[ids[0]];
}

function updateAllKeys() {
  const state = getActivePrinterState();
  if (!state) return;

  for (let ctxId in activeContexts) {
    const act = activeContexts[ctxId];
    drawKey(act.context, act.action, act.settings, state);
  }
}

function sendImageToContext(context, dataUrl) {
  if (websocket && websocket.readyState === WebSocket.OPEN) {
    websocket.send(JSON.stringify({
      event: "setImage",
      context: context,
      payload: {
        image: dataUrl,
        target: 0
      }
    }));
  }
}

function sendTitleToContext(context, title) {
  if (websocket && websocket.readyState === WebSocket.OPEN) {
    websocket.send(JSON.stringify({
      event: "setTitle",
      context: context,
      payload: {
        title: title,
        target: 0
      }
    }));
  }
}

// Orbit design tokens, mirrored from client/src/ui/tokens.css.
const T = {
  surface: "#1b2638",
  raised: "#223048",
  selected: "#233248",
  track: "#2b3a54",
  line: "#3a4d6e",
  text: "#eef2f8",
  muted: "#a9b6ca",
  accent: "#35d98b",
  accentSoft: "#17392f",
  accentText: "#6ff0b3",
  accentSurface: "#223a45",
  warning: "#ffb454",
  warningSoft: "#3a3020",
  danger: "#ff7b7f",
  dangerSoft: "#3c2330",
  info: "#6cb6ff",
  infoSoft: "#1e3150",
  outline: "rgba(255,255,255,0.28)"
};

const TONES = {
  accent: { bg: T.accentSoft, fg: T.accentText },
  warning: { bg: T.warningSoft, fg: T.warning },
  danger: { bg: T.dangerSoft, fg: T.danger },
  info: { bg: T.infoSoft, fg: T.info },
  neutral: { bg: T.selected, fg: T.muted }
};

// Same labels and tones as the web app's print phases.
const PHASES = {
  PREPARE: { label: "Preparing", tone: "info" },
  RUNNING: { label: "Printing", tone: "accent" },
  PAUSE: { label: "Paused", tone: "warning" },
  FINISH: { label: "Finished", tone: "accent" },
  FAILED: { label: "Failed", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "danger" },
  IDLE: { label: "Idle", tone: "neutral" }
};

const FONT = "Figtree, system-ui, sans-serif";

figtreeReady.then(() => updateAllKeys());

function setFont(size, weight) {
  ctx.font = `${weight} ${size}px ${FONT}`;
}

// Draws centred text, shrinking it and then cutting it short so it fits.
function text(value, x, y, size, color, { weight = 600, maxWidth = 132, minSize = 12 } = {}) {
  let str = String(value);
  let s = size;
  setFont(s, weight);
  while (ctx.measureText(str).width > maxWidth && s > minSize) {
    s -= 1;
    setFont(s, weight);
  }
  if (ctx.measureText(str).width > maxWidth) {
    while (str.length > 1 && ctx.measureText(str + "…").width > maxWidth) str = str.slice(0, -1);
    str += "…";
  }
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}

function label(value) {
  text(value, 72, 22, 20, T.muted);
}

function roundBox(x, y, w, h, r, fill, stroke) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

function pill(value, y, tone, { size = 19, dot = false } = {}) {
  const colors = TONES[tone] || TONES.neutral;
  const dotSpace = dot ? 16 : 0;
  setFont(size, 700);
  const width = Math.min(134, ctx.measureText(String(value)).width + dotSpace + 24);
  const height = size + 16;
  const left = 72 - width / 2;
  roundBox(left, y - height / 2, width, height, height / 2, colors.bg);
  if (dot) {
    ctx.fillStyle = colors.fg;
    ctx.beginPath();
    ctx.arc(left + 15, y, 4.5, 0, 2 * Math.PI);
    ctx.fill();
  }
  text(value, 72 + dotSpace / 2, y + 1, size, colors.fg, { weight: 700, maxWidth: width - dotSpace - 16, minSize: 11 });
}

// Ring gauge, always outlined so black and white filament stay visible.
function ring(cx, cy, radius, width, fraction, color) {
  const f = Math.max(0, Math.min(1, Number(fraction) || 0));
  const start = -Math.PI / 2;
  const mid = radius - width / 2;
  ctx.lineWidth = width;
  ctx.strokeStyle = T.track;
  ctx.beginPath();
  ctx.arc(cx, cy, mid, 0, 2 * Math.PI);
  ctx.stroke();
  if (f > 0) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, mid, start, start + f * 2 * Math.PI);
    ctx.stroke();
  }
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = T.outline;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
  ctx.stroke();
}

function bar(x, y, w, h, fraction, color) {
  const f = Math.max(0, Math.min(1, Number(fraction) || 0));
  roundBox(x, y, w, h, h / 2, T.track);
  if (f > 0) roundBox(x, y, Math.max(h, w * f), h, h / 2, color);
}

function getCurrentTray(state) {
  const ams = getActiveAms();
  if (!Array.isArray(ams) || !state.currentTrayId) return null;
  const [unitId, trayIdx] = state.currentTrayId.split('-');
  const unit = ams.find(a => a.id === unitId);
  return (unit && unit.tray && unit.tray.find(t => t.id === trayIdx)) || null;
}

function trayHex(tray) {
  const hex = tray && typeof tray.tray_color === "string" ? tray.tray_color.substring(0, 6) : "";
  return /^[0-9a-f]{6}$/i.test(hex) ? "#" + hex : null;
}

// Splits a print name over at most `maxLines` lines, breaking on spaces, _ and -.
function wrapLines(value, maxWidth, maxLines) {
  const parts = String(value).match(/[^\s_-]+[\s_-]*|[\s_-]+/g) || [""];
  const lines = [];
  let line = "";
  for (let part of parts) {
    if (ctx.measureText((line + part).trimEnd()).width <= maxWidth) {
      line += part;
      continue;
    }
    if (line) lines.push(line.trimEnd());
    line = part;
    while (ctx.measureText(line.trimEnd()).width > maxWidth) {
      let cut = line.length - 1;
      while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > maxWidth) cut--;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(last + "…").width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = last + "…";
  }
  return lines;
}

function drawTemperature(title, temp, target) {
  label(title);
  text(`${temp}°`, 72, 70, 48, T.text, { weight: 700 });
  if (target > 0) {
    pill(`Target ${target}°`, 117, "accent", { size: 17 });
  } else if (target !== null) {
    pill("Off", 117, "neutral", { size: 17 });
  }
}

// E1 air purifier, same bands as the web app (client/src/lib/purifier.js).
function getPurifier() {
  for (let id of Object.keys(printStates)) {
    const p = printStates[id] && printStates[id].purifier;
    if (p && p.connected === true) return p;
  }
  return null;
}

function purifierAir(pm) {
  if (!Number.isFinite(pm)) return null;
  if (pm <= 12) return { label: "Good", tone: "accent" };
  if (pm <= 35) return { label: "Moderate", tone: "warning" };
  return { label: "Poor", tone: "danger" };
}

function drawPurifier(p) {
  label("Air");
  if (!p || p.connected !== true) {
    text("Not", 72, 70, 22, T.muted);
    text("connected", 72, 96, 22, T.muted);
    return;
  }
  const air = purifierAir(p.pm);
  const tone = air ? TONES[air.tone].fg : T.muted;
  text(Number.isFinite(p.pm) ? String(p.pm) : "–", 72, 58, 40, tone, { weight: 700 });
  text(air ? `${air.label} · µg/m³` : "PM2.5", 72, 86, 15, T.muted);
  const left = Number.isFinite(p.filterUsed) && Number.isFinite(p.filterTotal) && p.filterTotal > 0
    ? Math.max(0, Math.min(100, Math.round(100 * (1 - p.filterUsed / p.filterTotal))))
    : null;
  if (left === null) {
    const mode = p.gear ? p.gear.charAt(0).toUpperCase() + p.gear.slice(1) : "On";
    pill(mode, 120, p.gear && p.gear !== "off" ? "accent" : "neutral", { size: 16 });
    return;
  }
  const barTone = left <= 10 ? T.danger : left <= 25 ? T.warning : T.accent;
  bar(18, 104, 108, 9, left / 100, barTone);
  text(`Filter ${left}%`, 72, 128, 16, left <= 25 ? barTone : T.muted);
}

function drawKey(context, action, settings, state) {
  ctx.clearRect(0, 0, 144, 144);
  ctx.fillStyle = T.surface;
  ctx.fillRect(0, 0, 144, 144);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const progress = Math.max(0, Math.min(100, state.progress || 0));
  const filament = trayHex(getCurrentTray(state)) || T.accent;

  if (action === "com.sweeneyuk.filamentmanager.state") {
    label("Status");
    const phase = PHASES[state.status] || { label: state.status || "Unknown", tone: "neutral" };
    const stage = state.stage && !["Printing", "Idle"].includes(state.stage) ? state.stage : null;
    pill(phase.label, stage ? 68 : 82, phase.tone, { size: 23, dot: true });
    if (stage) {
      setFont(17, 600);
      ctx.fillStyle = T.warning;
      wrapLines(stage, 130, 2).forEach((line, i) => ctx.fillText(line, 72, 108 + i * 21));
    }
  }
  else if (action === "com.sweeneyuk.filamentmanager.name") {
    label("Print");
    setFont(22, 700);
    const lines = wrapLines(state.name || "None", 130, 3);
    ctx.fillStyle = T.text;
    const top = 85 - (lines.length - 1) * 13;
    lines.forEach((line, i) => ctx.fillText(line, 72, top + i * 26));
  }
  else if (action === "com.sweeneyuk.filamentmanager.layer") {
    label("Layer");
    const layer = state.layerNum || 0;
    const total = state.totalLayerNum || 0;
    ring(72, 90, 50, 9, total > 0 ? layer / total : 0, filament);
    text(layer, 72, total > 0 ? 83 : 91, 32, T.text, { weight: 700, maxWidth: 72 });
    if (total > 0) text(`of ${total}`, 72, 110, 15, T.muted, { maxWidth: 70 });
  }
  else if (action === "com.sweeneyuk.filamentmanager.spool") {
    label("Spool");
    const tray = getCurrentTray(state);
    const hex = trayHex(tray);
    ring(72, 78, 40, 17, hex ? 1 : 0, hex || T.track);
    text((tray && tray.tray_type) || "Unknown", 72, 131, 18, tray ? T.text : T.muted);
  }
  else if (action === "com.sweeneyuk.filamentmanager.eta") {
    // Time left on top, finish time underneath, so neither has to be waited for.
    const idle = state.status === "IDLE" || state.status === "FINISH" || state.status === "FAILED" || state.status === "CANCELLED";
    let left = "–";
    let doneAt = "–";
    if (!idle) {
      const minutesLeft = state.remainingTime || 0;
      const hours = Math.floor(minutesLeft / 60);
      const mins = minutesLeft % 60;
      left = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
      const d = new Date();
      d.setMinutes(d.getMinutes() + minutesLeft);
      doneAt = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    }
    text("Time left", 72, 17, 17, T.muted);
    text(left, 72, 47, 36, idle ? T.muted : T.text, { weight: 700 });
    bar(18, 69, 108, 8, idle ? 0 : progress / 100, filament);
    text("Done at", 72, 97, 17, T.muted);
    text(doneAt, 72, 124, 36, idle ? T.muted : T.accentText, { weight: 700 });
  }
  else if (action === "com.sweeneyuk.filamentmanager.progress") {
    // One bar spread over five keys (720px); each key shows its own slice.
    const seg = parseInt(settings.segment || "1");
    const barWidth = 144 * 5 - 20;

    ctx.save();
    ctx.translate(-(seg - 1) * 144, 0);

    ctx.beginPath();
    ctx.roundRect(10, 52, barWidth, 40, 20);
    ctx.fillStyle = T.track;
    ctx.fill();

    ctx.save();
    ctx.clip();
    const filled = barWidth * progress / 100;
    if (filled > 0) {
      ctx.fillStyle = filament;
      ctx.fillRect(10, 52, filled, 40);
      ctx.fillStyle = T.outline;
      ctx.fillRect(10 + filled - 3, 52, 3, 40);
    }
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(10, 52, barWidth, 40, 20);
    ctx.lineWidth = 2;
    ctx.strokeStyle = T.outline;
    ctx.stroke();
    ctx.restore();

    if (seg === 3) {
      roundBox(26, 46, 92, 52, 26, T.surface, T.line);
      text(`${Math.round(progress)}%`, 72, 74, 32, T.text, { weight: 700, maxWidth: 80 });
    }
  }
  else if (action === "com.sweeneyuk.filamentmanager.tempnozzle") {
    let isDual = false;
    let leftTemp = state.nozzleLeftTemp;
    let rightTemp = state.nozzleRightTemp;
    let leftTarget = state.nozzleLeftTarget;
    let rightTarget = state.nozzleRightTarget;

    if (state.extruderInfo && Array.isArray(state.extruderInfo) && state.extruderInfo.length > 1) {
      isDual = true;
      // In Bambu dual-nozzle (X2D/H2D): Extruder id 1 is Left, id 0 is Right
      const left = state.extruderInfo.find(e => e.id === 1) || state.extruderInfo[1];
      const right = state.extruderInfo.find(e => e.id === 0) || state.extruderInfo[0];
      if (left && left.temp !== undefined) {
        leftTemp = left.temp > 1000 ? ((left.temp >> 16) & 0xFFFF) : left.temp;
        const tgt = left.temp & 0xFFFF;
        leftTarget = (tgt <= 350 && left.temp > 1000) ? tgt : (state.activeExtruder === 1 ? state.nozzleTarget : 0);
      }
      if (right && right.temp !== undefined) {
        rightTemp = right.temp > 1000 ? ((right.temp >> 16) & 0xFFFF) : right.temp;
        const tgt = right.temp & 0xFFFF;
        rightTarget = (tgt <= 350 && right.temp > 1000) ? tgt : (state.activeExtruder === 0 ? state.nozzleTarget : 0);
      }
    } else if (leftTemp !== undefined && rightTemp !== undefined) {
      isDual = true;
    }

    if (isDual) {
      label("Nozzles");

      const activeExt = state.activeExtruder !== undefined ? state.activeExtruder : 0;
      // In Bambu dual-nozzle, 0 = Right, 1 = Left. Also prioritize hotend target heating state.
      const isRightActive = (rightTarget > 0 && (!leftTarget || leftTarget === 0)) ||
                            (activeExt === 0 && !(leftTarget > 0 && (!rightTarget || rightTarget === 0)));
      const isLeftActive = !isRightActive;

      const column = (x, name, temp, target, isActive) => {
        roundBox(x, 40, 66, 98, 16, isActive ? T.accentSurface : T.raised, isActive ? T.accent : null);
        const cx = x + 33;
        text(name, cx, 58, 15, isActive ? T.accentText : T.muted, { weight: 700, maxWidth: 58 });
        text(`${temp || 0}°`, cx, 90, 28, T.text, { weight: 700, maxWidth: 58 });
        text(target > 0 ? `→ ${target}°` : "Off", cx, 120, 15, T.muted, { maxWidth: 58 });
      };
      column(4, "Left", leftTemp, leftTarget, isLeftActive);
      column(74, "Right", rightTemp, rightTarget, isRightActive);
    } else {
      drawTemperature("Nozzle", state.nozzleTemp || 0, state.nozzleTarget || 0);
    }
  }
  else if (action === "com.sweeneyuk.filamentmanager.tempbed") {
    drawTemperature("Bed", state.bedTemp || 0, state.bedTarget || 0);
  }
  else if (action === "com.sweeneyuk.filamentmanager.tempchamber") {
    let rawTemp = state.chamberTemp || 0;
    let target = state.chamberTarget || 0;
    if (rawTemp > 150) {
      if (rawTemp > 65535) {
        target = target || ((rawTemp >> 16) & 0xFFFF);
        rawTemp = rawTemp & 0xFFFF;
      } else if (rawTemp > 300 && (rawTemp & 0xFF) <= 150) {
        target = target || ((rawTemp >> 8) & 0xFF);
        rawTemp = rawTemp & 0xFF;
      } else if (rawTemp <= 150000) {
        rawTemp = Math.round(rawTemp / 1000);
      }
    }

    drawTemperature("Chamber", rawTemp, target > 0 ? target : null);
  }
  else if (action === "com.sweeneyuk.filamentmanager.energy") {
    label("Energy");

    const kwh = state.currentEnergy !== undefined ? state.currentEnergy : 0;
    text(kwh.toFixed(2), 72, 62, 42, T.text, { weight: 700 });
    text("kWh", 72, 90, 16, T.muted);

    let cost = 0;
    if (state.currentEnergyCost !== undefined && state.currentEnergyCost > 0) {
      cost = state.currentEnergyCost;
    } else if (kwh > 0 && state.energyRate > 0) {
      cost = kwh * state.energyRate;
    }
    pill(`£${cost.toFixed(2)}`, 120, "warning");
  }
  else if (action === "com.sweeneyuk.filamentmanager.purifier") {
    drawPurifier(getPurifier() || state.purifier);
  }

  sendImageToContext(context, canvas.toDataURL("image/png"));
}
