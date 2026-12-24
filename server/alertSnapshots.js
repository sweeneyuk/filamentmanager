// Camera pictures for alerts. A phone loads the picture without a login, so each one has its own
// long random address, and is only kept in memory for as long as an alert can still be delivered.
const crypto = require('crypto');

const WAIT_MS = 15000; // the alert goes out without a picture after this long
const KEEP_MS = 6 * 60 * 60 * 1000; // as long as the push services hold an alert for a phone that is off
const KEEP_COUNT = 30;

function createSnapshots({ takePicture, waitMs = WAIT_MS, now = Date.now }) {
  const kept = new Map(); // token -> { image, until }, oldest first

  /** Takes a picture and resolves to its address, or null when the camera doesn't answer in time. */
  async function take(printer) {
    if (!printer?.ip || !printer.access_code) return null;
    let timer;
    try {
      const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); });
      const image = await Promise.race([takePicture(printer), late]);
      if (!image) return null;
      const token = crypto.randomBytes(32).toString('base64url');
      kept.set(token, { image, until: now() + KEEP_MS });
      while (kept.size > KEEP_COUNT) kept.delete(kept.keys().next().value);
      return `/api/push/snapshot?token=${token}`;
    } catch (err) {
      console.error('[ALERTS] No picture for the alert:', err.message);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function read(token) {
    for (const [key, { until }] of kept) if (until <= now()) kept.delete(key);
    return kept.get(token)?.image || null;
  }

  return { take, read };
}

module.exports = { createSnapshots };
