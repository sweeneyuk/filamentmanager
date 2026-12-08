// Work out how many grams each spool used, once, when a print ends.
// With a G-code usage table: FINISH charges every layer; FAILED/CANCELLED charge
// layers 0..maxLayer (the layer in progress counts; a stop before layer 1 charges layer 0).
// Without a table: slicer weights, scaled by progress for FAILED/CANCELLED.

function trayAtLayer(slotTray, layer, takeovers) {
  let tray = slotTray;
  // Follow takeover chains in order of the layer they happened at.
  const sorted = [...(takeovers || [])].sort((a, b) => (a.layer || 0) - (b.layer || 0));
  for (const t of sorted) {
    if (t.fromTray === tray && (t.layer || 0) <= layer) tray = t.toTray;
  }
  return tray;
}

function settleUsage({ table, slicerWeights, outcome, maxLayer = -1, progress = 0, slotTrays = {}, takeovers = [], assignMap = {} }) {
  const perSpool = {};
  let total = 0;
  const charge = (filamentIdx, grams, layer) => {
    if (!(grams > 0)) return;
    total += grams;
    const slotTray = slotTrays[filamentIdx];
    if (!slotTray) return;
    const tray = layer === undefined ? slotTray : trayAtLayer(slotTray, layer, takeovers);
    const spoolId = assignMap[tray];
    if (spoolId === undefined || spoolId === null) return;
    perSpool[spoolId] = (perSpool[spoolId] || 0) + grams;
  };

  if (table && table.layers && table.layerCount > 0) {
    const last = outcome === 'FINISH'
      ? table.layerCount - 1
      : Math.min(Math.max(0, maxLayer), table.layerCount - 1);
    for (let l = 0; l <= last; l++) {
      for (const [f, g] of Object.entries(table.layers[l] || {})) charge(f, g, l);
    }
    return { perSpool, source: 'gcode', total };
  }

  if (Array.isArray(slicerWeights) && slicerWeights.some((w) => w > 0)) {
    const factor = outcome === 'FINISH' ? 1 : Math.min(1, Math.max(0, (progress || 0) / 100));
    slicerWeights.forEach((w, f) => charge(f, (w || 0) * factor));
    return { perSpool, source: 'slicer', total };
  }

  return { perSpool, source: 'none', total: 0 };
}

module.exports = { settleUsage };
