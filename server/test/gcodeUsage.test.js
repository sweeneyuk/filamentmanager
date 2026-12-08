const test = require('node:test');
const assert = require('node:assert');
const { parseGcodeUsage, usageUpTo } = require('../gcodeUsage');

const HEADER = [
  '; HEADER_BLOCK_START',
  '; filament_diameter: 1.75,1.75',
  '; filament_density: 1.26,1.24',
  '; HEADER_BLOCK_END',
  'M83',
];
const gc = (body) => [...HEADER, ...body].join('\n');
// grams per mm of 1.75 mm filament at a given density (g/cm3)
const gpm = (density) => density * Math.PI * (1.75 / 2) ** 2 / 1000;
const near = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('sums net extrusion per layer and filament, converting with header density', () => {
  const t = parseGcodeUsage(gc(['M620 S0A', 'G1 X1 E500', 'M73 L1', 'G1 X2 E-2', 'G1 X3 E502']));
  near(t.totals[0], 1000 * gpm(1.26));
  near(t.totals[0], 3.0306, 0.001);
  assert.equal(t.layerCount, 2);
  near(t.layers[0][0], 500 * gpm(1.26));
  near(t.layers[1][0], 500 * gpm(1.26));
});

test('attributes extrusion to the filament selected by M620 S<n>', () => {
  const t = parseGcodeUsage(gc(['M620 S0A', 'G1 X1 E100', 'M73 L1', 'M620 S1A', 'G1 X1 E200']));
  near(t.totals[0], 100 * gpm(1.26));
  near(t.totals[1], 200 * gpm(1.24));
  assert.equal(t.layers[1][0], undefined);
});

test('T<n> also selects the filament; T255 does not', () => {
  const t = parseGcodeUsage(gc(['T1', 'G1 X1 E100', 'T255', 'G1 X1 E50']));
  near(t.totals[1], 150 * gpm(1.24));
});

test('extrusion before the first M73 L1 counts as layer 0', () => {
  const t = parseGcodeUsage(gc(['G1 X1 E40', 'M73 L1', 'G1 X1 E10', 'M73 L2', 'G1 X1 E10']));
  near(t.layers[0][0], 40 * gpm(1.26));
  assert.equal(t.layerCount, 3);
});

test('ignores E inside comments and on non-move lines', () => {
  const t = parseGcodeUsage(gc(['; G1 E100', 'M106 S255 E5', 'G1 X1 ; E999', 'G1 X1 E10 ; extrude']));
  near(t.totals[0], 10 * gpm(1.26));
});

test('missing header defaults to 1.75 mm and 1.24 g/cm3', () => {
  const t = parseGcodeUsage(['M83', 'G1 X1 E100'].join('\n'));
  near(t.totals[0], 100 * gpm(1.24));
});

test('usageUpTo clamps to the last layer and treats -1 as layer 0', () => {
  const t = parseGcodeUsage(gc(['G1 E10', 'M73 L1', 'G1 E20', 'M73 L2', 'G1 E30']));
  near(usageUpTo(t, 1)[0], 30 * gpm(1.26));
  near(usageUpTo(t, 99)[0], 60 * gpm(1.26));
  near(usageUpTo(t, -1)[0], 10 * gpm(1.26));
});
