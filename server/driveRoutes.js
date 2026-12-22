// Connecting Google Drive. The sign-in happens on Google's own page, which sends the browser back here.
const crypto = require('crypto');
const express = require('express');
const { ownAddress } = require('./security');
const { readCookie } = require('./session');

const COOKIE = 'fm_drive';
const BASE = '/api/google-drive';
const CALLBACK = `${BASE}/callback`;
const TIME_ALLOWED = 10 * 60 * 1000;
const DONE = '/settings?tab=backups';

function createDriveRoutes({ drive, driveCopy }) {
  const open = express.Router(); // reached by the browser coming back from Google, so without a login header
  const router = express.Router();
  // Kept here and not only in the browser: otherwise anyone could finish a sign-in they made up
  // themselves and have the backups sent to their own Google account.
  let pending = null;
  let signInError = null;

  open.get('/callback', async (req, res) => {
    const started = pending;
    const state = String(req.query.state || '');
    const matches = started && Date.now() < started.until && state === started.state && readCookie(req, COOKIE) === started.browser;
    if (!matches) return res.redirect(DONE);
    pending = null;
    res.clearCookie(COOKIE, { path: BASE });
    try {
      if (!req.query.code) {
        signInError = 'The Google sign-in was cancelled.';
      } else {
        await drive.finishSignIn({ code: String(req.query.code), redirectUri: started.redirectUri, verifier: started.verifier });
        signInError = null;
        driveCopy.check(); // the first copy starts straight away
      }
    } catch (err) {
      console.error('[GOOGLE DRIVE] Sign-in failed:', err.response?.data?.error || err.message);
      signInError = err.friendly ? err.message : 'Google did not accept the sign-in. Check the client ID and secret, then try again.';
    }
    return res.redirect(DONE);
  });

  router.get('/', async (req, res) => {
    res.json({ ...await driveCopy.status(), signInError, hasClient: await drive.hasClient(), redirectUri: ownAddress(req, CALLBACK) });
  });

  router.post('/connect', async (req, res) => {
    const text = (v) => (typeof v === 'string' ? v.trim() : '');
    const [clientId, clientSecret] = [text(req.body?.client_id), text(req.body?.client_secret)];
    if (clientId && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      return res.status(400).json({ error: 'That client ID is not right. It ends in .apps.googleusercontent.com.' });
    }
    if (Boolean(clientId) !== Boolean(clientSecret) || (!clientId && !await drive.hasClient())) {
      return res.status(400).json({ error: 'Enter both the client ID and the client secret.' });
    }
    const random = () => crypto.randomBytes(32).toString('base64url');
    pending = { state: random(), browser: random(), verifier: random(), redirectUri: ownAddress(req, CALLBACK), until: Date.now() + TIME_ALLOWED };
    signInError = null;
    res.cookie(COOKIE, pending.browser, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: BASE, maxAge: TIME_ALLOWED });
    return res.json({ url: await drive.startSignIn({ clientId, clientSecret, ...pending }) });
  });

  router.post('/disconnect', async (req, res) => {
    if (driveCopy.isBusy()) return res.status(409).json({ error: 'Wait for the copy to finish first.' });
    await drive.signOut();
    driveCopy.reset();
    return res.json({ success: true });
  });

  return { open, router };
}

module.exports = { createDriveRoutes };
