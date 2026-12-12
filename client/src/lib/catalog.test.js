import test from 'node:test';
import assert from 'node:assert';
import { catalogFill, findByName, lineSummary } from './catalog.js';

const line = { brand: 'Bambu Lab', line: 'PLA Matte', material: 'PLA', subtype: 'Matte', nozzle: [190, 230], bed: [35, 45], net_weight: 1000, spool_weight: 250, price_gbp: 17.99 };

test('findByName ignores case and punctuation', () => {
  const list = [{ id: 1, name: 'Bambu Lab' }, { id: 2, name: 'PLA+' }];
  assert.strictEqual(findByName(list, 'bambu-lab').id, 1);
  assert.strictEqual(findByName(list, 'pla+').id, 2);
  assert.strictEqual(findByName(list, 'PLA'), null);
  assert.strictEqual(findByName(list, ''), null);
});

test('catalogFill fills weights, subtype, colour and a GBP price', () => {
  assert.deepStrictEqual(catalogFill(line, { name: 'Charcoal', hex: '#000000' }, 'GBP'), {
    subtype: 'Matte', total_weight: 1000, empty_weight: 250, cost: 17.99, color_name: 'Charcoal', color: '#000000',
  });
});

test('catalogFill skips the price for other currencies and blanks a Basic subtype', () => {
  const out = catalogFill({ ...line, subtype: 'Basic' }, { name: 'Jade White' }, 'EUR');
  assert.strictEqual(out.cost, undefined);
  assert.strictEqual(out.subtype, '');
  assert.strictEqual(out.color, undefined);
  assert.strictEqual(out.color_name, 'Jade White');
});

test('lineSummary describes temps and spool weight', () => {
  assert.strictEqual(lineSummary(line), 'Nozzle 190–230 °C, bed 35–45 °C, empty spool 250 g');
  assert.strictEqual(lineSummary(null), '');
});
