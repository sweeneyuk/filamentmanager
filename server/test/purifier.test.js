const test = require('node:test');
const assert = require('node:assert');
const { mergePurifier, auxConnected, unknownApsKeys } = require('../purifier');

const CONNECTED_AUX = (1n << 37n).toString(16); // "2000000000"

test('reads bit 37 of aux as connected', () => {
  assert.strictEqual(auxConnected(CONNECTED_AUX), true);
  assert.strictEqual(auxConnected('0'), false);
  assert.strictEqual(auxConnected('6100'), false);
  assert.strictEqual(auxConnected(undefined), null);
  assert.strictEqual(auxConnected('zz'), null);
});

test('merges aps readings and names the fan mode', () => {
  const p = mergePurifier(null, {
    aux: CONNECTED_AUX,
    device: { aps: { gear: 15, pm: 7, rpm: 1830, f_type: 1, f_use: 120, f_to: 720 } },
  });
  assert.deepStrictEqual(p, {
    connected: true, gearId: 15, gear: 'auto', pm: 7, rpm: 1830,
    filterType: 1, filterUsed: 120, filterTotal: 720,
  });
});

test('keeps earlier values when a partial report leaves them out', () => {
  let p = mergePurifier(null, { aux: CONNECTED_AUX, device: { aps: { gear: 2, pm: 9, rpm: 1500 } } });
  p = mergePurifier(p, { mc_percent: 40 });
  p = mergePurifier(p, { device: { aps: { pm: 4 } } });
  assert.strictEqual(p.gear, 'standard');
  assert.strictEqual(p.rpm, 1500);
  assert.strictEqual(p.pm, 4);
});

test('treats aps data without aux as connected', () => {
  const p = mergePurifier(null, { device: { aps: { gear: 1 } } });
  assert.strictEqual(p.connected, true);
  assert.strictEqual(p.gear, 'silent');
});

test('clears readings when the purifier is unplugged', () => {
  let p = mergePurifier(null, { aux: CONNECTED_AUX, device: { aps: { gear: 3, pm: 20 } } });
  p = mergePurifier(p, { aux: '0' });
  assert.strictEqual(p.connected, false);
  assert.strictEqual(p.pm, null);
  assert.strictEqual(p.gear, null);
});

test('ignores negative or non-integer values', () => {
  const p = mergePurifier(null, { device: { aps: { pm: -1, rpm: 'fast', gear: 0 } } });
  assert.strictEqual(p.pm, null);
  assert.strictEqual(p.rpm, null);
  assert.strictEqual(p.gear, 'off');
});

test('no purifier data leaves it unknown', () => {
  const p = mergePurifier(null, { mc_percent: 10 });
  assert.strictEqual(p.connected, null);
});

test('reads the X2D report: type as filter type, no filter usage', () => {
  // Captured from a live X2D with an E1 attached (2026-12-14).
  const p = mergePurifier(null, {
    aux: '2022801004',
    device: { aps: { cust: { l1: 517, l2: 517, l3: 517, l4: 261, l5: 517, on: 0 }, gear: 15, pm: 3, rpm: 3623, type: 1 } },
  });
  assert.strictEqual(p.connected, true);
  assert.strictEqual(p.gear, 'auto');
  assert.strictEqual(p.filterType, 1);
  assert.strictEqual(p.filterUsed, null);
});

test('lists aps fields it does not read', () => {
  assert.deepStrictEqual(unknownApsKeys({ device: { aps: { gear: 1, cust: {}, type: 1, life: 80 } } }), ['life']);
  assert.deepStrictEqual(unknownApsKeys({ mc_percent: 1 }), []);
});
