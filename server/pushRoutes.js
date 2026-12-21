const express = require('express');
const { runQuery } = require('./database');
const { getKeys, isPushEndpoint, sendTo, devicesOf } = require('./push');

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

router.post('/test', async (req, res) => {
  const devices = await devicesOf(req.user.id);
  const sent = await sendTo(devices, { title: 'Test alert', body: 'Alerts from Filament Manager are working.', url: '/', tag: 'test' });
  res.json({ sent, total: devices.length });
});

module.exports = router;
