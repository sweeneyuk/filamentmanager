const test = require('node:test');
const assert = require('node:assert');
const { redactUrl } = require('../redact');

test('the login token is blanked wherever it sits in the address', () => {
  assert.strictEqual(redactUrl('/media/1_thumbnail.png?token=eyJhbGc.eyJpZCI6.YUh9FZ'), '/media/1_thumbnail.png?token=[hidden]');
  assert.strictEqual(redactUrl('/?a=1&token=eyJ.x.y&b=2'), '/?a=1&token=[hidden]&b=2');
  assert.strictEqual(redactUrl('/media/1.png?TOKEN=eyJ.x.y'), '/media/1.png?TOKEN=[hidden]');
  assert.strictEqual(redactUrl('/media/1.png?%74oken=eyJ.x.y'), '/media/1.png?%74oken=[hidden]');
});

test('one-time sign-in codes are blanked too', () => {
  assert.strictEqual(redactUrl('/api/auth/oidc/callback?code=abc123&state=xyz'), '/api/auth/oidc/callback?code=[hidden]&state=xyz');
});

test('ordinary addresses are left as they are', () => {
  assert.strictEqual(redactUrl('/api/spools'), '/api/spools');
  assert.strictEqual(redactUrl('/api/archives?page=2'), '/api/archives?page=2');
});
