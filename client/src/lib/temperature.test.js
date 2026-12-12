import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nozzleReadings, chamberReading, fanReadings } from './temperature.js'

test('dual nozzle decoding is unchanged', () => {
  assert.deepEqual(nozzleReadings({ raw: { device: { extruder: { info: [
    { id: 0, temp: (220 << 16) | 215 }, { id: 1, temp: 35 }] } } } }),
  [{ label: 'Left nozzle', temp: 35, target: 0 }, { label: 'Right nozzle', temp: 215, target: 220 }])
})
test('dual nozzle falls back to nozzle_target_temper for the active nozzle', () => {
  assert.deepEqual(nozzleReadings({ raw: { nozzle_target_temper: 210, device: { extruder: { state: 0, info: [
    { id: 0, temp: 200, htar: 0 }, { id: 1, temp: 30, htar: 250 }] } } } }),
  [{ label: 'Left nozzle', temp: 30, target: 250 }, { label: 'Right nozzle', temp: 200, target: 210 }])
})
test('idle right nozzle does not borrow the left target', () => {
  // X2D printing on the left (id 1, active bit set), right idle at 53 with no target.
  const info = [{ id: 0, temp: 53 }, { id: 1, temp: (250 << 16) | 250 }]
  assert.deepEqual(nozzleReadings({ raw: { nozzle_target_temper: 250, device: { extruder: { state: 1 << 8, info } } } }),
    [{ label: 'Left nozzle', temp: 250, target: 250 }, { label: 'Right nozzle', temp: 53, target: 0 }])
  // Same without the extruder state: the left nozzle's own target means the right has none.
  assert.deepEqual(nozzleReadings({ raw: { nozzle_target_temper: 250, device: { extruder: { info } } } }),
    [{ label: 'Left nozzle', temp: 250, target: 250 }, { label: 'Right nozzle', temp: 53, target: 0 }])
})
test('no explicit targets and no state still falls back', () => {
  assert.deepEqual(nozzleReadings({ raw: { nozzle_target_temper: 220, device: { extruder: { info: [
    { id: 0, temp: 200 }, { id: 1, temp: 30 }] } } } }),
  [{ label: 'Left nozzle', temp: 30, target: 220 }, { label: 'Right nozzle', temp: 200, target: 220 }])
})
test('single nozzle', () => {
  assert.deepEqual(nozzleReadings({}), [{ label: 'Nozzle', temp: 0, target: 0 }])
  assert.deepEqual(nozzleReadings({ nozzleTemp: 215, nozzleTarget: 220 }), [{ label: 'Nozzle', temp: 215, target: 220 }])
})
test('chamber decoding', () => {
  assert.deepEqual(chamberReading({ chamberTemp: (50 << 16) | 35 }), { temp: 35, target: 50 })
  assert.deepEqual(chamberReading({ chamberTemp: 12835 }), { temp: 35, target: 50 })
  assert.deepEqual(chamberReading({ chamberTemp: 35000 }), { temp: 35, target: 0 })
  assert.deepEqual(chamberReading({ chamberTemp: 38 }), { temp: 38, target: 0 })
  assert.deepEqual(chamberReading({}), { temp: 0, target: 0 })
})
test('fans', () => {
  const fans = fanReadings({ cooling_fan_speed: '15', heatbreak_fan_speed: '0', big_fan1_speed: '7' })
  assert.deepEqual(fans.map((f) => f.label), ['Part', 'Hotend', 'Aux', 'Chamber'])
  assert.equal(fans[0].percent, 100)
  assert.equal(fans[1].percent, 0)
  assert.equal(fans[2].percent, 47)
  assert.equal(fans[3].percent, 0)
  assert.deepEqual(fanReadings(undefined).map((f) => f.percent), [null, null, null, null])
})
