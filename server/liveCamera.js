// Live picture from a printer's camera, sent over the app's own live connection.
//
// A viewer asks for one frame at a time, so a slow phone simply gets fewer of them and nothing queues
// up. One ffmpeg per printer runs while somebody is asking, and stops shortly after they stop.
const { spawn } = require('child_process');
const { getQuery } = require('./database');

const FRAMES_PER_SECOND = 4;
const IDLE_MS = 8000; // no requests for this long means nobody is watching
const FRAME_WAIT_MS = 20000; // the printer can take several seconds to start sending
// Closing and reopening the pop-up while the printer is slow leaves the earlier request waiting.
const MAX_WAITING_PER_PAGE = 5;
const MAX_BUFFER = 8 * 1024 * 1024;

const START = Buffer.from([0xff, 0xd8]);
const END = Buffer.from([0xff, 0xd9]);

/** Splits a stream of JPEGs. Returns a function that takes a chunk and gives back the finished images. */
function jpegSplitter() {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const images = [];
    for (;;) {
      const start = buffer.indexOf(START);
      const end = start === -1 ? -1 : buffer.indexOf(END, start + 2);
      if (end === -1) break;
      images.push(buffer.subarray(start, end + 2));
      buffer = buffer.subarray(end + 2);
    }
    if (buffer.length > MAX_BUFFER) buffer = Buffer.alloc(0);
    return images;
  };
}

const ffmpegArgs = (printer) => [
  '-nostdin', '-loglevel', 'error',
  '-tls_verify', '0', '-rtsp_transport', 'tcp',
  '-i', `rtsps://bblp:${printer.access_code}@${printer.ip}:322/streaming/live/1`,
  '-an', '-vf', `fps=${FRAMES_PER_SECOND},scale=w=min(1280\\,iw):h=-2`,
  '-c:v', 'mjpeg', '-q:v', '6', '-f', 'image2pipe', 'pipe:1',
];

function createLiveCamera({ start = (printer) => spawn('ffmpeg', ffmpegArgs(printer)), idleMs = IDLE_MS, frameWaitMs = FRAME_WAIT_MS } = {}) {
  const feeds = new Map(); // printer id -> feed

  const stop = (id, error = 'The camera stopped.') => {
    const feed = feeds.get(id);
    if (!feed) return;
    feeds.delete(id);
    clearTimeout(feed.idleTimer);
    feed.child.kill('SIGKILL');
    for (const waiting of feed.waiting) waiting({ error });
  };

  const open = (printer) => {
    const child = start(printer);
    const feed = { child, number: 0, image: null, waiting: new Set(), idleTimer: null };
    feeds.set(printer.id, feed);
    const ended = (why) => {
      if (feeds.get(printer.id) !== feed) return;
      // ffmpeg repeats the address in its errors, and that has the access code in it.
      if (why) console.error(`[CAMERA] Printer ${printer.id}:`, why.split(String(printer.access_code)).join('***').trim().slice(0, 300));
      stop(printer.id, "Can't reach the camera. Check the printer is on and shares its camera on your network.");
    };
    const split = jpegSplitter();
    let errors = '';
    child.stdout.on('data', (chunk) => {
      const image = split(chunk).pop();
      if (!image) return;
      feed.number += 1;
      feed.image = image;
      const waiting = [...feed.waiting];
      feed.waiting.clear();
      waiting.forEach((send) => send({ number: feed.number, image }));
    });
    child.stderr.on('data', (d) => { errors = (errors + d).slice(-2000); });
    child.on('error', (err) => ended(err.message));
    child.on('close', () => ended(errors || 'ffmpeg ended'));
    return feed;
  };

  /** Resolves to the first frame newer than `after`, as { number, image }, or { error }. */
  const nextFrame = (printer, after = 0) => new Promise((resolve) => {
    const feed = feeds.get(printer.id) || open(printer);
    clearTimeout(feed.idleTimer);
    const done = (result) => {
      clearTimeout(timer);
      feed.waiting.delete(done);
      if (feeds.get(printer.id) === feed && feed.waiting.size === 0) {
        clearTimeout(feed.idleTimer);
        feed.idleTimer = setTimeout(() => stop(printer.id), idleMs);
      }
      resolve(result);
    };
    const timer = setTimeout(() => {
      done({ error: "The camera isn't sending a picture. Check the printer is on, then try again." });
      if (feeds.get(printer.id) === feed && feed.waiting.size === 0) stop(printer.id);
    }, frameWaitMs);
    // A number from an earlier run of the feed is higher than anything this run has sent.
    if (feed.image && feed.number !== after) done({ number: feed.number, image: feed.image });
    else feed.waiting.add(done);
  });

  /** The picture being watched right now, or null. */
  const currentImage = (printerId) => feeds.get(printerId)?.image || null;

  return { nextFrame, currentImage, stop };
}

const camera = createLiveCamera();
const printerById = (id) => getQuery('SELECT id, ip, access_code FROM printers WHERE id = ?', [id]);

/** Lets a signed-in page ask for frames: emit('camera_frame', { printer_id, after }, reply). */
function serveCamera(socket, live = camera, findPrinter = printerById) {
  let asking = 0;
  socket.on('camera_frame', async (request, reply) => {
    if (typeof reply !== 'function') return;
    if (asking >= MAX_WAITING_PER_PAGE) { reply({ error: 'Still waiting for the camera. Try again in a moment.' }); return; }
    asking += 1;
    try {
      const printer = await findPrinter(Number(request?.printer_id));
      if (!printer?.ip || !printer.access_code) reply({ error: 'Add the printer\'s IP address and access code in Settings first.' });
      else reply(await live.nextFrame(printer, Number(request.after) || 0));
    } catch (err) {
      console.error('[CAMERA]', err.message);
      reply({ error: 'Something went wrong with the camera.' });
    } finally {
      asking -= 1;
    }
  });
}

module.exports = { createLiveCamera, serveCamera, jpegSplitter, ffmpegArgs, currentImage: camera.currentImage, nextFrame: camera.nextFrame };
