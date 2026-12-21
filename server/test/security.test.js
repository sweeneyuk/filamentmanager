const test = require('node:test');
const assert = require('node:assert');
const AdmZip = require('adm-zip');
const { trustProxySetting, readEntry, sendsSavedTokenElsewhere } = require('../security');

test('proxy trust defaults to private networks and can be overridden', () => {
  assert.strictEqual(trustProxySetting(''), 'loopback, linklocal, uniquelocal');
  assert.strictEqual(trustProxySetting('false'), false);
  assert.strictEqual(trustProxySetting('2'), 2);
  assert.strictEqual(trustProxySetting('203.0.113.7'), '203.0.113.7');
});

test('a zip entry over the limit is refused before it is unpacked', () => {
  const zip = new AdmZip();
  zip.addFile('a.txt', Buffer.alloc(1000));
  const entry = new AdmZip(zip.toBuffer()).getEntries()[0];
  assert.throws(() => readEntry(entry, 999), /too large/);
  assert.strictEqual(readEntry(entry, 1000).length, 1000);
});

test('the saved Home Assistant token only goes to the saved address', () => {
  const saved = { savedUrl: 'http://ha.local:8123', savedToken: 'secret' };
  const moved = (newUrl, newToken) => sendsSavedTokenElsewhere({ ...saved, newUrl, newToken });
  assert.strictEqual(moved('http://evil.example', '********'), true);
  assert.strictEqual(moved('http://evil.example', undefined), true);
  assert.strictEqual(moved('http://ha.local:8123/', '********'), false);
  assert.strictEqual(moved('http://new.local', 'typed again'), false);
  assert.strictEqual(moved(undefined, undefined), false);
  assert.strictEqual(moved('', '********'), false);
  assert.strictEqual(sendsSavedTokenElsewhere({ newUrl: 'http://first.local', newToken: '********' }), false);
});
