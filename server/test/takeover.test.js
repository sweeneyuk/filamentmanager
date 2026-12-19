const test = require('node:test');
const assert = require('node:assert');
const { findTakeoverSource } = require('../takeover');

const ams = [{ id: '0', tray: [
  { id: '0', tray_type: 'PLA', tray_color: 'FF0000FF' },
  { id: '1', tray_type: 'PLA', tray_color: '0000FFFF' },
  { id: '2', tray_type: 'PLA', tray_color: 'FF0000FF' },
  { id: '3' },
] }];

test('picks the print tray with the same filament, not the one feeding before', () => {
  assert.equal(findTakeoverSource('0-2', ['0-0', '0-1'], ams), '0-0');
});

test('a different colour is not a refill', () => {
  assert.equal(findTakeoverSource('0-1', ['0-0'], ams), null);
  assert.equal(findTakeoverSource('0-1', ['0-0', '0-2'], ams), null);
});

test('two print trays with the same filament are ambiguous', () => {
  const more = [{ id: '0', tray: [...ams[0].tray.slice(0, 3), { id: '3', tray_type: 'PLA', tray_color: 'FF0000FF' }] }];
  assert.equal(findTakeoverSource('0-3', ['0-0', '0-2'], more), null);
});

test('unknown filament: only a single-tray print can be told', () => {
  assert.equal(findTakeoverSource('0-3', ['0-0'], ams), '0-0');
  assert.equal(findTakeoverSource('0-3', ['0-0', '0-1'], ams), null);
  assert.equal(findTakeoverSource('0-3', [], ams), null);
});
