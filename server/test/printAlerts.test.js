// Prints replayed through mqtt.js: which alerts go out, and when.
const test = require('node:test');
const assert = require('node:assert');
const { createSim, addRemote3mf, syntheticGcode, sleep, sentAlerts } = require('./helpers/printSim');
const { parseGcodeUsage } = require('../gcodeUsage');

const GCODE = syntheticGcode(175);
const NEEDED = parseGcodeUsage(GCODE).totals[0];
addRemote3mf('/cache/plate.gcode.3mf', GCODE);

const types = () => sentAlerts.map((a) => a.type);
async function start(left = 1000) {
  sentAlerts.length = 0;
  const sim = await createSim();
  await sim.dbm.runQuery("UPDATE spools SET used_weight = ?, color_name = 'Green' WHERE id = ?", [1000 - left, sim.spoolId]);
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...sim.base() }, 20);
  return sim;
}
const running = (sim, extra = {}) => ({ gcode_state: 'RUNNING', ...sim.base(), layer_num: 5, total_layer_num: 175, mc_percent: 3, ...extra });

test('a spool that will not last is alerted once and shown on the print', async () => {
  const sim = await start(20);
  await sim.runLayers(1, 30);
  await sleep(40);
  await sim.runLayers(31, 40);
  assert.deepEqual(types(), ['spool_short']);
  assert.match(sentAlerts[0].body, /^Green in AMS 1 slot 3 is about \d+ g short for plate\. It has 20 g left/);
  const [w] = sim.state().spoolWarnings;
  assert.ok(Math.abs(w.short - (NEEDED - 20)) < 0.01);
  sim.stop();
});

test('no spool alert when there is enough; one alert when the print finishes', async () => {
  const sim = await start();
  await sim.runLayers(1, 30);
  await sleep(40);
  await sim.runLayers(31, 34);
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), layer_num: 175 }, 400);
  assert.deepEqual(types(), ['finished']);
  assert.equal(sentAlerts[0].printerId, sim.printer.id, 'the picture comes from the right printer');
  assert.match(sentAlerts[0].body, /^plate is done\. It took 0 min and used \d+ g\.$/);
  assert.deepEqual(sim.state().spoolWarnings, []);
  sim.stop();
});

test('a failed print is alerted with how far it got; a cancelled one is not', async () => {
  let sim = await start();
  await sim.runLayers(1, 44);
  await sim.send({ gcode_state: 'FAILED', ...sim.base(), layer_num: 44, print_error: 117473287 }, 400);
  assert.deepEqual(types(), ['failed']);
  assert.match(sentAlerts[0].body, /plate stopped at 25%/);
  sim.stop();
  sim = await start();
  await sim.runLayers(1, 44);
  await sim.send({ gcode_state: 'FAILED', ...sim.base(), layer_num: 44, print_error: 50348044 }, 400);
  assert.deepEqual(types(), []);
  sim.stop();
});

test('a pause is alerted, unless it was paused by hand', async () => {
  const sim = await start();
  await sim.send(running(sim), 200);
  await sim.send(running(sim, { gcode_state: 'PAUSE', stg_cur: 16 }), 60);
  assert.deepEqual(types(), []);
  await sim.send(running(sim, { stg_cur: 0 }), 20);
  await sim.send(running(sim, { gcode_state: 'PAUSE', stg_cur: 17 }), 60);
  assert.deepEqual(types(), ['paused']);
  sim.stop();
});

test('a runout pause sends one runout alert, not a pause alert as well', async () => {
  const sim = await start();
  await sim.send(running(sim), 200);
  await sim.send(running(sim, { gcode_state: 'PAUSE' }), 5);
  for (let i = 0; i < 3; i++) await sim.send(running(sim, { gcode_state: 'PAUSE', stg_cur: 6 }), 25);
  assert.deepEqual(types(), ['runout']);
  assert.match(sentAlerts[0].body, /^Green in AMS 1 slot 3 is empty\. plate is paused at 3%/);
  sim.stop();
});

test('a restart mid-print does not repeat the spool alert, but still warns on screen', async () => {
  const sim = await start(20);
  await sim.runLayers(1, 30);
  await sleep(40);
  await sim.runLayers(31, 33);
  assert.deepEqual(types(), ['spool_short']);
  sim.restart();
  await sim.runLayers(34, 40);
  await sleep(40);
  await sim.runLayers(41, 44);
  assert.deepEqual(types(), ['spool_short']);
  assert.equal(sim.state().spoolWarnings.length, 1);
  sim.stop();
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
