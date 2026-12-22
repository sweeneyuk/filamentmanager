import test from 'node:test';
import assert from 'node:assert';
import { canReturnTo, describeCopy, fileSize } from './secondCopy.js';

const now = Date.parse('2026-12-22T12:00:00Z');
const base = { connected: true, wasConnected: true, last: '2026-12-22T03:00:00Z', files: 3, bytes: 5 * 1024 ** 2, error: null, job: null };
const label = (over) => describeCopy({ ...base, ...over }, { now }).label;

test('each state of the copy has its own label', () => {
  assert.strictEqual(label({}), 'Up to date');
  assert.strictEqual(label({ last: '2026-12-19T03:00:00Z' }), 'Out of date');
  assert.strictEqual(label({ connected: false, wasConnected: false, last: null }), 'Not set up');
  assert.strictEqual(label({ connected: false }), 'Not connected');
  assert.strictEqual(label({ foreign: true }), 'Copy found');
  assert.strictEqual(label({ last: null }), 'Ready');
  assert.strictEqual(label({ error: 'The backup folder is full.' }), 'Not working');
  assert.strictEqual(label({ error: 'x', job: { type: 'copy', done: 1, total: 4 } }), 'Copying');
  assert.match(describeCopy(base, { now }).text, /3 photos, videos and print files, 5 MB/);
});

test('sizes are readable', () => {
  assert.deepStrictEqual([fileSize(0), fileSize(2048), fileSize(3.5 * 1024 ** 2), fileSize(4.2 * 1024 ** 3)], ['0 KB', '2 KB', '4 MB', '4.2 GB']);
});

test('each place has its own words', () => {
  const off = { ...base, connected: false, wasConnected: false, last: null };
  assert.notStrictEqual(describeCopy(off, { place: 'drive', now }).text, describeCopy(off, { now }).text);
});

test('knows which addresses Google accepts', () => {
  assert.deepStrictEqual(['https://fm.example.me/x', 'http://localhost:3000/x'].map(canReturnTo), [true, true]);
  assert.deepStrictEqual(['http://fm.example.me/x', 'https://192.168.1.5/x', 'http://192.168.1.5:3000/x', 'https://nas/x', 'https://nas.local/x', ''].map(canReturnTo), Array(6).fill(false));
});
