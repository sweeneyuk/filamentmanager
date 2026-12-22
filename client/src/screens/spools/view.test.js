import test from 'node:test';
import assert from 'node:assert/strict';
import { spoolView, filterViews, NO_FILTERS } from './view.js';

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

test('filterViews searches and filters together', () => {
  const ctx = { threshold: 200, settings: {}, assignments: {}, printers: [] };
  const views = [
    { id: 1, brand_name: 'Bambu Lab', material_name: 'PLA', color: '#00aa00', color_name: 'Mistletoe', location: 'Shelf A' },
    { id: 2, brand_name: 'Polymaker', material_name: 'PETG', color: '#000000', location: 'Shelf B' },
  ].map((s) => spoolView(s, ctx));
  const ids = (f) => filterViews(views, { ...NO_FILTERS, ...f }).map((v) => v.id);
  assert.deepEqual(ids({}), [1, 2]);
  assert.deepEqual(ids({ search: 'green pla' }), [1]);
  assert.deepEqual(ids({ search: 'shelf', brand: 'Polymaker' }), [2]);
  assert.deepEqual(ids({ location: 'Shelf A', material: 'PETG' }), []);
});
