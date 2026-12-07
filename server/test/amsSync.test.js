// Run with `npm test` in server/ (needs Node 22+ for node:sqlite).
const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');
const { createAmsSync } = require('../amsSync');

function setup({ printing = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE brands(id INTEGER PRIMARY KEY, name TEXT, default_empty_weight REAL);
    CREATE TABLE materials(id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE spools(id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id INT, material_id INT, subtype TEXT, color TEXT,
      total_weight REAL, empty_weight REAL, used_weight REAL, shopify_variant_id TEXT, rfid TEXT UNIQUE, tray_uuid TEXT, archived INT DEFAULT 0);
    CREATE TABLE spool_rfids(id INTEGER PRIMARY KEY, spool_id INT NOT NULL, rfid TEXT NOT NULL UNIQUE);
    CREATE TABLE ams_assignments(printer_id INT, tray_id TEXT, spool_id INT, UNIQUE(printer_id, tray_id));
    INSERT INTO brands(name) VALUES('Bambu');
    INSERT INTO materials(name) VALUES('PETG');
  `);
  // Yield before every query so overlapping calls interleave as they do with sqlite3.
  const tick = () => new Promise((r) => setImmediate(r));
  const getQuery = async (q, p = []) => { await tick(); return db.prepare(q).get(...p); };
  const allQuery = async (q, p = []) => { await tick(); return db.prepare(q).all(...p); };
  const runQuery = async (q, p = []) => { await tick(); return { lastID: Number(db.prepare(q).run(...p).lastInsertRowid) }; };
  const errors = [];
  const ams = createAmsSync({
    getQuery, allQuery, runQuery,
    isPrinting: () => printing,
    log: { log() {}, error: (...a) => errors.push(a.join(' ')) },
  });
  const spoolIds = () => db.prepare('SELECT id FROM spools ORDER BY id').all().map((r) => r.id);
  const slots = () => Object.fromEntries(db.prepare('SELECT tray_id, spool_id FROM ams_assignments').all().map((r) => [r.tray_id, r.spool_id]));
  const addSpool = (fields = {}) => {
    const s = { brand_id: 1, material_id: 1, color: '#000000', used_weight: 0, rfid: null, ...fields };
    const id = Number(db.prepare('INSERT INTO spools(brand_id, material_id, color, used_weight, rfid) VALUES(?,?,?,?,?)')
      .run(s.brand_id, s.material_id, s.color, s.used_weight, s.rfid).lastInsertRowid);
    if (s.rfid) db.prepare('INSERT INTO spool_rfids(spool_id, rfid) VALUES(?,?)').run(id, s.rfid);
    return id;
  };
  return { db, ams, errors, spoolIds, slots, addSpool };
}

// A physical black PETG roll: one tray_uuid, a different tag_uid on each side.
const roll = (name) => ({
  left: { tag_uid: `${name}-LEFT`, tray_uuid: `${name}-UUID`, tray_type: 'PETG', tray_color: '000000FF' },
  right: { tag_uid: `${name}-RIGHT`, tray_uuid: `${name}-UUID`, tray_type: 'PETG', tray_color: '000000FF' },
});
const A = roll('A');
const B = roll('B');
const unit = (...trays) => [{ id: '0', tray: trays.map((t, i) => ({ ...(t || {}), id: String(i) })) }];

test('a new roll is not merged into an identical roll that is out of the AMS', async () => {
  const t = setup();
  await t.ams.sync(1, unit(A.left));
  await t.ams.sync(1, unit());
  await t.ams.sync(1, unit(null, B.left));
  await t.ams.sync(1, unit(A.left, B.left));
  assert.strictEqual(t.spoolIds().length, 2);
  assert.notStrictEqual(t.slots()['0-0'], t.slots()['0-1']);
});

test('a roll read from its other side keeps its record', async () => {
  const t = setup();
  await t.ams.sync(1, unit(A.left, B.left));
  const original = t.slots()['0-0'];
  await t.ams.sync(1, unit());
  await t.ams.sync(1, unit(null, null, null, A.right));
  assert.strictEqual(t.slots()['0-3'], original);
  assert.strictEqual(t.spoolIds().length, 2);
});

test('overlapping printer reports create each roll once', async () => {
  const t = setup();
  await Promise.all([t.ams.sync(1, unit(A.left, B.left)), t.ams.sync(1, unit(A.left, B.left))]);
  assert.strictEqual(t.spoolIds().length, 2);
  assert.deepStrictEqual(t.errors, []);
});

test('a record already merged from two rolls is split again', async () => {
  const t = setup();
  const merged = t.addSpool({ rfid: 'A-LEFT', used_weight: 400 });
  t.db.prepare("INSERT INTO spool_rfids(spool_id, rfid) VALUES(?, 'B-LEFT')").run(merged);
  t.db.prepare("INSERT INTO ams_assignments VALUES(1, '0-0', ?), (1, '0-1', ?)").run(merged, merged);
  await t.ams.sync(1, unit(A.left, B.left));
  assert.strictEqual(t.slots()['0-0'], merged);
  assert.notStrictEqual(t.slots()['0-1'], merged);
  await t.ams.sync(1, unit());
  await t.ams.sync(1, unit(B.left));
  assert.notStrictEqual(t.slots()['0-0'], merged);
  assert.strictEqual(t.spoolIds().length, 2);
});

test('a different roll in an occupied slot does not take over the old record', async () => {
  const t = setup({ printing: true });
  await t.ams.sync(1, unit(A.left));
  const first = t.slots()['0-0'];
  await t.ams.sync(1, unit(B.left));
  assert.notStrictEqual(t.slots()['0-0'], first);
});

test('a roll moved during a print is only listed in its new slot', async () => {
  const t = setup({ printing: true });
  await t.ams.sync(1, unit(A.left));
  const id = t.slots()['0-0'];
  await t.ams.sync(1, unit(null, A.right));
  assert.deepStrictEqual(t.slots(), { '0-1': id });
});

test('a record added by hand is picked up when its roll is first loaded', async () => {
  const t = setup();
  const manual = t.addSpool();
  await t.ams.sync(1, unit(A.left));
  assert.deepStrictEqual(t.spoolIds(), [manual]);
  assert.strictEqual(t.slots()['0-0'], manual);
});

test('a record saved before this fix is found by its tag, then from either side', async () => {
  const t = setup();
  const old = t.addSpool({ rfid: 'A-LEFT' });
  await t.ams.sync(1, unit(A.left));
  await t.ams.sync(1, unit());
  await t.ams.sync(1, unit(null, A.right));
  assert.deepStrictEqual(t.spoolIds(), [old]);
});

test('choosing a spool for a slot by hand sticks on the next report', async () => {
  const t = setup();
  await t.ams.sync(1, unit(A.left));
  const chosen = t.addSpool({ used_weight: 200 });
  await t.ams.assign(1, '0-0', chosen, A.left);
  await t.ams.sync(1, unit(A.left));
  assert.strictEqual(t.slots()['0-0'], chosen);
  await t.ams.sync(1, unit());
  await t.ams.sync(1, unit(null, A.right));
  assert.strictEqual(t.slots()['0-1'], chosen);
});

test('choosing a spool by hand removes it from the slot it was in', async () => {
  const t = setup();
  const manual = t.addSpool({ color: '#FF0000' });
  await t.ams.assign(1, '0-0', manual, null);
  await t.ams.assign(1, '0-1', manual, null);
  assert.deepStrictEqual(t.slots(), { '0-1': manual });
});

test('third-party rolls with no tag are left alone', async () => {
  const t = setup();
  await t.ams.sync(1, unit({ tag_uid: '0000000000000000', tray_uuid: '00000000000000000000000000000000', tray_type: 'PETG', tray_color: '000000FF' }));
  assert.deepStrictEqual(t.spoolIds(), []);
});
