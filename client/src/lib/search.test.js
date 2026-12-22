import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesSearch, choices } from './search.js';

test('every word has to match, in any order and any case', () => {
  const texts = ['Bambu Lab PLA', 'Matte', 'Dark Gray', null];
  assert.ok(matchesSearch('', texts, 12));
  assert.ok(matchesSearch('matte bambu', texts, 12));
  assert.ok(matchesSearch('dark grey', texts, 12));
  assert.ok(!matchesSearch('matte petg', texts, 12));
});

test('a number finds the id, and # finds only the id', () => {
  assert.ok(matchesSearch('12', ['PLA'], 12));
  assert.ok(matchesSearch('#12', ['PLA'], 12));
  assert.ok(!matchesSearch('#1', ['PLA #1'], 12));
});

test('choices are unique, sorted and skip blanks', () => {
  assert.deepEqual(choices(['Shelf 10', 'Shelf 2', null, 'Shelf 2', '']), ['Shelf 2', 'Shelf 10']);
});
