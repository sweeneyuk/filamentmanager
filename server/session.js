// Login sessions: signed tokens that can be cancelled, plus the cookie that lets
// <img>, <video> and download links load without putting the login in the address.
const jwt = require('jsonwebtoken');
const { getQuery, runQuery } = require('./database');
const { getJwtSecret } = require('./jwtSecret');

const SESSION_DAYS = 30;
const RENEW_AFTER_SECONDS = 24 * 60 * 60;
const FILE_COOKIE = 'fm_files';

async function sign(user, use) {
  const claims = { id: user.id, username: user.username, is_admin: user.is_admin, tv: user.token_version || 0, use };
  return jwt.sign(claims, await getJwtSecret(), { algorithm: 'HS256', expiresIn: `${SESSION_DAYS}d` });
}

// Creates a login for a users row and sets the file cookie. Returns the login token.
async function startSession(req, res, user) {
  res.cookie(FILE_COOKIE, await sign(user, 'files'), {
    httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
  });
  return sign(user, 'login');
}

const clearFileCookie = (res) => res.clearCookie(FILE_COOKIE, { path: '/' });

// Resolves to { user, renew } for a valid token of this kind, or null. The user must still
// exist, and must not have signed out everywhere since the token was made.
async function readSession(token, use = 'login') {
  if (!token) return null;
  const secret = await getJwtSecret();
  let claims;
  try {
    claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
  if (claims.use !== use) return null;
  const user = await getQuery('SELECT id, username, is_admin, token_version FROM users WHERE id = ?', [claims.id]);
  if (!user || (user.token_version || 0) !== claims.tv) return null;
  return { user, renew: Date.now() / 1000 - claims.iat > RENEW_AFTER_SECONDS };
}

const endAllSessions = (userId) => runQuery('UPDATE users SET token_version = COALESCE(token_version, 0) + 1 WHERE id = ?', [userId]);

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) {
      try { return decodeURIComponent(part.slice(eq + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

const bearerToken = (req) => {
  const [scheme, token] = String(req.headers.authorization || '').split(' ');
  return scheme.toLowerCase() === 'bearer' ? token : undefined;
};

module.exports = { SESSION_DAYS, FILE_COOKIE, startSession, clearFileCookie, readSession, endAllSessions, readCookie, bearerToken };
