const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const sqlite3 = require('sqlite3');
const path = require('path');
const { startServer } = require('./helpers/liveServer');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
let app;
let provider;
let providerUrl;
let token;
let identity = { sub: 'id-1', preferred_username: 'owner' };
let nonceSent;
let challengeSent;
let challengeOk;

const cookiesFrom = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const sql = (query, params = []) => new Promise((resolve, reject) => {
  const db = new sqlite3.Database(path.join(app.dataDir, 'filamentmanager.db'));
  db.all(query, params, (err, rows) => db.close(() => (err ? reject(err) : resolve(rows))));
});
const startSso = async () => {
  const res = await app.call('GET', '/api/auth/oidc/login');
  const url = new URL(res.json.url);
  nonceSent = url.searchParams.get('nonce');
  challengeSent = url.searchParams.get('code_challenge');
  return { cookie: cookiesFrom(res), state: url.searchParams.get('state') };
};
const finishSso = (state, cookie) => app.call('GET', `/api/auth/oidc/callback?code=c&state=${state}`, { headers: cookie ? { Cookie: cookie } : {} });

test.before(async () => {
  provider = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/jwks') return res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', use: 'sig', alg: 'RS256' }] }));
      if (req.url === '/token') {
        const verifier = new URLSearchParams(body).get('code_verifier') || '';
        challengeOk = crypto.createHash('sha256').update(verifier).digest('base64url') === challengeSent;
        const id_token = jwt.sign({ ...identity, nonce: nonceSent }, privateKey, { algorithm: 'RS256', keyid: 'k', issuer: providerUrl, audience: 'x', expiresIn: 60 });
        return res.end(JSON.stringify({ access_token: 'a', token_type: 'Bearer', id_token }));
      }
      return res.end(JSON.stringify({ issuer: providerUrl, authorization_endpoint: `${providerUrl}/auth`, token_endpoint: `${providerUrl}/token`, jwks_uri: `${providerUrl}/jwks` }));
    });
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  providerUrl = `http://127.0.0.1:${provider.address().port}`;
  app = await startServer();
});
test.after(async () => { await app.stop(); provider.close(); });

test('the first account needs the setup code from the log', async () => {
  const body = { username: 'owner', password: 'pw' };
  assert.strictEqual((await app.call('POST', '/api/auth/setup', { body })).status, 401);
  assert.strictEqual((await app.call('POST', '/api/auth/setup', { body: { ...body, setup_code: 'AAAA-AAAA' } })).status, 401);
  assert.strictEqual((await app.call('GET', '/media/x.png')).status, 403);
  assert.strictEqual((await app.call('GET', '/api/spools')).json.setupRequired, true);
  token = await app.setup();
  assert.ok(token);
  assert.strictEqual((await app.call('GET', '/api/spools', { token })).status, 200);
  assert.strictEqual((await app.call('POST', '/api/auth/setup', { body: { ...body, setup_code: await app.setupCode() } })).status, 403);
});

test('the file cookie loads files only, and a login in the address is ignored', async () => {
  const login = await app.call('POST', '/api/auth/login', { body: { username: 'owner', password: 'pw' } });
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const headers = { Cookie: cookiesFrom(login) };
  assert.strictEqual((await app.call('GET', '/api/export/csv', { headers })).status, 200);
  assert.strictEqual((await app.call('GET', '/api/archives/1/file', { headers })).status, 404);
  for (const url of ['/api/spools', '/api/settings', '/api/archives']) assert.strictEqual((await app.call('GET', url, { headers })).status, 401);
  assert.strictEqual((await app.call('DELETE', '/api/archives/1', { headers })).status, 401);
  const fileToken = headers.Cookie.split('=')[1];
  assert.strictEqual((await app.call('GET', '/api/spools', { token: fileToken })).status, 401);
  assert.strictEqual((await app.call('GET', `/api/spools?token=${token}`)).status, 401);
});

test('logins last 30 days, and a login made by an older version stops working', async () => {
  const { iat, exp } = jwt.decode(token);
  assert.strictEqual(exp - iat, 30 * 24 * 60 * 60);
  const secret = (await sql("SELECT value FROM settings WHERE key = 'jwt_secret'"))[0].value;
  const old = jwt.sign({ id: 1, username: 'owner', is_admin: 1 }, secret, { expiresIn: '365d' });
  assert.strictEqual((await app.call('GET', '/api/spools', { token: old })).status, 401);
  const dayOld = jwt.sign({ ...jwt.decode(token), iat: iat - 2 * 86400 }, secret);
  const fresh = (await app.call('GET', '/api/auth/verify', { token: dayOld })).json.token;
  assert.strictEqual((await app.call('GET', '/api/spools', { token: fresh })).status, 200);
  assert.strictEqual((await app.call('GET', '/api/auth/verify', { token })).json.token, undefined);
});

test('single sign-on only finishes in the browser that started it', async () => {
  await app.call('POST', '/api/settings', { token, body: { oidc_issuer: providerUrl, oidc_client_id: 'x', oidc_client_secret: 'y' } });
  const { state, cookie } = await startSso();
  assert.match((await finishSso(state)).headers.get('location'), /^\/login\?error=/);
  assert.match((await finishSso('other', cookie)).headers.get('location'), /^\/login\?error=/);
  const done = await finishSso(state, cookie);
  assert.match(done.headers.get('location'), /^\/#token=/, app.log());
  assert.strictEqual(challengeOk, true);
  const sso = done.headers.get('location').split('=')[1];
  assert.strictEqual((await app.call('GET', '/api/spools', { token: sso })).status, 200);
});

test('after the first sign-in only the same identity gets in, whatever its username', async () => {
  const signIn = async (who) => { identity = who; const s = await startSso(); return (await finishSso(s.state, s.cookie)).headers.get('location'); };
  assert.match(await signIn({ sub: 'id-2', preferred_username: 'owner' }), /^\/login\?error=/);
  assert.match(await signIn({ sub: 'id-3', name: 'owner', nickname: 'owner' }), /^\/login\?error=/);
  assert.match(await signIn({ sub: 'id-1', preferred_username: 'renamed' }), /^\/#token=/);
});

test('sign out everywhere cancels every login', async () => {
  const other = (await app.call('POST', '/api/auth/login', { body: { username: 'owner', password: 'pw' } })).json.token;
  assert.strictEqual((await app.call('POST', '/api/auth/sign-out-everywhere', { token })).status, 200);
  for (const t of [token, other]) assert.strictEqual((await app.call('GET', '/api/spools', { token: t })).status, 401);
  const again = (await app.call('POST', '/api/auth/login', { body: { username: 'owner', password: 'pw' } })).json.token;
  assert.strictEqual((await app.call('GET', '/api/spools', { token: again })).status, 200);
});
