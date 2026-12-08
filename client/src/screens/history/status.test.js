import test from 'node:test';
import assert from 'node:assert/strict';
import { statusPill } from './status.js';

test('statusPill shows cancelled prints as Cancelled', () => {
  assert.deepEqual(statusPill('CANCELLED'), { tone: 'warning', label: 'Cancelled' });
});

test('statusPill keeps Failed and Finished', () => {
  assert.deepEqual(statusPill('FAILED'), { tone: 'danger', label: 'Failed' });
  assert.deepEqual(statusPill('FINISH'), { tone: 'accent', label: 'Finished' });
});
