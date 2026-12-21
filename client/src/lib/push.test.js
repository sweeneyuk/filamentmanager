import test from 'node:test';
import assert from 'node:assert';
import { alertOn, deviceName, keyBytes, pushProblem } from './push.js';

test('alerts are on until switched off', () => {
  assert.equal(alertOn({}, 'alert_paused'), true);
  assert.equal(alertOn({ alert_paused: 'true' }, 'alert_paused'), true);
  assert.equal(alertOn({ alert_paused: 'false' }, 'alert_paused'), false);
});

test('devices get names people recognise', () => {
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 16; SM-S948B) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36'), 'Chrome on Android');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0 Safari/537.36 Edg/142.0'), 'Edge on Windows');
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1'), 'Safari on iPhone');
  assert.equal(deviceName(''), 'Browser');
});

test('the server key is decoded from url-safe base64', () => {
  assert.deepEqual([...keyBytes('-_8B')], [251, 255, 1]);
});

test('says why alerts are not available', () => {
  const win = (over = {}) => ({ isSecureContext: true, PushManager: {}, Notification: { permission: 'default' }, navigator: { serviceWorker: {}, userAgent: '' }, ...over });
  assert.equal(pushProblem(win()), null);
  assert.match(pushProblem(win({ isSecureContext: false })), /https/);
  assert.match(pushProblem(win({ Notification: { permission: 'denied' } })), /blocked/);
  assert.match(pushProblem({ isSecureContext: true, navigator: { userAgent: 'iPhone' } }), /home screen/);
  assert.match(pushProblem({ isSecureContext: true, navigator: { userAgent: '' } }), /support/);
});
