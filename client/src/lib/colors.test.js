import { test } from 'node:test'
import assert from 'node:assert/strict'
import { colorName, trayHex } from './colors.js'

test('colorName prefers a custom color_name', () => {
  assert.equal(colorName({ color_name: 'Dark Red', color: '#9d2235' }), 'Dark Red')
  assert.equal(colorName({ color_name: 'Nature' }), 'Nature')
})
test('colorName ignores a blank color_name', () => {
  assert.equal(colorName({ color_name: '  ', color: '#1e88e5' }), 'Blue')
})
test('colorName derives a name from hex', () => {
  assert.equal(colorName({ color: '#008080' }), 'Teal')
  assert.equal(colorName({ color: '#000000' }), 'Black')
  assert.equal(colorName({ color: '#ffffff' }), 'White')
  assert.equal(colorName({ color: '#ffeb3b' }), 'Yellow')
  assert.equal(colorName({ color: '#fdd835' }), 'Gold')
})
test('colorName unknown', () => {
  assert.equal(colorName({}), 'Unknown')
  assert.equal(colorName({ color: 'nonsense' }), 'Unknown')
})
test('trayHex', () => {
  assert.equal(trayHex('9D2235FF'), '#9d2235')
  assert.equal(trayHex(''), null)
  assert.equal(trayHex(undefined), null)
  assert.equal(trayHex('zz'), null)
})
