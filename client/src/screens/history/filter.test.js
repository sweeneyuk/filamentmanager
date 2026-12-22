import test from 'node:test';
import assert from 'node:assert/strict';
import { filterPrints, NO_FILTERS } from './filter.js';

const prints = [
  { id: 1, print_name: 'Desk_tidy_v2', status: 'FINISH', created_at: '2026-12-20 10:00:00', spools_used: [{ brand: 'Bambu Lab', material: 'PLA', color: '#9d2235', color_name: 'Maroon' }] },
  { id: 2, print_name: 'Bracket', status: 'FAILED', created_at: '2026-11-01 10:00:00', spools_used: [{ brand: 'Polymaker', material: 'PETG', color: '#000000' }] },
  { id: 3, print_name: null, status: 'COMPLETED', created_at: '2025-01-01 10:00:00', spools_used: [] },
];
const now = new Date('2026-12-22T10:00:00').getTime();
const ids = (f) => filterPrints(prints, { ...NO_FILTERS, ...f }, now).map((p) => p.id);

test('no filters show every print', () => assert.deepEqual(ids({}), [1, 2, 3]));
test('search covers the name, filament and colour family', () => {
  assert.deepEqual(ids({ search: 'desk tidy' }), [1]);
  assert.deepEqual(ids({ search: 'red' }), [1]);
  assert.deepEqual(ids({ search: 'polymaker black' }), [2]);
});
test('result, material and period filters combine', () => {
  assert.deepEqual(ids({ status: 'Finished' }), [1, 3]);
  assert.deepEqual(ids({ material: 'PETG' }), [2]);
  assert.deepEqual(ids({ period: '7' }), [1]);
  assert.deepEqual(ids({ period: '365', status: 'Failed' }), [2]);
});
