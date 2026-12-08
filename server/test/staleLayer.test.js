// Replays a print through the real MQTT handler with stubbed MQTT/FTP/HA.
// Regression: at the start of a print the printer still reports the previous print's
// final layer_num for a few messages. The catch-up step used to deduct every layer
// from 0 to that stale number, so a 56.74 g plate was recorded as ~213 g.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const EventEmitter = require('events');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-test-'));
process.env.FM_DATA_DIR = dataDir;

const AdmZip = require('adm-zip');
const local3mf = path.join(dataDir, 'plate.gcode.3mf');
const zip = new AdmZip();
zip.addFile('Metadata/slice_info.config', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<config><plate>
  <metadata key="index" value="1"/>
  <metadata key="weight" value="56.74"/>
  <filament id="7" type="PLA" color="#3F8E43" used_m="18.72" used_g="56.74"/>
  <layer_filament_lists><layer_filament_list filament_list="6" layer_ranges="0 174" /></layer_filament_lists>
</plate></config>`));
zip.writeZip(local3mf);
const REMOTE = '/cache/plate.gcode.3mf';

let fakeClient;
const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'mqtt') {
    return { connect: () => (fakeClient = Object.assign(new EventEmitter(), { subscribe() {}, end() {} })) };
  }
  if (req === './ha') return { getPrinterEnergyUsage: async () => 0, getEnergyRate: async () => 0 };
  if (req === './camera') return { captureCameraSnapshot: async () => null, extractFrameFromMp4: async () => null };
  if (req === './ai') return { analyzePrint: async () => null };
  return origLoad.apply(this, arguments);
};
const ftp = require('basic-ftp');
ftp.Client.prototype.access = async function () {};
ftp.Client.prototype.close = function () {};
ftp.Client.prototype.size = async function (p) { if (p === REMOTE) return 1; throw new Error('550'); };
ftp.Client.prototype.list = async function () { return []; };
ftp.Client.prototype.downloadTo = async function (local, remote) {
  if (remote !== REMOTE) throw new Error('550');
  fs.copyFileSync(local3mf, local);
};

const dbm = require('../database');
const mqtt = require('../mqtt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = () => { const o = console.log; console.log = () => {}; return () => { console.log = o; }; };

async function runScenario({ staleLayer }) {
  await dbm.runQuery('DELETE FROM spools');
  await dbm.runQuery('DELETE FROM ams_assignments');
  await dbm.runQuery('DELETE FROM printers');
  await dbm.runQuery("INSERT INTO printers (name, ip, serial, access_code) VALUES ('X2D','1.2.3.4','SER','code')");
  const printer = await dbm.getQuery('SELECT * FROM printers ORDER BY id DESC LIMIT 1');
  const sp = await dbm.runQuery("INSERT INTO spools (color, total_weight, empty_weight, used_weight) VALUES ('#3F8E43', 1000, 250, 0)");
  await dbm.runQuery('INSERT INTO ams_assignments (printer_id, tray_id, spool_id) VALUES (?,?,?)', [printer.id, '0-2', sp.lastID]);

  mqtt.connectPrinter(printer);
  const send = async (print, wait = 2) => { fakeClient.emit('message', 't', Buffer.from(JSON.stringify({ print }))); await sleep(wait); };
  const mapping = [65535, 65535, 65535, 65535, 65535, 65535, 2, 65535, 65535];
  const base = { gcode_file: REMOTE, subtask_name: 'plate', ams_mapping: mapping,
    ams: { ams: [{ id: '0', tray: [{ id: '0' }, { id: '1' }, { id: '2', tray_type: 'PLA' }, { id: '3' }] }], tray_now: '2' } };

  // Printer idling after the previous print, still reporting its last layer.
  await send({ gcode_state: 'FINISH', layer_num: staleLayer, total_layer_num: staleLayer }, 20);
  await send({ gcode_state: 'PREPARE', ...base }, 20);
  // First RUNNING messages still carry the previous print's layer_num.
  for (let i = 0; i < 20; i++) await send({ gcode_state: 'RUNNING', ...base, layer_num: staleLayer, total_layer_num: 175 }, 20);
  for (let l = 0; l <= 175; l++) await send({ gcode_state: 'RUNNING', ...base, layer_num: l, total_layer_num: 175 }, 3);
  await send({ gcode_state: 'FINISH', ...base, layer_num: 175, total_layer_num: 175 }, 1500);

  const spool = await dbm.getQuery('SELECT used_weight FROM spools WHERE id = ?', [sp.lastID]);
  const arch = await dbm.getQuery('SELECT filament_used_g FROM archives ORDER BY id DESC LIMIT 1');
  mqtt.disconnectPrinter(printer.id);
  return { spool: spool.used_weight, archive: arch.filament_used_g };
}

test('stale layer_num from the previous print does not over-deduct', async () => {
  await dbm.initDb();
  const restore = quiet();
  let r;
  try { r = await runScenario({ staleLayer: 659 }); } finally { restore(); }
  assert.ok(Math.abs(r.spool - 56.74) < 0.5, `spool deducted ${r.spool.toFixed(2)} g, expected ~56.74 g`);
  assert.ok(Math.abs(r.archive - 56.74) < 0.5, `archive recorded ${r.archive.toFixed(2)} g, expected ~56.74 g`);
});

test('a normal print still deducts the slicer weight', async () => {
  const restore = quiet();
  let r;
  try { r = await runScenario({ staleLayer: 0 }); } finally { restore(); }
  assert.ok(Math.abs(r.spool - 56.74) < 0.5, `spool deducted ${r.spool.toFixed(2)} g`);
  assert.ok(Math.abs(r.archive - 56.74) < 0.5, `archive recorded ${r.archive.toFixed(2)} g`);
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
