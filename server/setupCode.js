// First-run code: printed in the server log and asked for when the first account is made,
// so only someone who can read the log can claim a new install.
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const letters = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;

const announceSetupCode = () => console.log(`[SETUP] No account yet. Open the app and enter this setup code: ${code}`);

function isSetupCode(value) {
  const given = Buffer.from(String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const wanted = Buffer.from(letters);
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

module.exports = { announceSetupCode, isSetupCode };
