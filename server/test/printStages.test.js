// The printer's stage codes are shown as names.
const test = require('node:test');
const assert = require('node:assert');
const { createSim } = require('./helpers/printSim');
const { PRINT_STAGES, stageName } = require('../printStages');

test('every stage Bambu Studio knows has a name', () => {
  for (let code = -1; code <= 77; code++) assert.ok(PRINT_STAGES[code], `stage ${code} has no name`);
  assert.equal(stageName('66'), 'Purifying chamber air');
  assert.equal(stageName(255), 'Idle');
});

test('a stage added since keeps its number', () => {
  assert.equal(stageName(999), 'Stage 999');
});

test('the live print shows the name of the stage the printer reports', async () => {
  const sim = await createSim();
  await sim.send({ gcode_state: 'RUNNING', ...sim.base(), stg_cur: 66 }, 20);
  assert.equal(sim.state().stage, 'Purifying chamber air');
  sim.stop();
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
