const test = require('node:test');
const assert = require('node:assert');
const { startServer } = require('./helpers/liveServer');

test('spools can be marked as ordered or not wanted, and unmarked', async (t) => {
  const app = await startServer();
  t.after(() => app.stop());
  const token = await app.setup();
  const call = (method, url, body) => app.call(method, url, { token, body });
  const add = async () => (await call('POST', '/api/spools', { brand_id: 1, material_id: 1, color: '#112233', cost: 20, total_weight: 1000, empty_weight: 250 })).json.id;
  const ids = [await add(), await add(), await add()];
  const statuses = async () => (await call('GET', '/api/spools')).json.filter((s) => ids.includes(s.id)).sort((a, b) => a.id - b.id).map((s) => s.shopping_status);

  assert.strictEqual((await call('PUT', '/api/shopping', { spool_ids: ids.slice(0, 2), status: 'ordered' })).status, 200);
  assert.deepStrictEqual(await statuses(), ['ordered', 'ordered', null]);
  // Saving the edit form must not lose the mark.
  const first = (await call('GET', '/api/spools')).json.find((s) => s.id === ids[0]);
  await call('PUT', `/api/spools/${ids[0]}`, { ...first, location: 'Shelf A' });
  assert.deepStrictEqual(await statuses(), ['ordered', 'ordered', null]);
  await call('PUT', '/api/shopping', { spool_ids: [ids[0]], status: 'buy' });
  assert.deepStrictEqual(await statuses(), [null, 'ordered', null]);

  for (const bad of [{ spool_ids: [], status: 'skip' }, { spool_ids: ['1'], status: 'skip' }, { spool_ids: ids, status: 'x' }, {}]) {
    assert.strictEqual((await call('PUT', '/api/shopping', bad)).status, 400);
  }
});
