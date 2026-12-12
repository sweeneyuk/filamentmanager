/**
 * Filament catalogue: brands, product lines and colours to pick from when adding a spool.
 *
 * Two sources are merged:
 *  - catalog/research.json, a bundled research snapshot (print temps per line, UK prices).
 *  - SpoolmanDB (github.com/Donkie/SpoolmanDB, MIT), downloaded as one tarball and cached
 *    in the data dir. It is refreshed when the cache is older than REFRESH_DAYS, checked daily,
 *    so the catalogue keeps itself up to date without anyone touching it.
 * A failed download keeps the previous cache; the bundled snapshot always works offline.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SPOOLMANDB_TARBALL = 'https://codeload.github.com/Donkie/SpoolmanDB/tar.gz/refs/heads/main';
const REFRESH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Minimal tar reader: returns [{ name, data }] for regular files. */
function readTar(buf) {
  const files = [];
  let offset = 0;
  let longName = null;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const str = (start, len) => header.toString('utf8', start, start + len).replace(/\0.*$/s, '');
    let name = str(0, 100);
    const prefix = str(345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(str(124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = offset + 512;
    const data = buf.subarray(dataStart, dataStart + size);
    if (type === 'L') longName = data.toString('utf8').replace(/\0.*$/s, '');
    else if (type === '0' || type === '\0') {
      files.push({ name: longName || name, data });
      longName = null;
    } else if (type !== 'x' && type !== 'g') longName = null;
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Extracts the manufacturer files from a gzipped SpoolmanDB tarball. */
function manufacturersFromTarball(gz) {
  const out = [];
  for (const f of readTar(zlib.gunzipSync(gz))) {
    if (!/\/filaments\/[^/]+\.json$/.test(f.name)) continue;
    try {
      const json = JSON.parse(f.data.toString('utf8'));
      if (json && json.manufacturer && Array.isArray(json.filaments)) out.push(json);
    } catch { /* skip a malformed file */ }
  }
  return out;
}

const clean = (s) => String(s || '').replace(/[™®]/g, '').replace(/\s+/g, ' ').trim();
const hexOf = (h) => (h ? `#${String(h).replace(/^#/, '').slice(0, 6).toLowerCase()}` : undefined);

const BRAND_ALIASES = { esun: 'eSUN', sunlu: 'SUNLU', elegoo: 'ELEGOO', jayo: 'JAYO', 'add:north': 'Add North', addnorth: 'Add North' };
const brandKey = (b) => clean(b).toLowerCase().replace(/[^a-z0-9]/g, '');
const lineKey = (s) => clean(s).toLowerCase().replace(/\+/g, ' plus ').split(/[^a-z0-9]+/)
  .filter((t) => t && t !== 'basic').sort().join(' ');

function range(single, pair) {
  if (Array.isArray(pair) && pair.length === 2) return [Number(pair[0]), Number(pair[1])];
  if (single) return [Number(single), Number(single)];
  return undefined;
}

/** Turns SpoolmanDB manufacturer files into catalogue lines (one per name template + material). */
function linesFromSpoolman(manufacturers) {
  const byKey = new Map();
  for (const m of manufacturers) {
    const brand = BRAND_ALIASES[clean(m.manufacturer).toLowerCase()] || clean(m.manufacturer);
    for (const f of m.filaments || []) {
      const variant = clean(String(f.name || '').replace('{color_name}', ' ').replace(/\s+-\s*$/, '').replace(/^\s*-\s+/, ''));
      const material = clean(f.material);
      const hasMaterial = lineKey(variant).split(' ').includes(lineKey(material));
      let line = clean(`${material} ${variant}`);
      if (hasMaterial) line = variant;
      else if (/\bfor$/i.test(variant)) line = `${variant} ${material}`;
      const key = `${brandKey(brand)}|${lineKey(line)}`;
      const weights = (f.weights || []).filter((w) => w && w.weight);
      const main = weights.find((w) => Number(w.weight) === 1000) || weights[0] || {};
      const entry = byKey.get(key) || {
        brand, line, material, subtype: variant || 'Basic', colours: [], source: 'SpoolmanDB',
      };
      entry.density = entry.density || f.density || undefined;
      entry.nozzle = entry.nozzle || range(f.extruder_temp, f.extruder_temp_range);
      entry.bed = entry.bed || range(f.bed_temp, f.bed_temp_range);
      if (main.weight && !entry.net_weight) entry.net_weight = Number(main.weight);
      if (main.spool_weight && !entry.spool_weight) entry.spool_weight = Number(main.spool_weight);
      if (main.spool_type && !entry.spool_type) entry.spool_type = main.spool_type;
      if (weights.length > 1) entry.weights = weights.map((w) => ({ net: Number(w.weight), spool: w.spool_weight ? Number(w.spool_weight) : undefined }));
      for (const c of f.colors || []) {
        const hex = hexOf(c.hex || (c.hexes && c.hexes[0]));
        if (!c.name || entry.colours.some((x) => x.name.toLowerCase() === clean(c.name).toLowerCase())) continue;
        entry.colours.push({ name: clean(c.name), ...(hex ? { hex } : {}) });
      }
      byKey.set(key, entry);
    }
  }
  return [...byKey.values()];
}

/** Merges research lines (better temps and prices) with SpoolmanDB lines (hex, density, spool weight). */
function mergeLines(research, spoolman) {
  const out = new Map();
  const brandNames = new Map();
  for (const r of research) brandNames.set(brandKey(r.brand), r.brand);
  const add = (l, fromResearch) => {
    const bk = brandKey(l.brand);
    const brand = brandNames.get(bk) || l.brand;
    if (!brandNames.has(bk)) brandNames.set(bk, brand);
    const key = `${bk}|${lineKey(l.line)}`;
    const prev = out.get(key);
    if (!prev) {
      out.set(key, { ...l, brand, colours: [...(l.colours || [])], sources: [l.source || (fromResearch ? 'research' : 'SpoolmanDB')] });
      return;
    }
    // prev is research (added first); fill its gaps from SpoolmanDB
    for (const k of ['density', 'spool_weight', 'spool_type', 'net_weight', 'nozzle', 'bed', 'weights']) {
      if (prev[k] === undefined && l[k] !== undefined) prev[k] = l[k];
    }
    if (l.spool_weight && fromResearch === false) prev.spool_weight = l.spool_weight; // measured per line beats brand default
    for (const c of l.colours || []) {
      const same = prev.colours.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
      if (!same) prev.colours.push(c);
      else if (!same.hex && c.hex) same.hex = c.hex;
    }
    if (!prev.sources.includes('SpoolmanDB')) prev.sources.push('SpoolmanDB');
  };
  research.forEach((l) => add(l, true));
  spoolman.forEach((l) => add(l, false));
  let id = 0;
  return [...out.values()]
    .sort((a, b) => a.brand.localeCompare(b.brand, 'en', { sensitivity: 'base' }) || a.line.localeCompare(b.line))
    .map((l) => ({ id: ++id, ...l }));
}

function createCatalog({
  dataDir = process.env.FM_DATA_DIR || path.join(__dirname, 'data'),
  research = require('./catalog/research.json'),
  download = defaultDownload,
  now = () => Date.now(),
  log = console,
} = {}) {
  const cacheFile = path.join(dataDir, 'catalog', 'spoolmandb.json');
  let cache = null;
  let merged = null;
  let lastError = null;
  let running = null;

  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { cache = null; }

  const lines = () => {
    if (!merged) merged = mergeLines(research.lines || [], cache ? linesFromSpoolman(cache.manufacturers || []) : []);
    return merged;
  };

  const isStale = () => !cache || !cache.fetched_at || now() - Date.parse(cache.fetched_at) > REFRESH_DAYS * DAY_MS;

  async function refresh({ force = false } = {}) {
    if (!force && !isStale()) return status();
    if (running) return running;
    running = (async () => {
      try {
        const manufacturers = manufacturersFromTarball(await download(SPOOLMANDB_TARBALL));
        if (!manufacturers.length) throw new Error('SpoolmanDB download had no filament files');
        cache = { fetched_at: new Date(now()).toISOString(), manufacturers };
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        fs.writeFileSync(`${cacheFile}.tmp`, JSON.stringify(cache));
        fs.renameSync(`${cacheFile}.tmp`, cacheFile);
        merged = null;
        lastError = null;
        log.log(`[catalog] SpoolmanDB refreshed: ${manufacturers.length} brands`);
      } catch (e) {
        lastError = e.message;
        log.error('[catalog] SpoolmanDB refresh failed:', e.message);
      } finally {
        running = null;
      }
      return status();
    })();
    return running;
  }

  function status() {
    const all = lines();
    const fetched = cache && cache.fetched_at;
    return {
      spoolmandb_fetched_at: fetched || null,
      next_refresh_at: fetched ? new Date(Date.parse(fetched) + REFRESH_DAYS * DAY_MS).toISOString() : null,
      research_generated: research.generated || null,
      last_error: lastError,
      brands: new Set(all.map((l) => l.brand)).size,
      lines: all.length,
      colours: all.reduce((n, l) => n + (l.colours ? l.colours.length : 0), 0),
    };
  }

  function brands() {
    const counts = new Map();
    for (const l of lines()) counts.set(l.brand, (counts.get(l.brand) || 0) + 1);
    return [...counts].map(([name, line_count]) => ({ name, line_count }));
  }

  const linesFor = (brand) => lines().filter((l) => brandKey(l.brand) === brandKey(brand));

  let timers = [];
  function start() {
    timers.push(setTimeout(() => refresh(), 30 * 1000));
    timers.push(setInterval(() => refresh(), DAY_MS));
    timers.forEach((t) => t.unref && t.unref());
  }
  const stop = () => { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers = []; };

  return { refresh, status, brands, linesFor, lines, start, stop, isStale };
}

async function defaultDownload(url) {
  const axios = require('axios');
  const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000, maxContentLength: 50 * 1024 * 1024 });
  return Buffer.from(res.data);
}

module.exports = { createCatalog, readTar, manufacturersFromTarball, linesFromSpoolman, mergeLines, REFRESH_DAYS };
