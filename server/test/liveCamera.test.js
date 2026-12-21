const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const EventEmitter = require('events');
const { createLiveCamera, jpegSplitter, ffmpegArgs } = require('../liveCamera');

const printer = { id: 1, ip: '192.168.1.50', access_code: 'SECRET' };
const jpeg = (n) => Buffer.from([0xff, 0xd8, n, 0xff, 0xd9]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stands in for ffmpeg.
function fakes() {
  const children = [];
  const start = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false });
    child.kill = () => { child.killed = true; };
    children.push(child);
    return child;
  };
  return { children, start };
}

test('splits images however the data arrives', () => {
  const split = jpegSplitter();
  const all = Buffer.concat([jpeg(1), jpeg(2), jpeg(3)]);
  assert.deepEqual(split(all.subarray(0, 6)), [jpeg(1)]);
  assert.deepEqual(split(all.subarray(6, 7)), []);
  assert.deepEqual(split(all.subarray(7)), [jpeg(2), jpeg(3)]);
});

test('viewers share one feed and each frame is given once', async () => {
  const { children, start } = fakes();
  const live = createLiveCamera({ start });
  const both = Promise.all([live.nextFrame(printer), live.nextFrame(printer)]);
  children[0].stdout.emit('data', jpeg(1));
  assert.deepEqual(await both, [{ number: 1, image: jpeg(1) }, { number: 1, image: jpeg(1) }]);
  assert.equal(children.length, 1);
  assert.deepEqual(live.currentImage(1), jpeg(1));
  const next = live.nextFrame(printer, 1);
  children[0].stdout.emit('data', jpeg(2));
  assert.equal((await next).number, 2);
  live.stop(1);
});

test('stops when nobody is watching, and starts again when asked', async () => {
  const { children, start } = fakes();
  const live = createLiveCamera({ start, idleMs: 20 });
  const first = live.nextFrame(printer);
  children[0].stdout.emit('data', jpeg(1));
  await first;
  assert.equal(children[0].killed, false);
  await sleep(40);
  assert.equal(children[0].killed, true);
  assert.equal(live.currentImage(1), null);
  const again = live.nextFrame(printer, 1);
  assert.equal(children.length, 2);
  children[1].stdout.emit('data', jpeg(3));
  children[1].stdout.emit('data', jpeg(4));
  assert.ok((await again).image);
  live.stop(1);
});

test('gives a reason when the camera fails or stays silent, without logging the access code', async () => {
  const { children, start } = fakes();
  const live = createLiveCamera({ start, frameWaitMs: 20 });
  const logged = [];
  const error = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  const failed = live.nextFrame(printer);
  children[0].stderr.emit('data', 'rtsps://bblp:SECRET@192.168.1.50 refused');
  children[0].emit('close', 1);
  assert.match((await failed).error, /Can't reach the camera/);
  console.error = error;
  assert.doesNotMatch(logged.join(), /SECRET/);
  assert.match(logged.join(), /refused/);
  assert.match((await live.nextFrame(printer)).error, /isn't sending a picture/);
  assert.equal(children[1].killed, true);
});

// Runs real ffmpeg with the real output options, reading a test pattern instead of a printer.
const hasFfmpeg = require('node:child_process').spawnSync('ffmpeg', ['-version']).status === 0;
test('the ffmpeg options produce a stream of pictures', { skip: !hasFfmpeg }, async () => {
  const args = ffmpegArgs(printer);
  const output = args.slice(args.indexOf('-an'));
  const live = createLiveCamera({ start: () => spawn('ffmpeg', ['-nostdin', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=15', ...output]) });
  const one = await live.nextFrame(printer);
  const two = await live.nextFrame(printer, one.number);
  live.stop(1);
  assert.ok(one.image?.length > 1000, one.error);
  assert.ok(two.number > one.number);
  // Height and width follow the JPEG's frame header (SOF0).
  const sof = one.image.indexOf(Buffer.from([0xff, 0xc0]));
  assert.deepEqual([one.image.readUInt16BE(sof + 7), one.image.readUInt16BE(sof + 5)], [1280, 720]);
});

test('a page can reopen the camera while its first request is still waiting', async () => {
  const { EventEmitter } = require('node:events');
  const { serveCamera } = require('../liveCamera');
  const socket = new EventEmitter();
  const waiting = [];
  const live = { nextFrame: () => new Promise((resolve) => waiting.push(resolve)) };
  serveCamera(socket, live, async (id) => (id === 1 ? { id, ip: '10.0.0.2', access_code: 'x' } : undefined));
  const ask = (printer_id) => new Promise((resolve) => socket.emit('camera_frame', { printer_id, after: 0 }, resolve));

  const first = ask(1);
  const second = ask(1);
  await new Promise(setImmediate);
  assert.equal(waiting.length, 2);
  waiting.forEach((send) => send({ number: 1, image: Buffer.from('x') }));
  assert.equal((await first).number, 1);
  assert.equal((await second).number, 1);
  assert.match((await ask(2)).error, /IP address and access code/);
});
