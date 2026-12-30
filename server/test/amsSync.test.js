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
  const clock = { now: 0 };
  const ams = createAmsSync({
    getQuery, allQuery, runQuery,
    isPrinting: () => printing,
    now: () => clock.now,
    log: { log() {}, error: (...a) => errors.push(a.join(' ')) },
  });
  const spoolIds = () => db.prepare('SELECT id FROM spools ORDER BY id').all().map((r) => r.id);
  const slots = () => Object.fromEntries(db.prepare('SELECT tray_id, spool_id FROM ams_assignments').all().map((r) => [r.tray_id, r.spool_id]));
  const addSpool = (fields = {}) => {
    const s = { brand_id: 1, material_id: 1, subtype: null, color: '#000000', total_weight: 1000, used_weight: 0, rfid: null, ...fields };
    const id = Number(db.prepare('INSERT INTO spools(brand_id, material_id, subtype, color, total_weight, used_weight, rfid) VALUES(?,?,?,?,?,?,?)')
      .run(s.brand_id, s.material_id, s.subtype, s.color, s.total_weight, s.used_weight, s.rfid).lastInsertRowid);
    if (s.rfid) db.prepare('INSERT INTO spool_rfids(spool_id, rfid) VALUES(?,?)').run(id, s.rfid);
    return id;
  };
  return { db, ams, errors, clock, spoolIds, slots, addSpool };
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

const NO_UUID = '00000000000000000000000000000000';

test('a tag reported before the roll ID does not leave an extra record', async () => {
  const t = setup();
  await t.ams.sync(1, unit(A.left));
  const original = t.slots()['0-0'];
  await t.ams.sync(1, unit());
  // The other side is read; the roll ID only comes through in a later report.
  await t.ams.sync(1, unit({ ...A.right, tray_uuid: NO_UUID }));
  await t.ams.sync(1, unit(A.right));
  assert.deepStrictEqual(t.spoolIds(), [original]);
  assert.strictEqual(t.slots()['0-0'], original);
});

test('a roll whose ID never arrives is still added after a wait', async () => {
  const t = setup();
  const noId = unit({ ...A.left, tray_uuid: undefined });
  await t.ams.sync(1, noId);
  assert.deepStrictEqual(t.spoolIds(), []);
  t.clock.now += 61_000;
  await t.ams.sync(1, noId);
  assert.strictEqual(t.spoolIds().length, 1);
});

test('two identical rolls added by hand are both used, with no extra record', async () => {
  const t = setup();
  const first = t.addSpool();
  const second = t.addSpool();
  await t.ams.sync(1, unit(A.left));
  await t.ams.sync(1, unit(A.left, B.left));
  assert.deepStrictEqual(t.spoolIds(), [first, second]);
  assert.deepStrictEqual(t.slots(), { '0-0': first, '0-1': second });
});

test('among matching records added by hand, the right line and weight are chosen', async () => {
  const t = setup();
  t.addSpool({ subtype: 'Matte', used_weight: 500 });
  t.addSpool({ subtype: 'HF' });
  const used = t.addSpool({ subtype: 'HF', used_weight: 520 });
  await t.ams.sync(1, unit({ ...A.left, tray_sub_brands: 'PETG HF', remain: 50 }));
  assert.strictEqual(t.slots()['0-0'], used);
});

test('an older part-used record is kept when its roll is first read from the other side', async () => {
  const t = setup();
  const old = t.addSpool({ rfid: 'A-LEFT', used_weight: 400 });
  await t.ams.sync(1, unit({ ...A.right, remain: 57 }));
  assert.deepStrictEqual(t.spoolIds(), [old]);
  await t.ams.sync(1, unit());
  await t.ams.sync(1, unit({ ...A.left, remain: 57 }));
  assert.deepStrictEqual(t.spoolIds(), [old]);
});

test('a new roll does not take an older record with a different weight, or an unknown one', async () => {
  for (const remain of [100, -1, undefined]) {
    const t = setup();
    const old = t.addSpool({ rfid: 'A-LEFT', used_weight: 400 });
    await t.ams.sync(1, unit({ ...B.left, remain }));
    t.clock.now += 61_000;
    await t.ams.sync(1, unit({ ...B.left, remain }));
    assert.strictEqual(t.spoolIds().length, 2);
    assert.notStrictEqual(t.slots()['0-0'], old);
  }
});

test('an older record already seen from both sides is not taken by another roll', async () => {
  const t = setup();
  const old = t.addSpool({ rfid: 'A-LEFT', used_weight: 400 });
  t.db.prepare("INSERT INTO spool_rfids(spool_id, rfid) VALUES(?, 'A-RIGHT')").run(old);
  await t.ams.sync(1, unit({ ...B.left, remain: 60 }));
  assert.notStrictEqual(t.slots()['0-0'], old);
});

test('a new roll does not take an older record of a different line', async () => {
  const t = setup();
  const matte = t.addSpool({ rfid: 'A-LEFT', subtype: 'Matte' });
  await t.ams.sync(1, unit({ ...B.left, tray_sub_brands: 'PETG Basic', remain: 100 }));
  assert.notStrictEqual(t.slots()['0-0'], matte);
});

