import test from 'node:test';
import assert from 'node:assert/strict';
import { lowFilaments, sameFilament } from './shopping.js';

const spool = (o) => ({
  brand_name: 'Bambu Lab', material_name: 'PLA', subtype: 'Basic', color: '#000000', color_name: 'Black', cost: 20,
  total_weight: 1000, used_weight: 0, archived: 0, created_at: '2026-10-01 10:00:00', ...o,
});
const low = (spools) => lowFilaments(spools, 200, {});

test('a full spare keeps a filament off the list', () => {
  assert.deepEqual(low([spool({ id: 1, used_weight: 950 }), spool({ id: 2 })]), []);
});

test('nearly empty matching spools are added up into one line', () => {
  const [line, ...rest] = low([spool({ id: 1, used_weight: 950 }), spool({ id: 2, used_weight: 940 })]);
  assert.equal(rest.length, 0);
  assert.equal(line.grams, 110);
  assert.deepEqual(line.ids, [1, 2]);
});

test('archived spools do not count as stock, but lend their store link', () => {
  const [line] = low([spool({ id: 1, archived: 1, shopify_variant_id: '55' }), spool({ id: 2, used_weight: 1000 })]);
  assert.equal(line.grams, 0);
  assert.match(line.url, /variant=55$/);
  assert.deepEqual(low([spool({ id: 1, archived: 1, used_weight: 1000 })]), []);
});

test('spools match by swatch or by colour name, within one brand, material and type', () => {
  const a = spool({ id: 1 });
  assert.ok(sameFilament(a, spool({ color_name: null, brand_name: 'Bambu', subtype: null })));
  assert.ok(sameFilament(a, spool({ color: '#0a0a0a' })));
  assert.ok(!sameFilament(a, spool({ subtype: 'Matte' })));
  assert.ok(!sameFilament(a, spool({ brand_name: 'Polymaker' })));
  assert.ok(!sameFilament(a, spool({ color: '#ffffff', color_name: null })));
  // One spool linking two others brings all three together.
  assert.deepEqual(low([
    spool({ id: 1, color: '#111111', color_name: 'Black', used_weight: 950 }),
    spool({ id: 2, color: '#222222', color_name: null, used_weight: 950 }),
    spool({ id: 3, color: '#222222', color_name: 'Black', used_weight: 950 }),
  ]).map((f) => f.ids.length), [3]);
});

test('ordered and not buying again last until a newer spool arrives', () => {
  const marked = spool({ id: 1, used_weight: 950, shopping_status: 'ordered', shopping_at: '2026-12-01 10:00:00' });
  assert.equal(low([marked])[0].status, 'ordered');
  assert.equal(low([marked, spool({ id: 2, used_weight: 990, created_at: '2026-12-05 10:00:00' })])[0].status, 'buy');
  assert.equal(low([{ ...marked, shopping_status: null }])[0].status, 'buy');
});
