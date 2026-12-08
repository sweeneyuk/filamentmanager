// Parse Bambu G-code into a per-layer, per-filament usage table (grams).
// Layers are marked by `M73 L<n>`; everything before `M73 L1` is layer 0 (purge, prime line).
// The active filament is set by `M620 S<n>` or `T<n>` (n < 255), 0-based project filament index.
// Extrusion is relative (M83); retractions are summed so the result is net extrusion.

const DEFAULT_DIAMETER = 1.75;
const DEFAULT_DENSITY = 1.24;

const headerList = (text, key) => {
  const m = text.match(new RegExp(`^;\\s*${key}\\s*[:=]\\s*(.+)$`, 'm'));
  if (!m) return [];
  return m[1].split(',').map((v) => parseFloat(v)).filter((v) => Number.isFinite(v));
};

const MOVE_E = /^G[0-3]\b.*?\bE(-?\d*\.?\d+)/;

function parseGcodeUsage(text) {
  const diameters = headerList(text, 'filament_diameter');
  const densities = headerList(text, 'filament_density');
  const gramsPerMm = (f) => {
    const d = diameters[f] || diameters[0] || DEFAULT_DIAMETER;
    const rho = densities[f] || densities[0] || DEFAULT_DENSITY;
    return rho * Math.PI * (d / 2) ** 2 / 1000;
  };

  const layers = [{}];
  const totals = {};
  let layer = 0;
  let filament = 0;

  for (const raw of text.split('\n')) {
    const semi = raw.indexOf(';');
    const line = (semi === -1 ? raw : raw.slice(0, semi)).trim();
    if (!line) continue;

    if (line.startsWith('M73 L')) {
      const n = parseInt(line.slice(5), 10);
      if (Number.isFinite(n) && n > layer) {
        for (let i = layers.length; i <= n; i++) layers.push({});
        layer = n;
      }
      continue;
    }
    if (line.startsWith('M620 S')) {
      const n = parseInt(line.slice(6), 10);
      if (Number.isFinite(n) && n < 255) filament = n;
      continue;
    }
    if (/^T\d+$/.test(line)) {
      const n = parseInt(line.slice(1), 10);
      if (n < 255) filament = n;
      continue;
    }
    const m = line.match(MOVE_E);
    if (!m) continue;
    const g = parseFloat(m[1]) * gramsPerMm(filament);
    layers[layer][filament] = (layers[layer][filament] || 0) + g;
    totals[filament] = (totals[filament] || 0) + g;
  }

  return { layers, totals, layerCount: layers.length };
}

function usageUpTo(table, maxLayer) {
  const out = {};
  if (!table || !table.layers) return out;
  const last = Math.min(Math.max(0, maxLayer), table.layerCount - 1);
  for (let l = 0; l <= last; l++) {
    for (const [f, g] of Object.entries(table.layers[l] || {})) out[f] = (out[f] || 0) + g;
  }
  return out;
}

module.exports = { parseGcodeUsage, usageUpTo };
