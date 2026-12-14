import { test } from 'node:test'
import assert from 'node:assert/strict'
import { airQuality, filterLeft, filterTone, purifierView } from './purifier.js'

test('air quality bands', () => {
  assert.equal(airQuality(4).label, 'Good')
  assert.equal(airQuality(12).tone, 'accent')
  assert.equal(airQuality(13).label, 'Moderate')
  assert.equal(airQuality(36).label, 'Poor')
  assert.equal(airQuality(null), null)
})

test('filter life left', () => {
  assert.equal(filterLeft(120, 720), 83)
  assert.equal(filterLeft(800, 720), 0)
  assert.equal(filterLeft(null, 720), null)
  assert.equal(filterLeft(10, 0), null)
  assert.equal(filterTone(8), 'danger')
  assert.equal(filterTone(20), 'warning')
  assert.equal(filterTone(80), 'accent')
  assert.equal(filterTone(null), 'neutral')
})

test('no view without a connected purifier', () => {
  assert.equal(purifierView(null), null)
  assert.equal(purifierView({ connected: false }), null)
  assert.equal(purifierView({ connected: null, gear: 'auto' }), null)
})

test('view of a running purifier', () => {
  assert.deepEqual(purifierView({ connected: true, gear: 'auto', pm: 7, rpm: 1830, filterUsed: 120, filterTotal: 720 }), {
    mode: 'Auto', running: true, pm: 7, air: { label: 'Good', tone: 'accent' },
    rpm: 1830, filterLeft: 83, filterTone: 'accent',
  })
})

test('view with only some readings', () => {
  const v = purifierView({ connected: true, gear: 'off', pm: null, rpm: null, filterUsed: null, filterTotal: null })
  assert.equal(v.mode, 'Off')
  assert.equal(v.running, false)
  assert.equal(v.air, null)
  assert.equal(v.filterLeft, null)
})
