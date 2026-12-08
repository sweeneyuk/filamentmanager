// Regression: at the start of a print the printer still reports the previous print's
// final layer_num for a few messages. That must not count as layers printed.
// (Previously a 56.74 g plate was recorded as ~213 g.)
const test = require('node:test');
const assert = require('node:assert');
const { createSim, addRemote3mf, syntheticGcode } = require('./helpers/printSim');
const { parseGcodeUsage } = require('../gcodeUsage');

const GCODE = syntheticGcode(175);
const FULL = parseGcodeUsage(GCODE).totals[0];
addRemote3mf('/cache/plate.gcode.3mf', GCODE);

async function runScenario(staleLayer) {
  const sim = await createSim();
  await sim.send({ gcode_state: 'FINISH', layer_num: staleLayer, total_layer_num: staleLayer }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...sim.base() }, 20);
  for (let i = 0; i < 20; i++) await sim.send({ gcode_state: 'RUNNING', ...sim.base(), layer_num: staleLayer, total_layer_num: 175 }, 20);
  const midPrint = sim.state().totalGramsDeducted;
  await sim.runLayers(1, 175);
  await sim.send({ gcode_state: 'FINISH', ...sim.base(), layer_num: 175, total_layer_num: 175 }, 400);
  const out = { midPrint, spool: await sim.spoolUsed(), archive: (await sim.archives()).at(-1).filament_used_g };
  sim.stop();
  return out;
}

test('stale layer_num from the previous print does not over-deduct', async () => {
  const r = await runScenario(659);
  assert.ok(r.midPrint < FULL * 0.2, `live grams while stale ${r.midPrint.toFixed(2)} g`);
  assert.ok(Math.abs(r.spool - FULL) < 0.01, `spool deducted ${r.spool.toFixed(2)} g, expected ${FULL.toFixed(2)} g`);
  assert.ok(Math.abs(r.archive - FULL) < 0.01, `archive recorded ${r.archive.toFixed(2)} g`);
});

test('a normal print still deducts the full G-code total', async () => {
  const r = await runScenario(0);
  assert.ok(Math.abs(r.spool - FULL) < 0.01, `spool deducted ${r.spool.toFixed(2)} g`);
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
