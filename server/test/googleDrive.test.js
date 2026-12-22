const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./helpers/liveServer');
const { startFakeGoogle } = require('./helpers/fakeGoogle');

const CLIENT = { client_id: '123-abc.apps.googleusercontent.com', client_secret: 'shh' };
const put = (app, file, text) => {
  fs.mkdirSync(path.dirname(path.join(app.dataDir, file)), { recursive: true });
  fs.writeFileSync(path.join(app.dataDir, file), text);
};
const waitFor = async (what, why) => {
  for (let i = 0; i < 100; i++) { const found = await what(); if (found) return found; await new Promise((r) => { setTimeout(r, 100); }); }
  throw new Error(`timed out waiting for ${why}`);
};

async function open(google, user = ['owner', 'pw']) {
  const app = await startServer({ FM_GOOGLE_TEST_URL: google.url, FM_BACKUP_DIR: '/nowhere' });
  const token = await app.setup(...user);
  const call = (method, url, body) => app.call(method, url, { token, body });
  const status = async () => (await call('GET', '/api/google-drive')).json;
  const begin = async (body = CLIENT) => {
    const res = await call('POST', '/api/google-drive/connect', body);
    return { res, url: res.json.url && new URL(res.json.url), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const finish = ({ url, cookie }, code = 'good') => app.call('GET', `/api/google-drive/callback?code=${code}&state=${url.searchParams.get('state')}`, { headers: { Cookie: cookie } });
  const idle = () => waitFor(async () => { const s = await status(); return !s.job && (s.last || s.error) && s; }, 'the copy');
  return { ...app, call, status, begin, finish, idle };
}

test('Google Drive: connect, copy, change, sign out, restore on a new server', async (t) => {
  const google = await startFakeGoogle();
  t.after(() => google.stop());
  const app = await open(google);
  put(app, 'media/1_photo.jpg', 'photo');
  put(app, "media/it's 2.jpg", 'two');
  put(app, 'media/3.jpg', '');
  put(app, 'prints/1.gcode.3mf', 'sliced');
  await app.call('POST', '/api/spools', { brand_id: 1, material_id: 1, color: '#112233', cost: 20, total_weight: 1000, location: 'Shelf Z' });

  // Connecting
  assert.strictEqual((await app.begin({})).res.status, 400);
  assert.strictEqual((await app.begin({ ...CLIENT, client_id: 'nope' })).res.status, 400);
  const sign = await app.begin();
  assert.strictEqual(sign.url.origin, 'https://accounts.google.com');
  assert.strictEqual(sign.url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.match(sign.url.searchParams.get('redirect_uri'), /\/api\/google-drive\/callback$/);
  // A sign-in someone made up, or one finished in another browser, is ignored.
  await app.finish({ url: new URL('https://x/?state=made-up'), cookie: 'fm_drive=made-up' });
  await app.finish({ ...sign, cookie: 'fm_drive=other' });
  assert.strictEqual((await app.status()).connected, false);
  google.scope = 'openid';
  await app.finish(sign);
  assert.match((await app.status()).signInError, /leave that box ticked/);
  google.scope = 'https://www.googleapis.com/auth/drive.file';
  assert.strictEqual((await app.finish(await app.begin({}))).headers.get('location'), '/settings?tab=backups');
  assert.ok(google.lastForm.client_secret === 'shh');

  // The first copy starts by itself, and rides out Google being busy.
  let s = await app.idle();
  assert.deepStrictEqual([s.connected, s.files, s.account, s.foreign, s.error, s.signInError], [true, 4, 'me@example.com', false, null, null]);
  assert.strictEqual(google.named('1_photo.jpg')[0].body.toString(), 'photo');
  const settings = (await app.call('GET', '/api/settings')).json;
  assert.strictEqual(settings.drive_refresh_token, '********');
  assert.strictEqual(settings.drive_client_secret, '********');

  // Only changes are sent, over the old file.
  put(app, 'media/1_photo.jpg', 'new photo');
  google.calls.length = 0;
  google.fail.push({ status: 503 });
  const before = s.last;
  await app.call('POST', '/api/google-drive/run');
  await waitFor(async () => { const n = await app.status(); return !n.job && n.last !== before; }, 'the second copy');
  assert.deepStrictEqual(google.named('1_photo.jpg').map((f) => f.body.toString()), ['new photo']);
  assert.strictEqual(google.calls.filter((c) => c.startsWith('PUT')).length, 3, 'database, photo and note');

  // Problems are explained.
  google.fail.push({ status: 403, reason: 'storageQuotaExceeded' });
  await app.call('POST', '/api/google-drive/run');
  s = await waitFor(async () => { const n = await app.status(); return !n.job && n.error && n; }, 'the error');
  assert.strictEqual(s.error, 'Your Google Drive is full.');
  await app.stop();

  // A new server signs in with the same registration and finds the old copy.
  const fresh = await open(google, ['someone', 'else']);
  await fresh.finish(await fresh.begin());
  s = await waitFor(async () => { const n = await fresh.status(); return n.connected && n; }, 'sign-in');
  assert.deepStrictEqual([s.foreign, s.canRestore], [true, true]);
  const exited = new Promise((r) => { fresh.child.once('exit', r); });
  assert.strictEqual((await fresh.call('POST', '/api/google-drive/restore')).status, 202);
  assert.strictEqual(await exited, 0);
  t.after(() => fs.rmSync(fresh.dataDir, { recursive: true, force: true }));
  const read = (f) => fs.readFileSync(path.join(fresh.dataDir, f), 'utf8');
  assert.deepStrictEqual([read('media/1_photo.jpg'), read("media/it's 2.jpg"), read('media/3.jpg'), read('prints/1.gcode.3mf')], ['new photo', 'two', '', 'sliced']);

  const again = await startServer({ FM_GOOGLE_TEST_URL: google.url, FM_DATA_DIR: fresh.dataDir });
  t.after(() => again.stop());
  const { token } = (await again.call('POST', '/api/auth/login', { body: { username: 'owner', password: 'pw' } })).json;
  assert.ok((await again.call('GET', '/api/spools', { token })).json.some((x) => x.location === 'Shelf Z'));
  assert.strictEqual((await again.call('GET', '/api/google-drive', { token })).json.foreign, false);
  google.revoked = true;
  assert.strictEqual((await again.call('POST', '/api/google-drive/disconnect', { token })).status, 200);
  assert.strictEqual((await again.call('GET', '/api/google-drive', { token })).json.connected, false);
});

test('a new server can start afresh without touching the old copy in Drive', async (t) => {
  const google = await startFakeGoogle();
  t.after(() => google.stop());
  const first = await open(google);
  put(first, 'media/1.jpg', 'old');
  await first.finish(await first.begin());
  await first.idle();
  await first.stop();
  const second = await open(google);
  t.after(() => second.stop());
  put(second, 'media/1.jpg', 'fresh');
  await second.finish(await second.begin());
  assert.strictEqual((await second.status()).foreign, true);
  assert.strictEqual(google.named('1.jpg').length, 1, 'nothing is copied until the owner decides');
  await second.call('POST', '/api/google-drive/run');
  await waitFor(async () => { const s = await second.status(); return !s.job && !s.foreign; }, 'the new copy');
  assert.deepStrictEqual(google.named('1.jpg').map((f) => f.body.toString()).sort(), ['fresh', 'old']);
  google.revoked = true;
});
