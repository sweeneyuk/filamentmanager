import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SCRAP_IDEAS, SCRAP_LIMIT_G, neededGrams, copiesThatFit, ideasThatFit, searchLinks } from './scrapIdeas.js'

test('every idea is small enough for a scrap spool and has a unique id', () => {
  const ids = new Set(SCRAP_IDEAS.map((i) => i.id))
  assert.equal(ids.size, SCRAP_IDEAS.length)
  for (const i of SCRAP_IDEAS) {
    assert.ok(i.grams > 0 && neededGrams(i.grams) < SCRAP_LIMIT_G, i.id)
    assert.ok(['Fidget', 'Toy'].includes(i.kind), i.id)
    assert.ok(i.name && i.search, i.id)
  }
})
test('neededGrams adds a 15% margin', () => {
  assert.equal(neededGrams(10), 11.5)
  assert.equal(neededGrams(0), 0)
  assert.equal(neededGrams('x'), 0)
})
test('copiesThatFit', () => {
  assert.equal(copiesThatFit(11.5, 10), 1)
  assert.equal(copiesThatFit(11.4, 10), 0)
  assert.equal(copiesThatFit(50, 10), 4)
  assert.equal(copiesThatFit(50, 0), 0)
  assert.equal(copiesThatFit(undefined, 10), 0)
})
const ideas = [
  { id: 'a', name: 'Alpha', kind: 'Toy', grams: 5 },
  { id: 'b', name: 'Bravo', kind: 'Fidget', grams: 20 },
  { id: 'c', name: 'Charlie', kind: 'Fidget', grams: 40 },
]
test('ideasThatFit filters by weight and kind, biggest first', () => {
  assert.deepEqual(ideasThatFit(30, { ideas }).map((i) => i.id), ['b', 'a'])
  assert.deepEqual(ideasThatFit(60, { ideas, kind: 'Fidget' }).map((i) => i.id), ['c', 'b'])
  assert.deepEqual(ideasThatFit(3, { ideas }), [])
})
test('searchLinks encodes the query for each site', () => {
  const links = searchLinks('flexi fish & co')
  assert.deepEqual(links.map((l) => l.site), ['MakerWorld', 'Printables', 'Thingiverse'])
  assert.equal(links[0].url, 'https://makerworld.com/en/search/models?keyword=flexi%20fish%20%26%20co')
  assert.equal(links[1].url, 'https://www.printables.com/search/models?q=flexi%20fish%20%26%20co')
  assert.equal(links[2].url, 'https://www.thingiverse.com/search?q=flexi%20fish%20%26%20co&type=things')
})
