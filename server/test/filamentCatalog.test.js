const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { createCatalog, readTar, linesFromSpoolman, mergeLines } = require('../filamentCatalog');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'spoolmandb', name), 'utf8'));

function tarEntry(name, content) {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write('0000644\0', 100);
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('0', 156);
  header.write('ustar\0', 257);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const tarball = (files) => zlib.gzipSync(Buffer.concat([...files.map(([n, c]) => tarEntry(n, c)), Buffer.alloc(1024)]));

const research = {
  generated: '2026-12-11',
  lines: [
    { brand: 'Bambu Lab', line: 'PLA Matte', material: 'PLA', subtype: 'Matte', nozzle: [190, 230], bed: [35, 45], spool_weight: 250, price_gbp: 17.99, colours: [{ name: 'Charcoal' }] },
    { brand: 'eSUN', line: 'PLA+', material: 'PLA', subtype: '+', nozzle: [210, 230], bed: [45, 61] },
  ],
};

test('readTar reads regular files', () => {
  const files = readTar(zlib.gunzipSync(tarball([['repo/filaments/a.json', '{"x":1}'], ['repo/README.md', 'hi']])));
  assert.deepStrictEqual(files.map((f) => f.name), ['repo/filaments/a.json', 'repo/README.md']);
  assert.strictEqual(files[0].data.toString(), '{"x":1}');
});

test('SpoolmanDB lines are named by material and variant, with hex colours', () => {
  const lines = linesFromSpoolman([fixture('bambulab.json')]);
  const matte = lines.find((l) => l.line === 'PLA Matte');
  assert.ok(matte);
  assert.strictEqual(matte.spool_weight, 250);
  assert.ok(matte.colours.every((c) => /^#[0-9a-f]{6}$/.test(c.hex)));
  assert.ok(lines.find((l) => l.line === 'PETG HF'));
});

test('merge keeps research temps and price, fills hex from SpoolmanDB', () => {
  const merged = mergeLines(research.lines, linesFromSpoolman([fixture('bambulab.json'), fixture('elegoo.json')]));
  const matte = merged.find((l) => l.brand === 'Bambu Lab' && l.line === 'PLA Matte');
  assert.deepStrictEqual(matte.nozzle, [190, 230]);
  assert.strictEqual(matte.price_gbp, 17.99);
  assert.match(matte.colours.find((c) => c.name === 'Charcoal').hex, /^#[0-9a-f]{6}$/);
  assert.ok(matte.sources.includes('SpoolmanDB'));
  assert.ok(merged.some((l) => l.brand === 'ELEGOO'));
  assert.strictEqual(new Set(merged.map((l) => l.id)).size, merged.length);
});

test('refresh downloads when stale, skips when fresh, and keeps the cache on failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-cat-'));
  let t = Date.parse('2026-12-12T00:00:00Z');
  let calls = 0;
  let fail = false;
  const gz = tarball([['SpoolmanDB-main/filaments/bambulab.json', JSON.stringify(fixture('bambulab.json'))]]);
  const opts = {
    dataDir: dir, research, now: () => t, log: { log() {}, error() {} },
    download: async () => { calls += 1; if (fail) throw new Error('offline'); return gz; },
  };
  const cat = createCatalog(opts);
  assert.ok(cat.isStale());
  const before = cat.status().lines;
  await cat.refresh();
  assert.strictEqual(calls, 1);
  assert.ok(cat.status().lines > before);
  assert.strictEqual(cat.status().spoolmandb_fetched_at, '2026-12-12T00:00:00.000Z');

  t += 10 * 24 * 3600 * 1000;
  await cat.refresh();
  assert.strictEqual(calls, 1, 'fresh cache is not re-downloaded');

  // A new process reads the cache from disk.
  assert.strictEqual(createCatalog(opts).status().lines, cat.status().lines);

  t += 25 * 24 * 3600 * 1000;
  fail = true;
  const s = await cat.refresh();
  assert.strictEqual(calls, 2);
  assert.strictEqual(s.last_error, 'offline');
  assert.strictEqual(s.spoolmandb_fetched_at, '2026-12-12T00:00:00.000Z');
  assert.ok(cat.linesFor('bambu lab').length > 0);
});
