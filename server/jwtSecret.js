const crypto = require('crypto');
const { getQuery, runQuery } = require('./database');

// The signing secret is made on first use and kept in the settings table.
async function getJwtSecret() {
  const read = async () => (await getQuery("SELECT value FROM settings WHERE key = 'jwt_secret'"))?.value;
  const existing = await read();
  if (existing) return existing;
  await runQuery("INSERT OR IGNORE INTO settings (key, value) VALUES ('jwt_secret', ?)", [crypto.randomBytes(64).toString('hex')]);
  return read();
}

module.exports = { getJwtSecret };
