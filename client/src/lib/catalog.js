/** Pure helpers for the filament catalogue picker in the spool form. */

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9+]/g, '');

/** Finds an item in a { name } list whose name matches, ignoring case and punctuation. */
export function findByName(list, name) {
  const n = norm(name);
  if (!n) return null;
  return (list || []).find((x) => norm(x.name) === n) || null;
}

/** Short text for a line: temps and spool weight, for the picker hint. */
export function lineSummary(line) {
  if (!line) return '';
  const parts = [];
  if (line.nozzle) parts.push(`Nozzle ${line.nozzle[0] === line.nozzle[1] ? line.nozzle[0] : `${line.nozzle[0]}–${line.nozzle[1]}`} °C`);
  if (line.bed) parts.push(`bed ${line.bed[0] === line.bed[1] ? line.bed[0] : `${line.bed[0]}–${line.bed[1]}`} °C`);
  if (line.density) parts.push(`${line.density} g/cm³`);
  if (line.spool_weight) parts.push(`empty spool ${line.spool_weight} g`);
  return parts.join(', ');
}

/**
 * Form fields a catalogue line (and optional colour) fills in.
 * The price is used only when the app's currency is pounds, since it was collected in GBP.
 */
export function catalogFill(line, colour, currency = 'GBP') {
  if (!line) return {};
  const out = { subtype: line.subtype && line.subtype !== 'Basic' ? line.subtype : '' };
  if (line.net_weight) out.total_weight = line.net_weight;
  if (line.spool_weight) out.empty_weight = line.spool_weight;
  if (line.price_gbp && (!currency || currency === 'GBP')) out.cost = line.price_gbp;
  if (colour) {
    out.color_name = colour.name;
    if (colour.hex) out.color = colour.hex;
  }
  return out;
}
