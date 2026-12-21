const test = require('node:test');
const assert = require('node:assert');
const { checkSpools } = require('../spoolCheck');

// 10 layers: filament 0 uses 10 g a layer (100 g), filament 1 uses 5 g a layer (50 g).
const table = { layerCount: 10, layers: Array.from({ length: 10 }, () => ({ 0: 10, 1: 5 })), totals: { 0: 100, 1: 50 } };
const spool = (left) => ({ total_weight: 1000, used_weight: 1000 - left });
const RED = 'FF0000FF';
const unit = (id, colors, extra = {}) => ({ id, ...extra, tray: colors.map((c, i) => ({ id: String(i), tray_type: c && 'PLA', tray_color: c })) });
const base = {
  table, slotTrays: { 0: '0-0', 1: '0-1' }, assignments: { '0-0': 1, '0-1': 2, '0-2': 3 },
  units: [unit('0', [RED, '0000FFFF', RED, ''])],
};

test('says nothing when every spool has enough', () => {
  assert.deepEqual(checkSpools({ ...base, spools: { 1: spool(100), 2: spool(50) } }), []);
});

test('reports how short a spool is', () => {
  assert.deepEqual(checkSpools({ ...base, spools: { 1: spool(500), 2: spool(20) } }),
    [{ spoolId: 2, trayId: '0-1', needed: 50, left: 20, short: 30, refillTray: null }]);
});

test('adds up filaments that share a spool', () => {
  const [w] = checkSpools({ ...base, slotTrays: { 0: '0-0', 1: '0-0' }, spools: { 1: spool(120) } });
  assert.equal(w.needed, 150);
});

test('names a matching tray that can take over, but only with enough on it', () => {
  const spools = { 1: spool(60), 2: spool(500) };
  assert.equal(checkSpools({ ...base, spools: { ...spools, 3: spool(40) } })[0].refillTray, '0-2');
  assert.equal(checkSpools({ ...base, spools: { ...spools, 3: spool(39) } })[0].refillTray, null);
});

test('a tray feeding the other nozzle, or an external spool, cannot take over', () => {
  const spools = { 1: spool(60), 2: spool(500), 3: spool(500) };
  const assignments = { '0-0': 1, '0-1': 2, '1-0': 3, '254-0': 3 };
  const left = unit('0', [RED, '0000FFFF'], { info: '1101' });
  assert.equal(checkSpools({ ...base, assignments, spools, units: [left, unit('1', [RED], { info: '1001' })] })[0].refillTray, null);
  assert.equal(checkSpools({ ...base, assignments, spools, units: [left, unit('254', [RED])] })[0].refillTray, null);
  assert.equal(checkSpools({ ...base, assignments, spools, units: [left, unit('1', [RED], { info: '1101' })] })[0].refillTray, '1-0');
});

test('after an auto-refill only the new spool matters, and only for the layers left', () => {
  const takeovers = [{ fromTray: '0-0', toTray: '0-2', layer: 6 }];
  const spools = { 1: spool(0), 2: spool(500), 3: spool(30) };
  assert.deepEqual(checkSpools({ ...base, takeovers, spools }),
    [{ spoolId: 3, trayId: '0-2', needed: 40, left: 30, short: 10, refillTray: null }]);
});

test('a spool swapped by hand only has to cover the layers left', () => {
  const spools = { 1: spool(35), 2: spool(500) };
  assert.deepEqual(checkSpools({ ...base, spools, changedAt: { '0-0': 7 } }), []);
});

test('a spool that has already run out is not reported again', () => {
  assert.deepEqual(checkSpools({ ...base, spools: { 1: spool(10), 2: spool(500) }, runoutSpools: { '0-0': 1 } }), []);
});

test('uses slicer weights without a table, and skips spools it knows nothing about', () => {
  const only = { ...base, table: null, slicerWeights: [100, 50] };
  assert.equal(checkSpools({ ...only, spools: { 1: spool(70), 2: spool(50) } })[0].short, 30);
  assert.deepEqual(checkSpools({ ...only, spools: { 1: { total_weight: null, used_weight: 0 } } }), []);
  assert.deepEqual(checkSpools({ ...only, slicerWeights: null, spools: {} }), []);
});
