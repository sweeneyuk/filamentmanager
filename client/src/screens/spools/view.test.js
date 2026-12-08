import test from 'node:test';
import assert from 'node:assert/strict';
import { spoolView } from './view.js';

test('spoolView flags a loaded spool whose weight disagrees with the AMS', () => {
  const spool = { id: 13, total_weight: 1000, used_weight: 450 };
  const ams = { 1: [{ id: '1', tray: [{}, {}, { tray_uuid: 'ABC123', remain: 40, tray_weight: '1000' }] }] };
  const v = spoolView(spool, { threshold: 200, settings: {}, assignments: { 1: { '1-2': 13 } }, printers: [], ams, driftPct: 10 });
  assert.deepEqual(v.drift, { appGrams: 550, amsGrams: 400 });
});

test('spoolView has no drift when the spool is not in the AMS', () => {
  const v = spoolView({ id: 5, total_weight: 1000, used_weight: 0 }, { threshold: 200, settings: {}, assignments: {}, printers: [] });
  assert.equal(v.drift, null);
});
