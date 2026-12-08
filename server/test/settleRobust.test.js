// Review findings: settling must survive restarts, interleaved messages, X2D second-nozzle mapping,
// stale "In Progress" records, aborted prints, and cancel codes split across messages.
const test = require('node:test');
const assert = require('node:assert');
const { createSim, addRemote3mf, syntheticGcode, sleep } = require('./helpers/printSim');
const { parseGcodeUsage, usageUpTo } = require('../gcodeUsage');

const GCODE = syntheticGcode(175);
const TABLE = parseGcodeUsage(GCODE);
const FULL = TABLE.totals[0];
const upTo = (n) => usageUpTo(TABLE, n)[0];
addRemote3mf('/cache/plate.gcode.3mf', GCODE);

// Two-filament file: filament 0 on layers 0-9, filament 1 on layers 5-9.
const TWO = ['; filament_density: 1.26,1.26', 'M83', 'M620 S0A', 'G1 X1 E100'];
for (let l = 1; l < 10; l++) {
  TWO.push(`M73 L${l}`, 'M620 S0A', 'G1 X1 E100');
  if (l >= 5) TWO.push('M620 S1A', 'G1 X1 E50');
}
const TWO_TABLE = parseGcodeUsage(TWO.join('\n'));
addRemote3mf('/cache/two.gcode.3mf', TWO.join('\n'),
  '<config><plate><metadata key="index" value="1"/>' +
  '<filament id="1" type="PLA" used_g="3"/><filament id="2" type="PLA" used_g="1"/>' +
  '<layer_filament_lists><layer_filament_list filament_list="0" layer_ranges="0 4" /><layer_filament_list filament_list="0 1" layer_ranges="5 9" /></layer_filament_lists>' +
  '</plate></config>');

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} != ${b}`);
const CANCEL = 50348044;
const start = async (sim) => {
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...sim.base() }, 20);
};

test('restart, then the first message after restart is FINISH: the print is still charged once', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 170);
  await sleep(50);
  sim.restart();
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), layer_num: 175, total_layer_num: 175 }, 400);
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), layer_num: 175, total_layer_num: 175 }, 200);
  near(await sim.spoolUsed(), FULL, 'spool');
  const [a] = await sim.archives();
  assert.equal(a.status, 'FINISH');
  assert.ok(a.deducted_at);
  sim.stop();
});

test('FINISH, IDLE, FINISH with no gap: charged in full exactly once', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 100);
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), layer_num: 175, total_layer_num: 175 }, 0);
  await sim.send({ gcode_state: 'IDLE' }, 0);
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), layer_num: 175, total_layer_num: 175 }, 600);
  near(await sim.spoolUsed(), FULL, 'spool');
  const [a] = await sim.archives();
  assert.equal(a.usage_source, 'gcode');
  near(a.filament_used_g, FULL, 'archive');
  assert.ok(a.duration_seconds >= 0 && a.duration_seconds < 3600, `duration ${a.duration_seconds}`);
  assert.equal((await sim.archiveSpools()).length, 1);
  sim.stop();
});

test('X2D second-nozzle slot (65279) learned mid-print: each filament goes to its own spool', async () => {
  const sim = await createSim();
  const sp2 = (await sim.dbm.runQuery("INSERT INTO spools (color, total_weight, empty_weight, used_weight) VALUES ('#000000', 1000, 250, 0)")).lastID;
  await sim.dbm.runQuery('INSERT INTO ams_assignments (printer_id, tray_id, spool_id) VALUES (?,?,?)', [sim.printer.id, '0-3', sp2]);
  const two = (trayNow, extra = {}) => ({ ...sim.base('/cache/two.gcode.3mf'), subtask_name: 'two', ams_mapping: [2, 65279],
    ams: { ams: [{ id: '0', tray: [{ id: '0' }, { id: '1' }, { id: '2', tray_type: 'PLA' }, { id: '3', tray_type: 'PLA' }] }], tray_now: trayNow }, ...extra });
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...two('2') }, 20);
  for (let l = 0; l <= 9; l++) {
    await sim.send({ gcode_state: 'RUNNING', ...two('2'), layer_num: l, total_layer_num: 10 }, l === 0 ? 200 : 5);
    if (l >= 5) await sim.send({ gcode_state: 'RUNNING', ...two('3'), layer_num: l, total_layer_num: 10 }, 5);
  }
  await sim.send({ gcode_state: 'FINISH', ...two('2'), layer_num: 10, total_layer_num: 10 }, 400);
  near(await sim.spoolUsed(), TWO_TABLE.totals[0], 'spool A');
  const b = await sim.dbm.getQuery('SELECT used_weight FROM spools WHERE id = ?', [sp2]);
  near(b.used_weight, TWO_TABLE.totals[1], 'spool B');
  sim.stop();
});

test('restart recovery ignores an old In Progress record from a different print', async () => {
  const sim = await createSim();
  // Old abandoned record with a high layer; the new print started while the server was down.
  const old = (await sim.dbm.runQuery("INSERT INTO archives (printer_id, print_name, status, max_layer_reached) VALUES (?, 'old print', 'In Progress', 170)", [sim.printer.id])).lastID;
  sim.restart();
  await sim.runLayers(20, 30);
  await sim.send({ gcode_state: 'FAILED', ...sim.base(), layer_num: 30, total_layer_num: 175, print_error: 1 }, 400);
  near(await sim.spoolUsed(), upTo(30), 'spool');
  const oldRow = await sim.dbm.getQuery('SELECT status, deducted_at FROM archives WHERE id = ?', [old]);
  assert.equal(oldRow.status, 'In Progress');
  assert.equal(oldRow.deducted_at, null);
  sim.stop();
});

test('aborted print (RUNNING -> IDLE) then a new print of the same file: two separate records, each charged', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 60);
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 30);
  await sim.send({ gcode_state: 'PREPARE', ...sim.base() }, 20);
  await sim.runLayers(1, 175);
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), layer_num: 175, total_layer_num: 175 }, 400);
  const archives = await sim.archives();
  assert.equal(archives.length, 2, 'two records');
  assert.equal(archives[0].status, 'FAILED');
  near(archives[0].filament_used_g, upTo(60), 'aborted record');
  near(archives[1].filament_used_g, FULL, 'new record');
  near(await sim.spoolUsed(), upTo(60) + FULL, 'spool');
  sim.stop();
});

test('cancel code sent in an earlier message than FAILED is still recorded as CANCELLED', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 10);
  await sim.send({ print_error: CANCEL }, 5);
  await sim.send({ gcode_state: 'FAILED', ...sim.base(), layer_num: 10, total_layer_num: 175 }, 400);
  assert.equal((await sim.archives())[0].status, 'CANCELLED');
  sim.stop();
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
