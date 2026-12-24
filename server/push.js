// Alerts sent to phones and computers through the browser's own push service (Web Push).
const webpush = require('web-push');
const { getQuery, allQuery, runQuery } = require('./database');
const { createSnapshots } = require('./alertSnapshots');
const { takePicture } = require('./camera');

const snapshots = createSnapshots({ takePicture });

// Alert type -> its on/off setting. An alert is on until it is switched off.
const ALERT_SETTINGS = {
  spool_short: 'alert_spool_short',
  runout: 'alert_runout',
  paused: 'alert_paused',
  failed: 'alert_failed',
  finished: 'alert_finished',
  backup: 'alert_backup',
};

// The server only ever posts to the browser makers' push services, never to an address a page made up.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];

function isPushEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && PUSH_HOSTS.some((h) => h.test(url.hostname));
  } catch {
    return false;
  }
}

const readKeys = async () => {
  const rows = await allQuery("SELECT key, value FROM settings WHERE key IN ('vapid_public_key', 'vapid_secret_key')");
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return saved.vapid_public_key && saved.vapid_secret_key
    ? { publicKey: saved.vapid_public_key, privateKey: saved.vapid_secret_key }
    : null;
};

// The keys that identify this server to the push services, made on first use.
let creating = null;
async function getKeys() {
  const saved = await readKeys();
  if (saved) return saved;
  creating ||= (async () => {
    const made = webpush.generateVAPIDKeys();
    await runQuery("INSERT OR REPLACE INTO settings (key, value) VALUES ('vapid_public_key', ?), ('vapid_secret_key', ?)",
      [made.publicKey, made.privateKey]);
    return made;
  })().finally(() => { creating = null; });
  return creating;
}

const contact = () => {
  const domain = process.env.DOMAIN;
  if (!domain) return 'https://github.com/sweeneyuk/filamentmanager';
  return domain.startsWith('https://') ? domain : `https://${domain.replace(/^http:\/\//, '')}`;
};

/** Sends { title, body, url, tag, image } to devices. Returns how many push services accepted it. */
async function sendTo(devices, message) {
  if (!devices.length) return 0;
  const vapidDetails = { subject: contact(), ...(await getKeys()) };
  const results = await Promise.all(devices.map(async (d) => {
    try {
      await webpush.sendNotification(
        { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
        JSON.stringify(message),
        { vapidDetails, TTL: 6 * 60 * 60, urgency: 'high', timeout: 10000 },
      );
      return true;
    } catch (err) {
      // The browser was uninstalled, or alerts were blocked there.
      if (err.statusCode === 404 || err.statusCode === 410) {
        await runQuery('DELETE FROM push_devices WHERE id = ?', [d.id]);
        console.log(`[PUSH] Removed ${d.name}: it no longer accepts alerts.`);
      } else {
        console.error(`[PUSH] Alert to ${d.name} failed:`, err.statusCode || err.message);
      }
      return false;
    }
  }));
  return results.filter(Boolean).length;
}

const isOn = async (setting) => (await getQuery('SELECT value FROM settings WHERE key = ?', [setting]))?.value !== 'false';

/** The message with a picture from the printer's camera, when pictures are on and the camera answers. */
async function withPicture(message, printer) {
  const image = printer && await isOn('alert_snapshot') ? await snapshots.take(printer) : null;
  return image ? { ...message, image } : message;
}

/** Sends one kind of alert to every device, unless it is switched off. Never throws. */
async function sendAlert(type, message, { printer } = {}) {
  try {
    if (!await isOn(ALERT_SETTINGS[type])) return 0;
    const devices = await allQuery('SELECT * FROM push_devices');
    if (!devices.length) return 0;
    return await sendTo(devices, await withPicture(message, printer));
  } catch (err) {
    console.error('[PUSH] Alert failed:', err.message);
    return 0;
  }
}

const devicesOf = (userId) => allQuery('SELECT * FROM push_devices WHERE user_id = ? ORDER BY id', [userId]);
const removeDevicesOf = (userId) => runQuery('DELETE FROM push_devices WHERE user_id = ?', [userId]);

module.exports = { ALERT_SETTINGS, isPushEndpoint, getKeys, sendTo, sendAlert, withPicture, isOn, readSnapshot: snapshots.read, devicesOf, removeDevicesOf };
