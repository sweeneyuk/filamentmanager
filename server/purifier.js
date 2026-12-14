// Bambu Lab E1 air purifier telemetry.
// The E1 plugs into the printer over the Bambu Bus cable and reports inside the
// printer's own MQTT report: `print.device.aps` carries the readings and bit 37 of
// `print.aux` (a hex string) says whether it is connected. Field meanings follow
// ha-bambulab's pybambu/air_purifier.py. Reports are partial, so a missing field
// keeps its last value instead of reading as zero.

const GEARS = { 0: 'off', 1: 'silent', 2: 'standard', 3: 'max', 15: 'auto' };

const FIELDS = [
  ['gear', 'gearId'],
  ['pm', 'pm'],
  ['rpm', 'rpm'],
  ['f_type', 'filterType'],
  ['type', 'filterType'],
  ['f_use', 'filterUsed'],
  ['f_to', 'filterTotal'],
];

const EMPTY = {
  connected: null, gearId: null, gear: null, pm: null, rpm: null,
  filterType: null, filterUsed: null, filterTotal: null,
};

function auxConnected(aux) {
  let bits = null;
  if (typeof aux === 'string' && aux) {
    if (!/^(0x)?[0-9a-f]+$/i.test(aux)) return null;
    bits = BigInt(aux.startsWith('0x') || aux.startsWith('0X') ? aux : `0x${aux}`);
  } else if (Number.isInteger(aux) && aux >= 0) {
    bits = BigInt(aux);
  }
  if (bits === null) return null;
  return ((bits >> 37n) & 1n) === 1n;
}

// Returns the purifier state after merging one `print` payload into `prev`.
function mergePurifier(prev, printData) {
  const next = { ...EMPTY, ...(prev || {}) };
  if (!printData || typeof printData !== 'object') return next;

  const connected = auxConnected(printData.aux);
  if (connected !== null) next.connected = connected;

  const aps = printData.device && typeof printData.device === 'object' ? printData.device.aps : null;
  const hasAps = aps && typeof aps === 'object' && Object.keys(aps).length > 0;
  if (next.connected === null && hasAps) next.connected = true;

  if (next.connected === false) return { ...EMPTY, connected: false };

  if (hasAps) {
    for (const [key, attr] of FIELDS) {
      const value = aps[key];
      if (Number.isInteger(value) && value >= 0) next[attr] = value;
    }
    next.gear = next.gearId === null ? null : (GEARS[next.gearId] || 'unknown');
  }
  return next;
}

const KNOWN_KEYS = new Set([...FIELDS.map(([key]) => key), 'cust']);

// Names of aps fields this file does not read yet, so the log can show what a printer sends.
function unknownApsKeys(printData) {
  const aps = printData && printData.device && printData.device.aps;
  if (!aps || typeof aps !== 'object') return [];
  return Object.keys(aps).filter((key) => !KNOWN_KEYS.has(key));
}

module.exports = { mergePurifier, auxConnected, unknownApsKeys, GEARS };
