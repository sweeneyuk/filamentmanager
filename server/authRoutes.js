const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { db } = require('./database');
const { authenticateToken, initOidcClient } = require('./auth');
const { startSession, clearFileCookie, readSession, endAllSessions, readCookie, bearerToken } = require('./session');
const { isSetupCode } = require('./setupCode');
const { removeDevicesOf } = require('./push');
const rateLimit = require('express-rate-limit');
const { generators } = require('openid-client');

// Rate limiter for local login and setup (5 failed tries per visitor per 15 minutes)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  message: { error: 'Too many login attempts, please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Helper
const runQuery = (query, params) => new Promise((resolve, reject) => db.run(query, params, function(err) { err ? reject(err) : resolve(this) }));
const getQuery = (query, params) => new Promise((resolve, reject) => db.get(query, params, (err, row) => err ? reject(err) : resolve(row)));

// Check if setup is required and if SSO is configured
router.get('/setup-check', async (req, res) => {
  try {
    const row = await getQuery("SELECT COUNT(*) as count FROM users");
    const issuerUrl = await getQuery("SELECT value FROM settings WHERE key = 'oidc_issuer'");
    const clientId = await getQuery("SELECT value FROM settings WHERE key = 'oidc_client_id'");
    
    const ssoConfigured = Boolean(issuerUrl?.value && clientId?.value);
    
    res.json({ 
      setupRequired: row.count === 0,
      ssoConfigured: ssoConfigured
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Initial Setup
router.post('/setup', authLimiter, async (req, res) => {
  const { username, password, setup_code: setupCode } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

  try {
    const row = await getQuery("SELECT COUNT(*) as count FROM users");
    if (row.count > 0) return res.status(403).json({ error: 'Setup already complete' });

    if (!isSetupCode(setupCode)) return res.status(401).json({ error: 'That setup code is not right. It is in the server log.' });

    const hash = await bcrypt.hash(password, 10);
    // One statement, so two setups at the same moment can't both succeed.
    const added = await runQuery("INSERT INTO users (username, password_hash, is_admin) SELECT ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM users)", [username, hash]);
    if (added.changes === 0) return res.status(403).json({ error: 'Setup already complete' });

    const token = await startSession(req, res, { id: added.lastID, username, is_admin: 1 });
    
    res.json({ success: true, token, user: { username, is_admin: 1 } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Local Login
router.post('/login', authLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

  try {
    const user = await getQuery("SELECT * FROM users WHERE username = ?", [username]);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const token = await startSession(req, res, user);
    
    res.json({ success: true, token, user: { username: user.username, is_admin: user.is_admin } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Verify Token. A login in regular use is renewed here, so only unused ones run out.
router.get('/verify', async (req, res) => {
  try {
    const session = await readSession(bearerToken(req));
    if (!session) return res.json({ valid: false });
    const { id, username, is_admin } = session.user;
    const token = await startSession(req, res, session.user);
    res.json({ valid: true, user: { id, username, is_admin }, ...(session.renew ? { token } : {}) });
  } catch (err) {
    res.json({ valid: false });
  }
});

router.post('/logout', (req, res) => {
  clearFileCookie(res);
  res.json({ success: true });
});

// Cancels every login this user has, on every device.
router.post('/sign-out-everywhere', authenticateToken, async (req, res) => {
  await endAllSessions(req.user.id);
  await removeDevicesOf(req.user.id);
  clearFileCookie(res);
  req.app.get('io').in(`user:${req.user.id}`).disconnectSockets(true);
  res.json({ success: true });
});

const OIDC_COOKIE = 'fm_oidc';
const OIDC_PATH = '/api/auth/oidc';
const loginError = (res, message) => res.redirect(`/login?error=${encodeURIComponent(message)}`);

const redirectUriFor = (req) => {
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${protocol}://${host}${OIDC_PATH}/callback`;
};

// OIDC Login
router.get('/oidc/login', async (req, res) => {
  try {
    const redirectUri = redirectUriFor(req);
    console.log('[OIDC] Initiating login with redirect URI:', redirectUri);
    const client = await initOidcClient(redirectUri);
    if (!client) return res.status(400).json({ error: 'OIDC not configured' });

    // One-time values, kept in this browser, that the callback must match.
    const state = generators.state();
    const nonce = generators.nonce();
    const verifier = generators.codeVerifier();
    res.cookie(OIDC_COOKIE, [state, nonce, verifier].join('.'), {
      httpOnly: true, sameSite: 'lax', secure: req.secure, path: OIDC_PATH, maxAge: 10 * 60 * 1000,
    });
    const url = client.authorizationUrl({
      scope: 'openid profile email',
      state,
      nonce,
      code_challenge: generators.codeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    res.json({ url });
  } catch (err) {
    console.error('[OIDC] Login could not start:', err);
    res.status(500).json({ error: 'Single sign-on could not start.' });
  }
});

// Finds the local account for a single sign-on identity. The first sign-in matches by
// username and ties the account to that identity; after that only the identity counts.
async function userForIdentity(claims) {
  const subject = `${claims.iss}|${claims.sub}`;
  const linked = await getQuery('SELECT * FROM users WHERE oidc_subject = ?', [subject]);
  if (linked) return linked;
  if (!claims.preferred_username) return null;
  const { changes } = await runQuery('UPDATE users SET oidc_subject = ? WHERE username = ? AND oidc_subject IS NULL', [subject, claims.preferred_username]);
  return changes ? getQuery('SELECT * FROM users WHERE oidc_subject = ?', [subject]) : null;
}

// OIDC Callback
router.get('/oidc/callback', async (req, res) => {
  try {
    const [state, nonce, verifier] = (readCookie(req, OIDC_COOKIE) || '').split('.');
    res.clearCookie(OIDC_COOKIE, { path: OIDC_PATH });
    if (!state || !nonce || !verifier) return loginError(res, 'That sign-in ran out or was started in another browser. Try again.');

    const redirectUri = redirectUriFor(req);
    console.log('[OIDC] Processing callback for redirect URI:', redirectUri);
    const client = await initOidcClient(redirectUri);
    if (!client) return loginError(res, 'Single sign-on is not set up, or its server could not be reached.');

    const checks = { state, nonce, code_verifier: verifier, response_type: 'code' };
    const tokenSet = await client.callback(redirectUri, client.callbackParams(req), checks);
    const user = await userForIdentity(tokenSet.claims());
    if (!user) return loginError(res, 'Access denied. No local account matches that single sign-on user.');
    console.log('[OIDC] Authenticated user:', user.username);

    // After the #, so the login is never sent to a server or written to a proxy's log.
    res.redirect(`/#token=${await startSession(req, res, user)}`);
  } catch (err) {
    console.error('OIDC Callback Error:', err);
    // The error text can come from the web address, so it is only ever written to the log.
    loginError(res, 'Single sign-on failed. Try again, or check the server log for the reason.');
  }
});

module.exports = router;
