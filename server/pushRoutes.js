const express = require('express');
const { runQuery, getQuery } = require('./database');
const { getKeys, isPushEndpoint, sendTo, devicesOf, withPicture, isOn, readSnapshot } = require('./push');

const router = express.Router();
const isKey = (v) => typeof v === 'string' && /^[\w-]{10,200}={0,2}$/.test(v);

// The key a browser needs to subscribe, and this user's devices.
router.get('/', async (req, res) => {
  const [{ publicKey }, devices] = await Promise.all([getKeys(), devicesOf(req.user.id)]);
  res.json({ publicKey, devices: devices.map(({ id, name, endpoint, created_at }) => ({ id, name, endpoint, created_at })) });
});

router.post('/devices', async (req, res) => {
  const { subscription, name } = req.body || {};
  const { endpoint, keys } = subscription || {};
  if (!isPushEndpoint(endpoint) || !isKey(keys?.p256dh) || !isKey(keys?.auth)) {
    return res.status(400).json({ error: "This browser's alert service isn't supported." });
  }
  await runQuery(`
    INSERT INTO push_devices (user_id, endpoint, p256dh, auth, name) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, name = excluded.name
  `, [req.user.id, endpoint, keys.p256dh, keys.auth, String(name || 'Unnamed device').slice(0, 60)]);
  return res.json({ success: true });
});

router.delete('/devices/:id', async (req, res) => {
  await runQuery('DELETE FROM push_devices WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  res.json({ success: true });
});

// Sent with a picture from the first printer, so the picture can be tried out too.
router.post('/test', async (req, res) => {
  const devices = await devicesOf(req.user.id);
  const printer = await getQuery("SELECT * FROM printers WHERE ip <> '' AND access_code <> '' ORDER BY id LIMIT 1");
  const message = await withPicture({ title: 'Test alert', body: 'Alerts from Filament Manager are working.', url: '/', tag: 'test' }, devices.length ? printer : null);
  const sent = await sendTo(devices, message);
  res.json({ sent, total: devices.length, pictureMissing: Boolean(devices.length && printer && !message.image && await isOn('alert_snapshot')) });
});

// Reached by a phone showing an alert, which has no login to send. The address itself is the secret.
const openRouter = express.Router();
openRouter.get('/snapshot', (req, res) => {
  const image = typeof req.query.token === 'string' ? readSnapshot(req.query.token) : null;
  if (!image) return res.status(404).json({ error: 'That picture is no longer available.' });
  return res.set('Cache-Control', 'private, no-store').type('jpeg').send(image);
});

module.exports = { router, openRouter };
