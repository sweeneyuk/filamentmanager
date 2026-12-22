import test from 'node:test';
import assert from 'node:assert/strict';
import { weighResult } from './weigh.js';

const spool = { total_weight: 1000, used_weight: 309 };

test('filament left is the scale reading less the empty spool', () => {
  assert.deepEqual(weighResult(spool, '862', '250'), { left: 612, before: 691, belowEmpty: false, aboveFull: false });
});
test('readings outside the spool are held to empty and full', () => {
  assert.equal(weighResult(spool, '240', '250').left, 0);
  assert.equal(weighResult(spool, '240', '250').belowEmpty, true);
  assert.equal(weighResult(spool, '1280', '250').left, 1000);
  assert.equal(weighResult(spool, '1280', '250').aboveFull, true);
});
test('nothing is worked out from blank or bad numbers', () => {
  for (const [a, b] of [['', '250'], ['0', '250'], ['x', '250'], ['800', ''], ['800', '-1']]) assert.equal(weighResult(spool, a, b), null);
});
