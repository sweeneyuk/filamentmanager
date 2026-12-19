// Multi-colour prints: a tray change is only a run-out/auto-refill when the new tray holds the same
// filament as the old one. Normal colour swaps must never mark a spool as empty.
const test = require('node:test');
const assert = require('node:assert');
const { createSim, addRemote3mf } = require('./helpers/printSim');
const { parseGcodeUsage } = require('../gcodeUsage');

// Two-filament file: filament 0 on every layer, filament 1 on every layer from 1.
const G = ['; filament_density: 1.26,1.26', 'M83', 'M620 S0A', 'G1 X1 E100'];
for (let l = 1; l < 20; l++) G.push(`M73 L${l}`, 'M620 S0A', 'G1 X1 E100', 'M620 S1A', 'G1 X1 E50');
const TABLE = parseGcodeUsage(G.join('\n'));
addRemote3mf('/cache/two.gcode.3mf', G.join('\n'),
  '<config><plate><metadata key="index" value="1"/>' +
  '<filament id="1" type="PLA" color="#FF0000" used_g="3"/><filament id="2" type="PLA" color="#0000FF" used_g="1"/>' +
  '</plate></config>');

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} != ${b}`);
const RED = 'FF0000FF';
const BLUE = '0000FFFF';

async function setup(mapping) {
  const sim = await createSim();
  const spool = async (tray, color) => {
    const id = (await sim.dbm.runQuery('INSERT INTO spools (color, total_weight, empty_weight, used_weight) VALUES (?, 1000, 250, 0)', [color])).lastID;
    await sim.dbm.runQuery('INSERT INTO ams_assignments (printer_id, tray_id, spool_id) VALUES (?,?,?)', [sim.printer.id, tray, id]);
    return id;
  };
  await sim.dbm.runQuery('DELETE FROM ams_assignments');
  const ids = { '0-0': await spool('0-0', '#FF0000'), '0-1': await spool('0-1', '#0000FF'), '0-2': await spool('0-2', '#FF0000') };
  const msg = (trayNow, extra = {}) => ({
    gcode_file: '/cache/two.gcode.3mf', subtask_name: 'two', ams_mapping: mapping,
    ams: { ams: [{ id: '0', tray: [
      { id: '0', tray_type: 'PLA', tray_color: RED },
      { id: '1', tray_type: 'PLA', tray_color: BLUE },
      { id: '2', tray_type: 'PLA', tray_color: RED },
      { id: '3' },
    ] }], tray_now: String(trayNow) },
    ...extra,
  });
  const used = async (tray) => (await sim.dbm.getQuery('SELECT used_weight FROM spools WHERE id = ?', [ids[tray]])).used_weight;
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...msg(0) }, 20);
  await sim.send({ gcode_state: 'RUNNING', ...msg(0), layer_num: 0, total_layer_num: 20 }, 200);
  return { sim, msg, used };
}

// Alternates red/blue each layer; from layer `refillAt` red feeds from `refillTray`.
async function run({ sim, msg }, { refillAt = Infinity, refillTray = 2, upTo = 19 } = {}) {
  for (let l = 1; l <= upTo; l++) {
    const red = l >= refillAt ? refillTray : 0;
    await sim.send({ gcode_state: 'RUNNING', ...msg(red), layer_num: l, total_layer_num: 20, mc_percent: l * 5 }, 5);
    await sim.send({ gcode_state: 'RUNNING', ...msg(1), layer_num: l, total_layer_num: 20, mc_percent: l * 5 }, 5);
  }
  await sim.send({ gcode_state: 'FINISH', ...msg(1), layer_num: 20, total_layer_num: 20 }, 400);
}

test('colour swaps with an unmapped second filament never empty a spool', async () => {
  const s = await setup([0, 65279]); // X2D reports the other nozzle's slot as unmapped
  await run(s);
  assert.ok(await s.used('0-0') < 1000, `red spool emptied: ${await s.used('0-0')}`);
  assert.ok(await s.used('0-1') < 1000, `blue spool emptied: ${await s.used('0-1')}`);
  near(await s.used('0-0'), TABLE.totals[0], 'red spool charged its G-code usage');
  s.sim.stop();
});

test('red runs out and auto-refills from a matching tray: only the empty red spool is emptied', async () => {
  const s = await setup([0, 1]);
  await run(s, { refillAt: 8, refillTray: 2 });
  assert.equal(await s.used('0-0'), 1000, 'run-out spool marked empty');
  assert.ok(await s.used('0-1') < 1000, `blue spool emptied: ${await s.used('0-1')}`);
  assert.ok(await s.used('0-2') < 1000, `refill spool emptied: ${await s.used('0-2')}`);
  near(await s.used('0-1'), TABLE.totals[1], 'blue spool charged its G-code usage');
  s.sim.stop();
});

test('red runs out with the second filament unmapped: blue and refill spools survive', async () => {
  const s = await setup([0, 65279]);
  await run(s, { refillAt: 8, refillTray: 2 });
  assert.equal(await s.used('0-0'), 1000, 'run-out spool marked empty');
  assert.ok(await s.used('0-1') < 1000, `blue spool emptied: ${await s.used('0-1')}`);
  assert.ok(await s.used('0-2') < 1000, `refill spool emptied: ${await s.used('0-2')}`);
  s.sim.stop();
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
