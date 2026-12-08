import test from 'node:test';
import assert from 'node:assert/strict';
import { printFileUrl } from './media.js';

test('printFileUrl links to the saved file with the token', () => {
  assert.equal(printFileUrl({ id: 7, print_file_path: '/prints/7.gcode.3mf' }, 't'), '/api/archives/7/file?token=t');
});

test('printFileUrl is null when the print has no saved file', () => {
  assert.equal(printFileUrl({ id: 7 }, 't'), null);
  assert.equal(printFileUrl(null, 't'), null);
});
