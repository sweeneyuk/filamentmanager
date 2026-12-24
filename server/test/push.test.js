const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { startServer } = require('./helpers/liveServer');

process.env.FM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-push-'));
// Replaces the call that posts to the push services; everything else is real.
let deliver = async () => {};
let picture = async () => Buffer.from('picture');
const origLoad = Module._load;
Module._load = function (req) {
  if (req === './camera') return { takePicture: (p) => picture(p) };
  const loaded = origLoad.apply(this, arguments);
  return req === 'web-push' ? { ...loaded, generateVAPIDKeys: loaded.generateVAPIDKeys, sendNotification: (...a) => deliver(...a) } : loaded;
};
const { initDb, runQuery, allQuery } = require('../database');
const { isPushEndpoint, sendAlert, getKeys, readSnapshot } = require('../push');
const { createSnapshots } = require('../alertSnapshots');
const { redactUrl } = require('../redact');

const FCM = 'https://fcm.googleapis.com/fcm/send/abc';
const subscription = (endpoint = FCM) => ({ endpoint, keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA', auth: 'tBHItJI5svbpez7KI4CCXg' } });

test('only the browser makers push services are accepted', () => {
  for (const ok of [FCM, 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-ln2p.notify.windows.com/w/?token=x', 'https://web.push.apple.com/x']) {
    assert.ok(isPushEndpoint(ok), ok);
  }
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://192.168.1.1/x',
    'https://fcm.googleapis.com:8443/x', 'https://evilpush.apple.com/x', 'nonsense', undefined]) {
    assert.ok(!isPushEndpoint(bad), String(bad));
  }
});

test('alerts go to every device, respect their switch, and forget devices that are gone', async () => {
  await initDb();
  const sent = [];
  deliver = async (sub, payload, options) => {
    sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload), options });
    if (sub.endpoint.endsWith('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    if (sub.endpoint.endsWith('busy')) throw Object.assign(new Error('busy'), { statusCode: 503 });
  };
  for (const end of ['ok', 'gone', 'busy']) {
    await runQuery("INSERT INTO push_devices (user_id, endpoint, p256dh, auth, name) VALUES (1, ?, 'k', 'a', ?)", [end, end]);
  }
  const error = console.error;
  console.error = () => {};
  assert.equal(await sendAlert('finished', { title: 'Done' }), 1);
  console.error = error;
  assert.equal(sent.length, 3);
  assert.equal(sent[0].options.vapidDetails.publicKey, (await getKeys()).publicKey);
  assert.deepEqual((await allQuery('SELECT name FROM push_devices ORDER BY id')).map((d) => d.name), ['ok', 'busy']);

  await runQuery("INSERT INTO settings (key, value) VALUES ('alert_finished', 'false')");
  sent.length = 0;
  assert.equal(await sendAlert('finished', { title: 'Done' }), 0);
  assert.equal(sent.length, 0);
});

test('alerts about a print carry a camera picture, unless that is off or the camera fails', async () => {
  const sent = [];
  deliver = async (sub, payload) => { sent.push(JSON.parse(payload)); };
  const printer = { id: 9, ip: '1.2.3.4', access_code: 'code' };
  const send = async (options) => { sent.length = 0; await sendAlert('paused', { title: 'Paused' }, options); return sent[0].image; };

  const url = await send({ printer });
  assert.match(url, /^\/api\/push\/snapshot\?token=[\w-]{43}$/);
  assert.equal(readSnapshot(url.split('=')[1]).toString(), 'picture');
  assert.equal(readSnapshot('guess'), null);
  assert.equal(redactUrl(url), '/api/push/snapshot?token=[hidden]', 'the address stays out of the log');
  assert.equal(await send(), undefined, 'alerts that are not about a print have none');
  const error = console.error;
  console.error = () => {};
  picture = async () => { throw new Error('no camera'); };
  assert.equal(await send({ printer }), undefined);
  console.error = error;
  picture = async () => { throw new Error('must not be asked'); };
  await runQuery("INSERT INTO settings (key, value) VALUES ('alert_snapshot', 'false')");
  assert.equal(await send({ printer }), undefined);
});

test('pictures are given up on when slow, and forgotten later', async () => {
  let time = 0;
  const slow = createSnapshots({ takePicture: () => new Promise(() => {}), waitMs: 10 });
  assert.equal(await slow.take({ ip: 'x', access_code: 'y' }), null);
  assert.equal(await slow.take({ ip: 'x' }), null);
  const quick = createSnapshots({ takePicture: async () => 'p', now: () => time });
  const tokens = [];
  for (let i = 0; i < 31; i++) tokens.push((await quick.take({ ip: 'x', access_code: 'y' })).split('=')[1]);
  assert.deepEqual([quick.read(tokens[0]), quick.read(tokens[30])], [null, 'p']);
  time = 7 * 60 * 60 * 1000;
  assert.equal(quick.read(tokens[30]), null);
});

test('devices can be added, listed and removed, and the private key stays private', async () => {
  const app = await startServer();
  try {
    const token = await app.setup();
    assert.equal((await app.call('GET', '/api/push')).status, 401);
    assert.equal((await app.call('GET', '/api/push/snapshot?token=guess')).status, 404);
    assert.equal((await app.call('POST', '/api/push/test')).status, 401);
    const { publicKey, devices } = (await app.call('GET', '/api/push', { token })).json;
    assert.ok(publicKey.length > 80);
    assert.deepEqual(devices, []);

    const add = (sub, name = 'Phone') => app.call('POST', '/api/push/devices', { token, body: { subscription: sub, name } });
    assert.equal((await add(subscription('https://192.168.1.1/x'))).status, 400);
    assert.equal((await add({ endpoint: FCM })).status, 400);
    assert.equal((await add(subscription())).status, 200);
    assert.equal((await add(subscription(), 'New name')).status, 200);
    const list = async () => (await app.call('GET', '/api/push', { token })).json.devices;
    const [device, ...others] = await list();
    assert.equal(device.name, 'New name');
    assert.equal(others.length, 0);
    assert.equal(device.auth, undefined);

    const settings = (await app.call('GET', '/api/settings', { token })).json;
    assert.equal(settings.vapid_secret_key, '********');
    await app.call('POST', '/api/settings', { token, body: { vapid_public_key: 'x', vapid_secret_key: 'y' } });
    assert.equal((await app.call('GET', '/api/push', { token })).json.publicKey, publicKey);

    assert.equal((await app.call('DELETE', `/api/push/devices/${device.id}`, { token })).status, 200);
    assert.deepEqual(await list(), []);

    await add(subscription());
    await app.call('POST', '/api/auth/sign-out-everywhere', { token });
    const again = (await app.call('POST', '/api/auth/login', { body: { username: 'owner', password: 'pw' } })).json.token;
    assert.deepEqual((await app.call('GET', '/api/push', { token: again })).json.devices, []);
  } finally {
    await app.stop();
  }
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
