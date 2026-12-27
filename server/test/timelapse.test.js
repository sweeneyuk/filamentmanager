// Which timelapse belongs to which print: by what is new on the card, or by the time in its name.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
process.env.FM_TIMELAPSE_WAITS_MS = '10,60,60';
const { createSim, sleep, dataDir } = require('./helpers/printSim');
const { fromZone, clockTime, matchByTime, pickNewVideo, findTimelapse, findTimelapsesRoute } = require('../timelapse');
const ftp = require('basic-ftp');

// The printer's card: name -> what has been written so far. `size` is what the listing says.
let card = {};
let cardError = null;
ftp.Client.prototype.list = async function (dir) {
  if (dir !== '/timelapse') return [];
  if (cardError) throw cardError;
  return Object.entries(card).map(([name, v]) => ({ name, size: v.size ?? v.length }));
};
const download = ftp.Client.prototype.downloadTo;
ftp.Client.prototype.downloadTo = async function (local, remote) {
  const v = card[path.basename(remote)];
  if (!remote.startsWith('/timelapse/') || !v) return download.call(this, local, remote);
  fs.writeFileSync(local, v.text ?? v);
};

const stamp = (ms) => `video_${new Date(ms).toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-')}.mp4`;
const arch = (id, start, minutes, extra = {}) => ({ id, status: 'FINISH', created_at: start, duration_seconds: minutes * 60, ...extra });
const names = (pairs) => pairs.map((p) => [p.archive.id, p.video.name]);
const mediaText = (p) => fs.readFileSync(path.join(dataDir, p), 'utf8');

test('reads the time in a name in the printer\'s time zone, summer time included', () => {
  const at = (name, zone) => new Date(fromZone(clockTime(name), zone)).toISOString();
  assert.equal(at('video_2026-12-27_10-04-31.mp4', 'Europe/London'), '2026-12-27T10:04:31.000Z');
  assert.equal(at('video_2026-07-01_10-04-31.mp4', 'Europe/London'), '2026-07-01T09:04:31.000Z');
  assert.equal(at('video_2026-07-01_10-04-31_4.mp4', 'America/New_York'), '2026-07-01T14:04:31.000Z');
  assert.equal(clockTime('ipcam.mp4'), null);
});

test('matches each video to the print it was recorded during', () => {
  const prints = [arch(1, '2026-12-01 10:00:00', 60), arch(2, '2026-12-01 11:01:00', 60), arch(3, '2026-12-02 10:00:00', 30)];
  const videos = ['2026-12-01_10-08-00', '2026-12-01_11-03-00', '2026-12-05_09-00-00'].map((t) => ({ name: `video_${t}.mp4` }));
  assert.deepEqual(names(matchByTime(videos, prints, 'UTC')), [[1, videos[0].name], [2, videos[1].name]]);
});

test('just outside a print counts only when one print is that close', () => {
  const v = [{ name: 'video_2026-12-01_11-04-00.mp4' }];
  assert.deepEqual(names(matchByTime(v, [arch(1, '2026-12-01 10:00:00', 60)], 'UTC')), [[1, v[0].name]]);
  assert.deepEqual(matchByTime(v, [arch(1, '2026-12-01 10:00:00', 60), arch(2, '2026-12-01 11:05:00', 60)], 'UTC'), []);
});

test('after a print, only a single new video counts', () => {
  const a = arch(1, '2026-12-01 10:00:00', 60);
  const v = (...n) => n.map((name) => ({ name }));
  const own = 'video_2026-12-01_10-05-00.mp4';
  const pick = (videos, before = [], claimed = []) => pickNewVideo(videos, before, new Set(claimed), a)?.name ?? null;
  assert.equal(pick(v('old.mp4', own), ['old.mp4']), own);
  assert.equal(pick(v('old.mp4'), ['old.mp4']), null, 'nothing new: no video, not the newest one');
  assert.equal(pick(v(own, 'video_2026-11-20_10-05-00.mp4')), own, 'an old video copied over during the print');
  assert.equal(pick(v(own, 'video_2026-12-01_10-45-00.mp4')), null, 'could be either');
  assert.equal(pick(v(own), [], [own]), null, 'belongs to another print');
});

const print = async (sim, { name = 'plate', during = async () => {}, file } = {}) => {
  const base = { ...sim.base(file), subtask_name: name };
  await sim.send({ gcode_state: 'IDLE', layer_num: 0 }, 20);
  await sim.send({ gcode_state: 'PREPARE', ...base }, 20);
  await sim.send({ gcode_state: 'RUNNING', ...base, layer_num: 1, total_layer_num: 2 }, 250);
  await during();
  await sim.send({ gcode_state: 'FINISH', ...base, layer_num: 2, total_layer_num: 2 }, 50);
  const row = (await sim.archives()).at(-1);
  // Prints here last milliseconds; give this one a real length.
  await sim.dbm.runQuery('UPDATE archives SET duration_seconds = 60 WHERE id = ?', [row.id]);
  return row.id;
};
const get = (sim, id) => sim.dbm.getQuery('SELECT * FROM archives WHERE id = ?', [id]);

