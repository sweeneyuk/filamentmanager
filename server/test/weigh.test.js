const test = require('node:test');
const assert = require('node:assert');
const { startServer } = require('./helpers/liveServer');

test('weighing a spool sets what is left', async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  const token = await app.setup();
  const call = (method, url, body) => app.call(method, url, { token, body });
  const { id } = (await call('POST', '/api/spools', { brand_id: 1, material_id: 1, color: '#112233', cost: 20, total_weight: 1000, empty_weight: 250, used_weight: 100, location: 'Shelf A' })).json;
  const spool = async () => (await call('GET', '/api/spools')).json.find((s) => s.id === id);
  const weigh = (scale_weight, empty_weight = 250, spoolId = id) => call('POST', `/api/spools/${spoolId}/weigh`, { scale_weight, empty_weight });

  assert.strictEqual((await weigh(862, 240)).status, 200);
  const after = await spool();
  assert.strictEqual(after.used_weight, 378);
  assert.strictEqual(after.empty_weight, 240);
  assert.strictEqual(after.location, 'Shelf A');

  await weigh(200);
  assert.strictEqual((await spool()).used_weight, 1000);
  await weigh(1290);
  assert.strictEqual((await spool()).used_weight, 0);

  for (const bad of [0, -5, 'abc', undefined]) assert.strictEqual((await weigh(bad)).status, 400);
  assert.strictEqual((await call('POST', `/api/spools/${id}/weigh`, { scale_weight: 800 })).status, 400);
  assert.strictEqual((await weigh(800, 250, 9999)).status, 404);
  assert.strictEqual((await app.call('POST', `/api/spools/${id}/weigh`, { body: { scale_weight: 800, empty_weight: 250 } })).status, 401);
  assert.strictEqual((await spool()).used_weight, 0);
});
