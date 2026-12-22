import test from 'node:test';
import assert from 'node:assert/strict';
import { toPrints, summarise, chartScale } from './analytics.js';

const NOW = new Date(2026, 11, 22, 10);
const row = (o) => ({
  id: 1, print_name: 'A', status: 'FINISH', duration_seconds: 3600, created_at: '2026-12-20 10:00:00', total_cost: 1, energy_cost: 0.2,
  filament_cost: 0.8, filament_used_g: 50, brand: 'Bambu Lab', material: 'PLA', subtype: 'Basic', color: '#000000', color_name: 'Black', ...o,
});
const run = (rows, period = '12m') => summarise(toPrints(rows), period, NOW);

test('a print with two spools is counted once and its filament split', () => {
  const s = run([row({ spool_weight_used_g: 30 }), row({ spool_weight_used_g: 20, material: 'PETG' })]);
  assert.equal(s.prints, 1);
  assert.equal(s.cost, 1);
  assert.equal(s.grams, 50);
  assert.deepEqual(s.used.map((u) => [u.name, u.grams]), [['Bambu Lab PLA Basic, Black', 30], ['Bambu Lab PETG Basic, Black', 20]]);
});

test('older prints without a weight per spool are not counted twice', () => {
  const s = run([row({ spool_weight_used_g: null }), row({ spool_weight_used_g: null })]);
  assert.deepEqual(s.used.map((u) => u.grams), [50]);
});

test('filament that no spool accounts for goes to everything else', () => {
  const s = run([row({ spool_weight_used_g: 30 }), row({ id: 2, brand: null, material: null, color: null })]);
  assert.deepEqual(s.used.map((u) => [u.name, u.grams]), [['Bambu Lab PLA Basic, Black', 30], ['Everything else', 70]]);
});

test('a print fails when the printer or the camera check says so', () => {
  const s = run([
    row({ id: 1 }),
    row({ id: 2, ai_analysis: '{"status":"SUCCESS"}' }),
    row({ id: 3, ai_analysis: '{"status":"LAYER_SHIFT"}' }),
    row({ id: 4, status: 'FAILED', ai_analysis: '{oops' }),
    row({ id: 5, status: 'CANCELLED', ai_analysis: '{"status":"SPAGHETTI"}' }),
  ]);
  assert.deepEqual([s.finished, s.failed, s.cancelled], [2, 2, 1]);
  assert.deepEqual(s.reasons, [{ name: 'Layer shift', count: 1 }, { name: 'No reason recorded', count: 1 }]);
  assert.deepEqual([s.lostGrams, s.lostCost], [150, 3]);
  assert.deepEqual([s.worst.failed, s.worst.prints], [2, 5]);
});

test('each period has its own steps, and every print lands in one', () => {
  const rows = [row({ id: 1 }), row({ id: 2, created_at: '2026-10-10 10:00:00' }), row({ id: 3, created_at: '2026-01-01 00:00:00' }), row({ id: 4, created_at: '2025-12-31 23:00:00' })];
  const shape = (period) => { const s = run(rows, period); return [s.unit, s.steps.length, s.prints, s.steps.reduce((n, x) => n + x.prints, 0)]; };
  assert.deepEqual(shape('30d'), ['day', 30, 1, 1]);
  assert.deepEqual(shape('3m'), ['week', 13, 2, 2]);
  assert.deepEqual(shape('12m'), ['month', 12, 3, 3]);
  assert.deepEqual(shape('all'), ['month', 13, 4, 4]);
  assert.deepEqual([run(rows).steps[0].full, run(rows).steps[11].full], ['Jan 2026', 'Dec 2026']);
});

test('several years of prints are charted by year, a few weeks by month', () => {
  assert.deepEqual(run([row({ created_at: '2022-05-01 10:00:00' })], 'all').steps.map((s) => s.label), ['2022', '2023', '2024', '2025', '2026']);
  assert.equal(run([row({})], 'all').steps.length, 6);
});

test('an earlier period is compared only when the app saw all of it', () => {
  const recent = row({ id: 1 });
  const lastMonth = row({ id: 2, created_at: '2026-11-10 10:00:00' });
  assert.equal(run([recent, lastMonth], '30d').before, null);
  assert.deepEqual(run([recent, lastMonth, row({ id: 3, created_at: '2026-09-01 10:00:00' })], '30d').before, { prints: 1, grams: 50, name: '30 days before' });
});

test('chart scale is round and reaches the tallest bar', () => {
  assert.deepEqual(chartScale(1120).ticks, [0, 400, 800, 1200]);
  assert.deepEqual(chartScale(2, true).ticks, [0, 1, 2]);
  assert.deepEqual(chartScale(0).ticks, [0, 1]);
  for (const max of [0.37, 7, 99, 100, 101, 2345]) assert.ok(chartScale(max).top >= max * 0.999);
});
