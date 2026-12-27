// Finds which timelapse on the printer's card belongs to which print. A video is only
// attached when there is evidence for it; "the newest one" is not evidence, because a
// timelapse kept in the printer's internal storage never reaches the card.
//
// Two kinds of evidence:
// - straight after a print: the one video that was not on the card when the print started;
// - later (the Find timelapses button): the local time in the video's name falls inside the print.
const fs = require('fs');
const path = require('path');
const { runQuery, getQuery, allQuery } = require('./database');
const { connectFtp } = require('./ftp');
const { broadcastArchiveUpdated } = require('./broadcast');

const FOLDER = '/timelapse';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// The printer may stamp a video a little before we see the print start, or after it ends.
const BEFORE = 2 * MINUTE;
const AFTER = 10 * MINUTE;

const mediaDir = () => {
  const dir = path.join(process.env.FM_DATA_DIR || path.join(__dirname, 'data'), 'media');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

/** The clock time in a name like video_2026-12-27_10-04-31.mp4, as if it were UTC; null if there is none. */
function clockTime(name) {
  const m = String(name).match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

const zoneOffset = (at, timeZone) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(at).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - at;
};

/** Turns a clock time in a zone into a real time. */
function fromZone(clock, timeZone) {
  const first = clock - zoneOffset(clock, timeZone);
  return clock - zoneOffset(first, timeZone);
}

function validZone(timeZone) {
  try {
    if (timeZone) return new Intl.DateTimeFormat('en-GB', { timeZone }).resolvedOptions().timeZone;
  } catch { /* not a zone */ }
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** When a print ran, in milliseconds; null if its times were not recorded. One still printing runs until now. */
function printSpan(arch) {
  const start = Date.parse(`${String(arch.created_at).replace(' ', 'T')}Z`);
  const seconds = Number(arch.duration_seconds);
  if (Number.isFinite(start) && arch.status === 'In Progress') return { start, end: Math.max(start, Date.now()) };
  return Number.isFinite(start) && seconds > 0 ? { start, end: start + seconds * 1000 } : null;
}

/**
 * Pairs videos with the prints they were recorded during. A printer does one print at a time, so a
 * time inside a print settles it; just outside, only when a single print is that close.
 * `archives` must hold every print of the printer, so a video is never given to a neighbour.
 */
function matchByTime(videos, archives, timeZone) {
  const spans = archives.map((arch) => ({ arch, span: printSpan(arch) })).filter((x) => x.span);
  const pairs = [];
  const taken = new Set();
  for (const video of [...videos].sort((a, b) => a.name.localeCompare(b.name))) {
    const clock = clockTime(video.name);
    if (clock === null) continue;
    const at = fromZone(clock, timeZone);
    const inside = spans.filter(({ span }) => at >= span.start && at <= span.end);
    const near = inside.length ? inside : spans.filter(({ span }) => at >= span.start - BEFORE && at <= span.end + AFTER);
    if (near.length !== 1 || taken.has(near[0].arch.id)) continue;
    taken.add(near[0].arch.id);
    pairs.push({ video, archive: near[0].arch });
  }
  return pairs;
}

/** The single new video a print left on the card, or null when there is none or it could be any of several. */
function pickNewVideo(videos, before, claimed, arch) {
  const span = printSpan(arch);
  const fresh = videos.filter((v) => {
    if (before.includes(v.name) || claimed.has(v.name)) return false;
    const clock = clockTime(v.name);
    // The printer's time zone is unknown here, but no zone is further than 14 hours out.
    // This leaves out old videos copied to the card during the print.
    return clock === null || !span || (clock >= span.start - 14 * HOUR && clock <= span.end + 14 * HOUR);
  }).sort((a, b) => a.name.localeCompare(b.name));
  if (fresh.length === 0) return null;
  const sameMoment = fresh.every((v) => clockTime(v.name) !== null && clockTime(v.name) === clockTime(fresh[0].name));
  return fresh.length === 1 || sameMoment ? fresh[0] : null;
}

/** Videos on the card. A missing folder means none; any other failure is thrown. */
async function listVideos(client) {
  try {
    return (await client.list(FOLDER)).filter((f) => /\.mp4$/i.test(f.name)).map((f) => ({ name: f.name, size: f.size }));
  } catch (err) {
    if (err.code === 550 || /\b550\b/.test(err.message)) return [];
    throw err;
  }
}

async function withPrinter(printer, work) {
  const client = await connectFtp(printer);
  try { return await work(client); } finally { client.close(); }
}

/** Notes which videos are on the card as a print starts, so its own can be told apart afterwards. */
async function rememberVideos(printer, archiveId) {
  try {
    const names = (await withPrinter(printer, listVideos)).map((v) => v.name);
    await runQuery('UPDATE archives SET timelapse_before = ? WHERE id = ?', [JSON.stringify(names), archiveId]);
  } catch (err) {
    console.log(`[Timelapse] Could not read the card as print ${archiveId} started: ${err.message}`);
  }
}

/** Downloads a video and attaches it. Null if it is still being written or the print has gone or has one already. */
async function attachVideo(client, video, archiveId) {
  const name = `${archiveId}_timelapse_${Date.now()}.mp4`;
  const localPath = path.join(mediaDir(), name);
  const discard = () => fs.rmSync(localPath, { force: true });
  try {
    await client.downloadTo(localPath, `${FOLDER}/${video.name}`);
  } catch (err) {
    discard();
    throw err;
  }
  const { size } = fs.statSync(localPath);
  if (!size || (video.size && size !== video.size)) {
    discard();
    return null;
  }
  const timelapsePath = `/media/${name}`;
  const saved = await runQuery(
    'UPDATE archives SET timelapse_path = ?, timelapse_file = ?, timelapse_before = NULL WHERE id = ? AND timelapse_path IS NULL',
    [timelapsePath, video.name, archiveId],
  );
  if (saved.changes !== 1) {
    discard();
    return null;
  }
  console.log(`[Timelapse] Attached ${video.name} to print ${archiveId}`);
  broadcastArchiveUpdated(archiveId);
  return { timelapsePath, localPath };
}

const claimedNames = async (printerId) => new Set((await allQuery(
  'SELECT timelapse_file FROM archives WHERE printer_id = ? AND timelapse_path IS NOT NULL AND timelapse_file IS NOT NULL', [printerId],
)).map((r) => r.timelapse_file));

// Long prints take the printer several minutes to turn into a video.
const RETRY_WAITS = () => (process.env.FM_TIMELAPSE_WAITS_MS || '60000,120000,300000,600000').split(',').map(Number);
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

/** After a print: waits for its video to appear on the card. Null when none does. */
async function waitForTimelapse(printer, archiveId) {
  for (const wait of RETRY_WAITS()) {
    await pause(wait);
    const arch = await getQuery('SELECT * FROM archives WHERE id = ?', [archiveId]);
    if (!arch || arch.timelapse_path) return null;
    if (!arch.timelapse_before) {
      console.log(`[Timelapse] The card was not read when print ${archiveId} started, so its video can't be told apart.`);
      return null;
    }
    // Once a later print has finished, a new video may be that print's.
    const later = await getQuery("SELECT id FROM archives WHERE printer_id = ? AND id > ? AND status != 'In Progress' LIMIT 1", [printer.id, archiveId]);
    if (later) return null;
    try {
      const attached = await withPrinter(printer, async (client) => {
        const video = pickNewVideo(await listVideos(client), JSON.parse(arch.timelapse_before), await claimedNames(printer.id), arch);
        return video ? attachVideo(client, video, archiveId) : null;
      });
      if (attached) return attached;
    } catch (err) {
      console.log(`[Timelapse] Looking for print ${archiveId}'s video failed: ${err.message}`);
    }
  }
  console.log(`[Timelapse] No video for print ${archiveId} on the card.`);
  return null;
}

/** Videos on the card that belong to prints without one. */
async function findMissing(client, printerId, timeZone) {
  const videos = await listVideos(client);
  const claimed = await claimedNames(printerId);
  const archives = await allQuery('SELECT id, status, created_at, duration_seconds, timelapse_path FROM archives WHERE printer_id = ?', [printerId]);
  const pairs = matchByTime(videos.filter((v) => !claimed.has(v.name)), archives, validZone(timeZone));
  return { videos, pairs: pairs.filter(({ archive }) => !archive.timelapse_path && archive.status !== 'In Progress') };
}

/** Looks for one print's video. Null when it is not on the card. */
const findTimelapse = (printer, archiveId, timeZone) => withPrinter(printer, async (client) => {
  const { pairs } = await findMissing(client, printer.id, timeZone);
  const pair = pairs.find(({ archive }) => archive.id === archiveId);
  return pair ? attachVideo(client, pair.video, archiveId) : null;
});

let searching = false;

/**
 * POST /api/archives/find-timelapses { timeZone }: answers with how many were found, then downloads
 * them and emits "timelapses_done" { added, failed }.
 */
function findTimelapsesRoute(getIo) {
  return async (req, res) => {
    if (searching) return res.status(409).json({ error: 'Already looking for timelapses. New ones appear here as they download.' });
    searching = true;
    const jobs = [];
    try {
      const printers = await allQuery('SELECT * FROM printers');
      if (printers.length === 0) return res.status(400).json({ error: 'No printer is set up.' });
      let videos = 0;
      let unread = 0;
      for (const printer of printers) {
        try {
          const found = await withPrinter(printer, (client) => findMissing(client, printer.id, req.body?.timeZone));
          videos += found.videos.length;
          jobs.push(...found.pairs.map((pair) => ({ printer, ...pair })));
        } catch (err) {
          unread++;
          console.log(`[Timelapse] Could not read printer ${printer.id}'s card: ${err.message}`);
        }
      }
      if (unread === printers.length) return res.status(502).json({ error: "Could not read the printer's memory card. Check that the printer is on and the card is in." });
      res.json({ videos, found: jobs.length });
      if (jobs.length === 0) return undefined;

      let added = 0;
      for (const { printer, video, archive } of jobs) {
        try {
          if (await withPrinter(printer, (client) => attachVideo(client, video, archive.id))) added++;
        } catch (err) {
          console.log(`[Timelapse] Downloading ${video.name} failed: ${err.message}`);
        }
      }
      getIo()?.emit('timelapses_done', { added, failed: jobs.length - added });
      return undefined;
    } catch (err) {
      console.error('[Timelapse] Search failed:', err.message);
      if (!res.headersSent) res.status(500).json({ error: err.message });
      return undefined;
    } finally {
      searching = false;
    }
  };
}

module.exports = { clockTime, fromZone, matchByTime, pickNewVideo, rememberVideos, waitForTimelapse, findTimelapse, findTimelapsesRoute };
