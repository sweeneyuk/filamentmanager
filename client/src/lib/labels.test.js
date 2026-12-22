import test from 'node:test';
import assert from 'node:assert/strict';
import { sheets, qrPath, spoolUrl, scannedSpoolId } from './labels.js';

test('labels fill a sheet before starting the next', () => {
  assert.deepEqual(sheets([1, 2, 3, 4, 5], 4), [[1, 2, 3, 4], [5]]);
  assert.deepEqual(sheets([], 4), []);
});

test('the address on a label leads back to its spool', () => {
  const url = new URL(spoolUrl('https://example.com', 42));
  assert.equal(url.pathname, '/inventory');
  assert.equal(scannedSpoolId(url.searchParams), 42);
  for (const bad of ['', 'spool=abc', 'spool=-1', 'spool=1.5']) assert.equal(scannedSpoolId(new URLSearchParams(bad)), null);
});

test('a QR code is drawn with a blank border', () => {
  const { path, size } = qrPath('https://example.com/inventory?spool=42');
  assert.ok(size >= 27);
  assert.match(path, /^M3 3h1v1h-1z/);
});