test('prints started on the printer', async (t) => {
  const sim = await createSim();
  const zone = { body: { timeZone: 'UTC' } };

  await t.test('a video kept in internal storage leaves the print without one', async () => {
    card = { [stamp(Date.now() - 86400000)]: Buffer.from('yesterday') };
    const id = await print(sim);
    await sleep(400);
    assert.equal((await get(sim, id)).timelapse_path, null);
  });

  await t.test('waits until the printer has finished writing the video', async () => {
    const own = stamp(Date.now());
    const id = await print(sim, { during: async () => { card[own] = { text: 'hal', size: 4 }; } });
    await sleep(40);
    assert.equal((await get(sim, id)).timelapse_path, null);
    card[own] = Buffer.from('mine');
    await sleep(400);
    const row = await get(sim, id);
    assert.equal(row.timelapse_file, own);
    assert.equal(mediaText(row.timelapse_path), 'mine');
  });

  await t.test('an unreadable card at the start means no guess at the end', async () => {
    cardError = new Error('connection reset');
    const id = await print(sim, { during: async () => { cardError = null; card[stamp(Date.now() + 1000)] = Buffer.from('?'); } });
    await sleep(400);
    assert.equal((await get(sim, id)).timelapse_path, null);
  });

  await t.test('borrows the picture from the last print of the same plate', async () => {
    fs.mkdirSync(path.join(dataDir, 'media'), { recursive: true });
    for (const plate of [1, 2]) {
      fs.writeFileSync(path.join(dataDir, 'media', `p${plate}.png`), `plate ${plate}`);
      await sim.dbm.runQuery("INSERT INTO archives (printer_id, print_name, status, plate_number, thumbnail_path) VALUES (?, 'lamp', 'FINISH', ?, ?)", [sim.printer.id, plate, `/media/p${plate}.png`]);
    }
    const row = await get(sim, await print(sim, { name: 'lamp', file: '/data/Metadata/plate_1.gcode' }));
    assert.equal(mediaText(row.thumbnail_path), 'plate 1');
    assert.notEqual(row.thumbnail_path, '/media/p1.png', 'its own copy');
    assert.equal((await get(sim, await print(sim, { name: 'never printed' }))).thumbnail_path, null);
  });

  await t.test('uses the file name the printer announces', async () => {
    const { addRemote3mf, syntheticGcode } = require('./helpers/printSim');
    addRemote3mf('/Desk hook v2.gcode.3mf', syntheticGcode(5));
    await sim.send({ command: 'project_file', result: 'SUCCESS', url: 'file:///userdata/model/history/Desk hook v2.gcode.3mf' });
    const id = await print(sim, { name: 'A title that is not the file name', file: '/data/Metadata/plate_1.gcode' });
    assert.ok((await get(sim, id)).print_file_path);
    // It must not carry over to the next print.
    assert.equal((await get(sim, await print(sim, { name: 'Something else', file: '/data/Metadata/plate_1.gcode' }))).print_file_path, null);
  });

  await t.test('Find timelapses attaches moved videos and leaves the rest alone', async () => {
    await sleep(300);
    const add = async (start, path_ = null) => (await sim.dbm.runQuery("INSERT INTO archives (printer_id, print_name, status, created_at, duration_seconds, timelapse_path) VALUES (?, 'x', 'FINISH', ?, 3600, ?)", [sim.printer.id, start, path_])).lastID;
    const a = await add('2026-10-01 10:00:00');
    const b = await add('2026-10-02 10:00:00', '/media/kept.mp4');
    const c = await add('2026-10-03 10:00:00');
    card = { 'video_2026-10-01_10-06-00.mp4': Buffer.from('A'), 'video_2026-10-02_10-06-00.mp4': Buffer.from('B') };
    const sent = [];
    const call = async () => {
      const res = { status(s) { this.code = s; return this; }, json(d) { this.body = d; return this; } };
      await findTimelapsesRoute(() => ({ emit: (...e) => sent.push(e) }))(zone, res);
      return res;
    };
    assert.deepEqual((await call()).body, { videos: 2, found: 1 });
    assert.deepEqual(sent, [['timelapses_done', { added: 1, failed: 0 }]]);
    assert.equal(mediaText((await get(sim, a)).timelapse_path), 'A');
    assert.equal((await get(sim, b)).timelapse_path, '/media/kept.mp4');
    assert.equal((await get(sim, c)).timelapse_path, null);
    assert.deepEqual((await call()).body, { videos: 2, found: 0 }, 'pressing it again changes nothing');
    assert.equal(await findTimelapse(sim.printer, c, 'UTC'), null);
    cardError = Object.assign(new Error('550 No such directory'), { code: 550 });
    assert.deepEqual((await call()).body, { videos: 0, found: 0 });
    cardError = new Error('timed out');
    assert.equal((await call()).code, 502);
    cardError = null;
  });
  sim.stop();
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
