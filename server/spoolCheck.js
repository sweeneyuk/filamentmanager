// Will each spool last until the end of the print?
//
// Spools are only charged when a print ends, so a spool's recorded weight is what it held when the
// print started. That is compared with everything the print still takes from it.
const { trayAtLayer } = require('./settleUsage');
const { trayInfo } = require('./takeover');

const EXTERNAL = ['254', '255'];
const unitOf = (trayId) => String(trayId).split('-')[0];
const gramsLeft = (spool) => Math.max(0, (Number(spool.total_weight) || 0) - (Number(spool.used_weight) || 0));

// Which nozzle an AMS feeds on a two-nozzle printer (bits 8-11 of its hex `info`), or null when unknown.
function nozzleOf(units, trayId) {
  const info = parseInt(units.find((u) => String(u.id) === unitOf(trayId))?.info, 16);
  if (!Number.isFinite(info)) return null;
  const nozzle = (info >> 8) & 0xF;
  return nozzle <= 1 ? nozzle : null;
}

const layerOfLastTakeover = (tray, takeovers) => (takeovers || [])
  .filter((t) => t.toTray === tray)
  .reduce((max, t) => Math.max(max, t.layer || 0), 0);

function gramsFrom(table, filament, layer) {
  let grams = 0;
  for (let l = Math.max(0, layer); l < table.layerCount; l++) grams += table.layers[l]?.[filament] || 0;
  return Math.max(0, grams);
}

/**
 * @param table        G-code usage table, if there is one
 * @param slicerWeights slicer grams per filament, used when there is no table
 * @param slotTrays    filament -> tray it started the print on
 * @param takeovers    auto-refills so far
 * @param assignments  tray -> spool id, as loaded now
 * @param changedAt    tray -> layer at which its spool was swapped by hand during this print
 * @param runoutSpools tray -> spool already known to have run out
 * @param spools       spool id -> { total_weight, used_weight }
 * @param units        AMS units as reported by the printer
 * @returns [{ spoolId, trayId, needed, left, short, refillTray }] for spools that won't last.
 *          refillTray is a loaded tray of the same filament with enough on it, or null.
 */
function checkSpools({ table, slicerWeights, slotTrays, takeovers = [], assignments, changedAt = {}, runoutSpools = {}, spools, units = [] }) {
  const hasTable = Boolean(table?.layers && table.layerCount > 0);
  const amsUnits = Array.isArray(units) ? units : [];
  const needs = new Map(); // spool id -> { trayId, needed }
  const inUse = new Set();

  for (const [filament, startTray] of Object.entries(slotTrays || {})) {
    const trayId = trayAtLayer(startTray, Infinity, takeovers);
    inUse.add(startTray).add(trayId);
    const spoolId = assignments[trayId];
    if (!spoolId || runoutSpools[trayId] === spoolId) continue;
    const from = Math.max(layerOfLastTakeover(trayId, takeovers), changedAt[trayId] || 0);
    let grams;
    if (hasTable) grams = gramsFrom(table, filament, from);
    else if (from > 0) continue; // slicer weights can't be split by layer
    else grams = Number(slicerWeights?.[filament]) || 0;
    const need = needs.get(spoolId) || { trayId, needed: 0 };
    need.needed += grams;
    needs.set(spoolId, need);
  }

  const refillFor = (trayId, short) => {
    if (EXTERNAL.includes(unitOf(trayId))) return null; // only the AMS refills by itself
    const want = trayInfo(amsUnits, trayId);
    if (!want) return null;
    const nozzle = nozzleOf(amsUnits, trayId);
    for (const unit of amsUnits) {
      if (EXTERNAL.includes(String(unit.id)) || !Array.isArray(unit.tray)) continue;
      for (const t of unit.tray) {
        const id = `${unit.id}-${t.id}`;
        if (inUse.has(id)) continue;
        const have = trayInfo(amsUnits, id);
        if (!have || have.type !== want.type || have.color !== want.color) continue;
        const otherNozzle = nozzleOf(amsUnits, id);
        if (nozzle !== null && otherNozzle !== null && nozzle !== otherNozzle) continue;
        const spool = spools[assignments[id]];
        if (spool && gramsLeft(spool) >= short) return id;
      }
    }
    return null;
  };

  const warnings = [];
  for (const [spoolId, { trayId, needed }] of needs) {
    const spool = spools[spoolId];
    if (!spool || !(Number(spool.total_weight) > 0)) continue;
    const left = gramsLeft(spool);
    if (needed <= left) continue;
    const short = needed - left;
    const refillTray = refillFor(trayId, short);
    if (refillTray) inUse.add(refillTray);
    warnings.push({ spoolId, trayId, needed, left, short, refillTray });
  }
  return warnings;
}

module.exports = { checkSpools };
