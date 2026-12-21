const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { startServer } = require('./helpers/liveServer');

let app;
let issuer;
let token;

test.before(async () => {
  issuer = http.createServer((req, res) => {
    const url = `http://127.0.0.1:${issuer.address().port}`;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ issuer: url, authorization_endpoint: `${url}/auth`, token_endpoint: `${url}/token`, jwks_uri: `${url}/jwks` }));
  });
  await new Promise((r) => issuer.listen(0, '127.0.0.1', r));
  app = await startServer();
  token = (await app.call('POST', '/api/auth/setup', { body: { username: 'owner', password: 'pw' } })).json.token;
  await app.call('POST', '/api/settings', { token, body: {
    oidc_issuer: `http://127.0.0.1:${issuer.address().port}`, oidc_client_id: 'x', oidc_client_secret: 'y',
    ha_url: 'http://127.0.0.1:9', ha_token: 'REAL', ha_rate_entity: 'sensor.rate',
  } });
});
test.after(async () => { await app.stop(); issuer.close(); });

test('text from the address never reaches the sign-in error page', async () => {
  const res = await app.call('GET', `/api/auth/oidc/callback?error=x&error_description=${encodeURIComponent('<img src=x onerror=alert(1)>')}`);
  assert.strictEqual(res.status, 302);
  assert.doesNotMatch(res.headers.get('location') + res.text, /onerror|\.js:/);
});

test('security headers are sent, without forcing https on the LAN', async () => {
  const { headers } = await app.call('GET', '/api/auth/setup-check');
  const csp = headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /upgrade-insecure-requests/);
  assert.strictEqual(headers.get('x-content-type-options'), 'nosniff');
});

test('the saved Home Assistant token is not sent to, or saved with, a new address', async () => {
  const body = { ha_url: 'http://127.0.0.1:1', ha_token: '********' };
  assert.strictEqual((await app.call('POST', '/api/test/ha', { token, body })).status, 400);
  assert.strictEqual((await app.call('POST', '/api/settings', { token, body })).status, 400);
  assert.strictEqual((await app.call('GET', '/api/settings', { token })).json.ha_url, 'http://127.0.0.1:9');
});

test('a failed live snapshot answers with an error and the server stays up', async () => {
  await app.call('POST', '/api/printers', { token, body: { name: 'p', ip: '127.0.0.1', serial: 'S' } });
  const { id } = (await app.call('POST', '/api/archives', { token, body: { print_name: 't' } })).json;
  assert.strictEqual((await app.call('POST', `/api/archives/${id}/regenerate-image`, { token, body: {} })).status, 500);
  assert.strictEqual((await app.call('GET', '/api/auth/setup-check')).status, 200);
});

test('one visitor failing to log in does not lock out another', async () => {
  const login = (ip, password) => app.call('POST', '/api/auth/login', { headers: { 'X-Forwarded-For': ip }, body: { username: 'owner', password } });
  for (let i = 0; i < 5; i++) assert.strictEqual((await login('203.0.113.1', 'bad')).status, 401);
  assert.strictEqual((await login('203.0.113.1', 'pw')).status, 429);
  // An address the visitor made up sits to the left of the real one and is ignored.
  assert.strictEqual((await login('198.51.100.1, 203.0.113.1', 'pw')).status, 429);
  for (let i = 0; i < 7; i++) assert.strictEqual((await login('198.51.100.9', 'pw')).status, 200);
});

test('a backup without a SQLite database is refused and the live one kept', async () => {
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  zip.addFile('filamentmanager.db', Buffer.from('not a database'));
  const form = new FormData();
  form.append('backup', new Blob([zip.toBuffer()]), 'b.zip');
  const res = await fetch(`${app.base}/api/backups/restore`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  assert.strictEqual(res.status, 500);
  assert.match((await res.json()).error, /SQLite/);
  assert.strictEqual((await app.call('GET', '/api/spools', { token })).status, 200);
});
