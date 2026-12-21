const { db, getQuery } = require('./database');
const { FILE_COOKIE, readSession, readCookie, bearerToken } = require('./session');

const hasUsers = async () => (await getQuery('SELECT COUNT(*) as count FROM users')).count > 0;

// Pages load these straight from a link or an image, which can't send a login header.
const isFileRequest = (req) => ['GET', 'HEAD'].includes(req.method)
  && (req.baseUrl === '/media' || /^\/api\/(archives\/\d+\/file|export\/csv)$/.test(req.baseUrl + req.path));

// Middleware to protect routes
const authenticateToken = async (req, res, next) => {
  try {
    if (!(await hasUsers())) return res.status(403).json({ error: 'Setup Required', setupRequired: true });
    const session = await readSession(bearerToken(req))
      || (isFileRequest(req) ? await readSession(readCookie(req, FILE_COOKIE), 'files') : null);
    if (!session) return res.status(401).json({ error: 'Please sign in again.' });
    req.user = session.user;
  } catch (err) {
    console.error('[AUTH]', err.message);
    return res.status(500).json({ error: 'Authentication error' });
  }
  return next();
};

// Same check for live updates.
const authenticateSocket = async (socket, next) => {
  try {
    const session = await readSession(socket.handshake.auth?.token);
    if (!session) return next(new Error('Authentication error: Please sign in again'));
    socket.join(`user:${session.user.id}`);
  } catch {
    return next(new Error('Authentication error'));
  }
  return next();
};

// OpenID Connect Logic
const initOidcClient = async (redirectUri) => {
  try {
    const { Issuer } = require('openid-client');
    const getSetting = (key) => new Promise((resolve) => db.get("SELECT value FROM settings WHERE key = ?", [key], (e, r) => resolve(r ? r.value : null)));
    
    const issuerUrl = await getSetting('oidc_issuer');
    const clientId = await getSetting('oidc_client_id');
    const clientSecret = await getSetting('oidc_client_secret');

    if (!issuerUrl || !clientId || !clientSecret) return null;

    const issuer = await Issuer.discover(issuerUrl);
    const client = new issuer.Client({
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uris: [redirectUri || 'http://localhost:3000/api/auth/oidc/callback'],
      response_types: ['code'],
    });

    return client;
  } catch (err) {
    console.error('Failed to initialize OIDC Client:', err.message);
    return null;
  }
};

module.exports = {
  authenticateToken,
  authenticateSocket,
  hasUsers,
  initOidcClient
};
