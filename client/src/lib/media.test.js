import test from 'node:test';
import assert from 'node:assert/strict';
import { printFileUrl } from './media.js';

test('printFileUrl links to the saved file without a token', () => {
  assert.equal(printFileUrl({ id: 7, print_file_path: '/prints/7.gcode.3mf' }), '/api/archives/7/file');
});

test('printFileUrl is null when the print has no saved file', () => {
  assert.equal(printFileUrl({ id: 7 }), null);
  assert.equal(printFileUrl(null), null);
});
