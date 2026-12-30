// A roll that is waiting for a settled reading is looked at again even if the printer sends nothing new.
process.env.FM_AMS_WAIT_MS = '50';
const test = require('node:test');
const assert = require('node:assert');
const { createSim, sleep } = require('./helpers/printSim');

test('a waiting roll is added without another AMS report', async () => {
  const sim = await createSim();
  const before = (await sim.dbm.allQuery('SELECT id FROM spools')).length;
  const tray = { id: '3', tag_uid: 'NEW-LEFT', tray_uuid: 'NEW-UUID', tray_type: 'PETG', tray_color: '000000FF', remain: -1 };
  await sim.send({ ams: { ams: [{ id: '0', tray: [tray] }] } }, 100);
  assert.strictEqual((await sim.dbm.allQuery('SELECT id FROM spools')).length, before);
  await sleep(1300);
  const added = await sim.dbm.getQuery("SELECT s.id FROM spools s JOIN ams_assignments a ON a.spool_id = s.id WHERE s.tray_uuid = 'NEW-UUID' AND a.tray_id = '0-3'");
  assert.ok(added);
  sim.stop();
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
