const test = require('node:test');
const assert = require('node:assert');
const { settleUsage } = require('../settleUsage');

// 10 layers of filament 0: layer 0 = 5 g, layers 1..9 = 1 g each -> 14 g total
const layers = [{ 0: 5 }, ...Array.from({ length: 9 }, () => ({ 0: 1 }))];
const T = { layers, totals: { 0: 14 }, layerCount: 10 };
const base = { table: T, slotTrays: { 0: '0-2' }, assignMap: { '0-2': 13 } };
const r2 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 100) / 100]));

test('FINISH with table charges full totals to the mapped spool', () => {
  const r = settleUsage({ ...base, outcome: 'FINISH', maxLayer: 3 });
  assert.deepEqual(r2(r.perSpool), { 13: 14 });
  assert.equal(r.source, 'gcode');
  assert.equal(r.total, 14);
});

test('FAILED charges layers 0..maxLayer inclusive', () => {
  const r = settleUsage({ ...base, outcome: 'FAILED', maxLayer: 4 });
  assert.deepEqual(r2(r.perSpool), { 13: 9 });
});

test('CANCELLED before first layer (maxLayer -1) charges layer 0 only', () => {
  const r = settleUsage({ ...base, outcome: 'CANCELLED', maxLayer: -1 });
  assert.deepEqual(r2(r.perSpool), { 13: 5 });
});

test('takeover at layer 5 splits grams: layers 0-4 old spool, 5+ new spool', () => {
  const r = settleUsage({
    ...base, outcome: 'FINISH', maxLayer: 9,
    assignMap: { '0-2': 13, '0-3': 20 },
    takeovers: [{ fromTray: '0-2', toTray: '0-3', layer: 5 }],
  });
  assert.deepEqual(r2(r.perSpool), { 13: 9, 20: 5 });
});

test('no table: slicer weights, FAILED scaled by progress/100, source slicer', () => {
  const r = settleUsage({ ...base, table: null, slicerWeights: [20], outcome: 'FAILED', progress: 25 });
  assert.deepEqual(r2(r.perSpool), { 13: 5 });
  assert.equal(r.source, 'slicer');
  const f = settleUsage({ ...base, table: null, slicerWeights: [20], outcome: 'FINISH', progress: 40 });
  assert.deepEqual(r2(f.perSpool), { 13: 20 });
});

test('no table and no slicer weights: empty perSpool, source none', () => {
  const r = settleUsage({ ...base, table: null, slicerWeights: null, outcome: 'FINISH' });
  assert.deepEqual(r.perSpool, {});
  assert.equal(r.source, 'none');
  assert.equal(r.total, 0);
});

test('filament with no assigned spool is left out of perSpool but counted in total', () => {
  const t2 = { layers: [{ 0: 2, 1: 3 }], totals: { 0: 2, 1: 3 }, layerCount: 1 };
  const r = settleUsage({ ...base, table: t2, slotTrays: { 0: '0-2', 1: '0-1' }, outcome: 'FINISH' });
  assert.deepEqual(r2(r.perSpool), { 13: 2 });
  assert.equal(r.total, 5);
});

test('a layer that nets negative (retraction carried into the next layer) is netted, not dropped', () => {
  const t = { layers: [{ 0: -0.5 }, { 0: 3 }], totals: { 0: 2.5 }, layerCount: 2 };
  const r = settleUsage({ ...base, table: t, outcome: 'FINISH' });
  assert.deepEqual(r2(r.perSpool), { 13: 2.5 });
  assert.equal(r2({ t: r.total }).t, 2.5);
});