// 30 Dec: a black PETG Basic roll at 47% was given a fresh 1000 g record.
const PART_USED = { ...A.right, tray_sub_brands: 'PETG Basic', remain: 47 };

test('a part-used roll is matched to its older record even if the app has the weight wrong', async () => {
  for (const used_weight of [150, 1000]) {
    const t = setup();
    const old = t.addSpool({ rfid: 'A-LEFT', used_weight });
    await t.ams.sync(1, unit(PART_USED));
    assert.deepStrictEqual(t.spoolIds(), [old]);
  }
});

test('a part-used roll takes its older record, not a sealed spare added by hand', async () => {
  const t = setup();
  const spare = t.addSpool();
  const old = t.addSpool({ rfid: 'A-LEFT', used_weight: 150 });
  await t.ams.sync(1, unit(PART_USED));
  assert.strictEqual(t.slots()['0-0'], old);
  assert.deepStrictEqual(t.spoolIds(), [spare, old]);
});

test('a roll whose remaining % is not measured yet waits, then keeps its older record', async () => {
  for (const unmeasured of [-1, 0]) {
    const t = setup();
    const old = t.addSpool({ rfid: 'A-LEFT', used_weight: 520 });
    await t.ams.sync(1, unit({ ...PART_USED, remain: unmeasured }));
    assert.deepStrictEqual(t.slots(), {});
    await t.ams.sync(1, unit(PART_USED));
    assert.deepStrictEqual(t.spoolIds(), [old]);
    assert.strictEqual(t.slots()['0-0'], old);
  }
});

test('a new record starts at the weight the AMS reads', async () => {
  const t = setup();
  await t.ams.sync(1, unit({ ...PART_USED, tray_weight: '1000' }));
  const { total_weight, used_weight } = t.db.prepare('SELECT total_weight, used_weight FROM spools').get();
  assert.strictEqual(total_weight - used_weight, 470);
});

test('a roll that is never measured is still added, as full, after a wait', async () => {
  const t = setup();
  await t.ams.sync(1, unit({ ...A.left, remain: -1 }));
  assert.deepStrictEqual(t.spoolIds(), []);
  t.clock.now += 61_000;
  await t.ams.sync(1, unit({ ...A.left, remain: -1 }));
  assert.strictEqual(t.db.prepare('SELECT used_weight FROM spools').get().used_weight, 0);
});

// The record and tray from 30 Dec: 383 g left in the app, 47% read by the AMS.
const SEEN = { tag_uid: 'A-RIGHT', tray_uuid: 'A-UUID', tray_type: 'PETG', tray_color: '000000FF', tray_sub_brands: 'PETG Basic', tray_weight: '1000' };

for (const first of [47, -1, 0, 100]) {
  test(`the 30 Dec roll keeps its record when remaining % is first sent as ${first}`, async () => {
    const t = setup();
    const old = t.addSpool({ rfid: 'A-LEFT', subtype: 'Basic', used_weight: 617.183 });
    await t.ams.sync(1, unit({ ...SEEN, remain: first }));
    assert.strictEqual(t.ams.isWaiting(1), first !== 47);
    t.clock.now += 20_000;
    await t.ams.sync(1, unit({ ...SEEN, remain: 47 }));
    assert.deepStrictEqual(t.spoolIds(), [old]);
    assert.strictEqual(t.slots()['0-0'], old);
    assert.strictEqual(t.ams.isWaiting(1), false);
  });
}

test('a tag that is taken out while waiting is forgotten', async () => {
  const t = setup();
  for (const removed of [unit(null), unit()]) {
    await t.ams.sync(1, unit({ ...SEEN, remain: -1 }));
    assert.strictEqual(t.ams.isWaiting(1), true);
    await t.ams.sync(1, removed);
    assert.strictEqual(t.ams.isWaiting(1), false);
  }
  assert.strictEqual(t.ams.isWaiting(2), false);
});

test('an archived roll of the same filament is never taken', async () => {
  for (const withOriginal of [true, false]) {
    const t = setup();
    // Same filament and close to the reading, so only being archived rules it out.
    const archived = t.addSpool({ rfid: 'C-LEFT', subtype: 'Basic', used_weight: 530 });
    t.db.prepare('UPDATE spools SET archived = 1 WHERE id = ?').run(archived);
    const original = withOriginal ? t.addSpool({ rfid: 'A-LEFT', subtype: 'Basic', used_weight: 617.183 }) : null;
    await t.ams.sync(1, unit({ ...SEEN, remain: 47 }));
    assert.notStrictEqual(t.slots()['0-0'], archived);
    if (withOriginal) assert.strictEqual(t.slots()['0-0'], original);
    assert.strictEqual(t.db.prepare('SELECT rfid FROM spools WHERE id = ?').get(archived).rfid, 'C-LEFT');
  }
});
