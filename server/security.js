// Shared hardening helpers: response headers, proxy trust, archive limits and safe error replies.
const helmet = require('helmet');
const multer = require('multer');

const MB = 1024 * 1024;

const LIMITS = {
  backupUpload: 200 * MB,
  backupDatabase: 1024 * MB,
  sliceMetadata: 20 * MB,
  thumbnail: 20 * MB,
};

// Which proxies may tell us the visitor's address. By default any proxy on a private
// network is trusted, which covers a reverse proxy on the same host or LAN.
// TRUST_PROXY overrides it: "false", a number of hops, or addresses/subnets.
function trustProxySetting(value = process.env.TRUST_PROXY) {
  const v = (value || '').trim();
  if (!v) return 'loopback, linklocal, uniquelocal';
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return parseInt(v, 10);
  return v;
}

// The app is also opened over plain http on the LAN, so nothing here forces https.
const securityHeaders = () => helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      workerSrc: ["'self'"],
      manifestSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
    },
  },
  strictTransportSecurity: { maxAge: 15552000, includeSubDomains: false },
});

// adm-zip never inflates past an entry's declared size, so checking that size is enough.
function readEntry(entry, maxBytes) {
  if (entry.header.size > maxBytes) throw new Error(`${entry.entryName} is too large`);
  return entry.getData();
}

// The address this page was opened at, for services that send the browser back here.
const ownAddress = (req, path) => {
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${protocol}://${host}${path}`;
};

const trimUrl = (url) => String(url || '').trim().replace(/\/+$/, '');

// True when a request would send the saved Home Assistant token to a different address.
function sendsSavedTokenElsewhere({ savedUrl, savedToken, newUrl, newToken }) {
  if (newUrl === undefined || !trimUrl(newUrl) || !savedToken) return false;
  if (newToken !== undefined && newToken !== '********') return false;
  return trimUrl(newUrl) !== trimUrl(savedUrl);
}

const HA_TOKEN_NEEDED = 'Enter the Home Assistant token again to use a different address.';

// Last middleware: JSON errors, with details of unexpected failures kept in the log.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    const tooBig = err.code === 'LIMIT_FILE_SIZE';
    return res.status(tooBig ? 413 : 400).json({ error: tooBig ? 'That file is too large.' : err.message });
  }
  const status = err.status || err.statusCode || 500;
  if (status < 500) return res.status(status).json({ error: err.message });
  console.error('[ERROR]', err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}

module.exports = {
  LIMITS, HA_TOKEN_NEEDED, trustProxySetting, securityHeaders, ownAddress, readEntry, sendsSavedTokenElsewhere, errorHandler,
};
