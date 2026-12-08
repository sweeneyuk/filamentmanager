// End-to-end: prints replayed through mqtt.js; filament is deducted once, at the end, from the G-code.
const test = require('node:test');
const assert = require('node:assert');
const { createSim, addRemote3mf, syntheticGcode, sleep } = require('./helpers/printSim');
const { parseGcodeUsage, usageUpTo } = require('../gcodeUsage');

const GCODE = syntheticGcode(175);
const TABLE = parseGcodeUsage(GCODE);
const FULL = TABLE.totals[0];
const upTo = (n) => usageUpTo(TABLE, n)[0];
addRemote3mf('/cache/plate.gcode.3mf', GCODE);

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} != ${b}`);
const CANCEL = 50348044;

async function start(sim) {
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...sim.base() }, 20);
}
async function end(sim, print) {
  await sim.send({ ...sim.base(), ...print }, 400);
}

test('FINISH deducts the G-code total once; spool untouched during the print', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 100);
  assert.equal(await sim.spoolUsed(), 0, 'no spool writes mid-print');
  await sim.runLayers(101, 175);
  await end(sim, { gcode_state: 'FINISH', layer_num: 175, total_layer_num: 175 });
  near(await sim.spoolUsed(), FULL, 'spool');
  const [a] = await sim.archives();
  near(a.filament_used_g, FULL, 'archive');
  assert.equal(a.status, 'FINISH');
  assert.equal(a.usage_source, 'gcode');
  assert.ok(a.deducted_at);
  assert.equal(a.print_file_path, `/prints/${a.id}.gcode.3mf`);
  const rows = await sim.archiveSpools();
  assert.equal(rows.length, 1);
  near(rows[0].weight_used_g, FULL, 'archive_spools');
  sim.stop();
});

test('live state.totalGramsDeducted follows the table mid-print', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 30);
  near(sim.state().totalGramsDeducted, upTo(30), 'live grams');
  assert.equal(await sim.spoolUsed(), 0);
  sim.stop();
});

test('FAILED at layer 44 deducts usage up to layer 44', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 44);
  await end(sim, { gcode_state: 'FAILED', layer_num: 44, total_layer_num: 175, print_error: 117473287 });
  near(await sim.spoolUsed(), upTo(44), 'spool');
  const [a] = await sim.archives();
  assert.equal(a.status, 'FAILED');
  sim.stop();
});

test('cancel at layer 10 is recorded as CANCELLED and charged up to layer 10', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 10);
  await end(sim, { gcode_state: 'FAILED', layer_num: 10, total_layer_num: 175, print_error: CANCEL });
  near(await sim.spoolUsed(), upTo(10), 'spool');
  const [a] = await sim.archives();
  assert.equal(a.status, 'CANCELLED');
  sim.stop();
});

test('cancel before any layer is CANCELLED and charged layer 0 only', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.send({ gcode_state: 'RUNNING', ...sim.base(), layer_num: 0, total_layer_num: 175 }, 300);
  await end(sim, { gcode_state: 'FAILED', layer_num: 0, total_layer_num: 175, print_error: CANCEL });
  near(await sim.spoolUsed(), upTo(0), 'spool');
  assert.equal((await sim.archives())[0].status, 'CANCELLED');
  sim.stop();
});

test('a second FINISH message does not deduct again', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 175);
  await end(sim, { gcode_state: 'FINISH', layer_num: 175, total_layer_num: 175 });
  await sim.send({ gcode_state: 'IDLE' }, 20);
  await end(sim, { gcode_state: 'FINISH', layer_num: 175, total_layer_num: 175 });
  near(await sim.spoolUsed(), FULL, 'spool');
  sim.stop();
});

test('IDLE blip at layer 60 then RUNNING keeps one archive and one deduction', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 60);
  await sim.send({ gcode_state: 'IDLE' }, 30);
  await sim.runLayers(61, 175);
  await end(sim, { gcode_state: 'FINISH', layer_num: 175, total_layer_num: 175 });
  const archives = await sim.archives();
  assert.equal(archives.length, 1, 'one archive');
  near(await sim.spoolUsed(), FULL, 'spool');
  sim.stop();
});

test('server restart at layer 80 still deducts the full total once', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 80);
  await sleep(50);
  sim.restart();
  await sim.runLayers(81, 175);
  await end(sim, { gcode_state: 'FINISH', layer_num: 175, total_layer_num: 175 });
  assert.equal((await sim.archives()).length, 1);
  near(await sim.spoolUsed(), FULL, 'spool');
  sim.stop();
});

test('server restart then failure charges up to the failed layer', async () => {
  const sim = await createSim();
  await start(sim);
  await sim.runLayers(1, 80);
  sim.restart();
  await sim.runLayers(81, 90);
  await end(sim, { gcode_state: 'FAILED', layer_num: 90, total_layer_num: 175 });
  near(await sim.spoolUsed(), upTo(90), 'spool');
  sim.stop();
});

test('no file on the printer: usage_source none, nothing deducted', async () => {
  const sim = await createSim();
  const missing = { gcode_file: '/cache/missing.gcode.3mf', subtask_name: 'zz-missing' };
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...sim.base(), ...missing }, 20);
  for (let l = 1; l <= 20; l++) await sim.send({ gcode_state: 'RUNNING', ...sim.base(), ...missing, layer_num: l, total_layer_num: 20 }, l === 1 ? 150 : 2);
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), ...missing, layer_num: 20, total_layer_num: 20 }, 400);
  assert.equal(await sim.spoolUsed(), 0);
  const [a] = await sim.archives();
  assert.equal(a.usage_source, 'none');
  assert.equal(a.filament_used_g, null);
  sim.stop();
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
