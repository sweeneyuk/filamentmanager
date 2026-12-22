const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-copy-'));
const data = path.join(root, 'data');
const dir = path.join(root, 'second');
process.env.FM_DATA_DIR = data;
const { db, initDb, getQuery, runQuery } = require('../database');
const { createSecondCopy } = require('../secondCopy');
const { createFolderStore } = require('../copyFolder');
const { startServer } = require('./helpers/liveServer');

const DAY = 24 * 60 * 60 * 1000;
let time = Date.now();
const alerts = [];
const make = () => createSecondCopy({ getQuery, runQuery, store: createFolderStore(dir), now: () => time, sendAlert: async (type, m) => alerts.push(m.body) });
const put = (base, file, text) => {
  fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
  fs.writeFileSync(path.join(base, file), text);
};
const read = (base, file) => fs.readFileSync(path.join(base, file), 'utf8');
const has = (file) => fs.existsSync(path.join(dir, file));

test.before(() => initDb());
test.after(async () => { await new Promise((r) => db.close(r)); fs.rmSync(root, { recursive: true, force: true }); });

test('copies once a day, keeps deleted files for 30 days, and never leaves half files', async () => {
  const copy = make();
  await copy.check();
  assert.strictEqual((await copy.status()).connected, false);
  assert.deepStrictEqual(alerts, [], 'silent until it is set up');

  fs.mkdirSync(dir);
  put(data, 'media/1_photo.jpg', 'photo');
  put(data, 'prints/1.gcode.3mf', 'sliced');
  await copy.check();
  const status = await copy.status();
  assert.deepStrictEqual([status.files, status.bytes, status.error, status.foreign, status.canRestore], [2, 11, null, false, true]);
  assert.strictEqual(read(dir, 'media/1_photo.jpg'), 'photo');

  put(data, 'media/1_photo.jpg', 'new photo');
  await copy.check();
  assert.strictEqual(read(dir, 'media/1_photo.jpg'), 'photo', 'not again on the same day');
  fs.rmSync(path.join(data, 'prints/1.gcode.3mf'));
  time += DAY;
  await copy.check();
  assert.strictEqual(read(dir, 'media/1_photo.jpg'), 'new photo');
  assert.ok(has('prints/1.gcode.3mf'), 'a deleted file is kept for now');
  assert.strictEqual(fs.readdirSync(path.join(dir, 'database')).length, 2);
  time += 31 * DAY;
  await copy.check();
  assert.ok(!has('prints/1.gcode.3mf'));
  assert.ok(!fs.readdirSync(dir, { recursive: true }).some((f) => f.endsWith('.part')));
  assert.ok(!fs.readdirSync(data).some((f) => /^(snapshot|copying)-/.test(f)));
});

test('says so once when copies stop working', async () => {
  const copy = make();
  fs.renameSync(dir, `${dir}-gone`);
  time += DAY;
  await copy.check();
  assert.deepStrictEqual(alerts, [], 'one missed day is not worth an alert');
  time += 2 * DAY;
  await copy.check();
  await copy.check();
  assert.deepStrictEqual(alerts, ['The backup folder is no longer connected.']);
  fs.renameSync(`${dir}-gone`, dir);
  await copy.check();
  assert.strictEqual((await copy.status()).error, null);
});

test("another setup's copy is left alone until the owner decides", async () => {
  const copy = make();
  const before = read(dir, 'copy-info.json');
  await runQuery("UPDATE settings SET value = 'new-install' WHERE key = 'second_copy_id'");
  time += 40 * DAY;
  await copy.check();
  assert.strictEqual(read(dir, 'copy-info.json'), before);
  assert.strictEqual((await copy.status()).foreign, true);

  assert.strictEqual(await copy.copy(), true);
  assert.strictEqual((await copy.status()).foreign, false);
  const [aside] = fs.readdirSync(dir).filter((f) => f.startsWith('earlier-'));
  assert.strictEqual(read(dir, `${aside}/copy-info.json`), before);
  assert.strictEqual(read(dir, `${aside}/media/1_photo.jpg`), 'new photo');
  assert.ok(has('media/1_photo.jpg'));
});

test('a dead server can be rebuilt from the copy', async (t) => {
  const second = path.join(root, 'rebuilt');
  fs.mkdirSync(second);
  const waitFor = async (what) => {
    for (let i = 0; i < 100; i++) { if (await what()) return; await new Promise((r) => setTimeout(r, 100)); }
    throw new Error('timed out');
  };

  const old = await startServer({ FM_BACKUP_DIR: second });
  let token = await old.setup();
  assert.strictEqual((await old.call('POST', '/api/second-copy/restore', { token })).status, 400);
  assert.strictEqual((await old.call('GET', '/api/second-copy')).status, 401);
  await old.call('POST', '/api/spools', { token, body: { brand_id: 1, material_id: 1, color: '#112233', cost: 20, total_weight: 1000, location: 'Shelf Z' } });
  put(old.dataDir, 'media/7_photo.jpg', 'my photo');
  assert.strictEqual((await old.call('POST', '/api/second-copy/run', { token })).status, 202);
  await waitFor(async () => { const s = (await old.call('GET', '/api/second-copy', { token })).json; return s.last && !s.job; });
  await old.stop();

  const fresh = await startServer({ FM_BACKUP_DIR: second });
  token = await fresh.setup('someone', 'else');
  assert.strictEqual((await fresh.call('GET', '/api/second-copy', { token })).json.foreign, true);
  const exited = new Promise((r) => { fresh.child.once('exit', r); });
  assert.strictEqual((await fresh.call('POST', '/api/second-copy/restore', { token })).status, 202);
  assert.strictEqual(await exited, 0, 'the server restarts itself');
  t.after(() => fs.rmSync(fresh.dataDir, { recursive: true, force: true }));
  assert.strictEqual(read(fresh.dataDir, 'media/7_photo.jpg'), 'my photo');

  const again = await startServer({ FM_BACKUP_DIR: second, FM_DATA_DIR: fresh.dataDir });
  t.after(() => again.stop());
  const login = await again.call('POST', '/api/auth/login', { body: { username: 'owner', password: 'pw' } });
  token = login.json.token;
  assert.ok((await again.call('GET', '/api/spools', { token })).json.some((s) => s.location === 'Shelf Z'));
  assert.strictEqual((await again.call('GET', '/api/second-copy', { token })).json.foreign, false, 'copies carry on by themselves');
  assert.ok((await again.call('GET', '/api/backups', { token })).json.length, 'the database it replaced was kept');
});
