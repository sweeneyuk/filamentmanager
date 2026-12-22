// Adds up matching spools, so a filament is only low when all of its spools together are.
import { colorName } from './colors.js';
import { remainingGrams, restockUrl } from './spools.js';

const plain = (v) => String(v ?? '').trim().toLowerCase().replace(/\bgray\b/g, 'grey').replace(/\s+/g, ' ');
// The AMS files its own rolls under "Bambu" when there is no "Bambu Lab" brand yet.
const brandKey = (s) => plain(s.brand_name).replace(/^bambu( ?lab)?$/, 'bambu lab');
const lineKey = (s) => [brandKey(s), plain(s.material_name), plain(s.subtype) || 'basic'].join('|');
const hexKey = (s) => plain(s.color).replace('#', '').slice(0, 6);

/** Same brand, material and type, and the same colour by swatch or by name. */
export function sameFilament(a, b) {
  if (lineKey(a) !== lineKey(b)) return false;
  const name = plain(a.color_name);
  return (hexKey(a) !== '' && hexKey(a) === hexKey(b)) || (name !== '' && name === plain(b.color_name));
}

export function groupSpools(spools) {
  let groups = [];
  for (const spool of spools) {
    const [mine, others] = [[], []];
    for (const g of groups) (g.some((s) => sameFilament(s, spool)) ? mine : others).push(g);
    // A spool can link two groups: one shares its swatch and the other its name.
    groups = [...others, [...mine.flat(), spool]];
  }
  return groups;
}

/** What the owner said about this filament. A spool added since then starts it afresh. */
function shoppingStatus(spools) {
  const marked = spools.filter((s) => s.shopping_status && s.shopping_at).sort((a, b) => (a.shopping_at < b.shopping_at ? 1 : -1))[0];
  if (!marked || spools.some((s) => s.created_at > marked.shopping_at)) return 'buy';
  return marked.shopping_status;
}

/** Filaments whose active spools add up to less than the threshold, lowest first. */
export function lowFilaments(spools, threshold, settings) {
  const all = spools || [];
  return groupSpools(all.filter((s) => !s.archived))
    .map((group) => {
      const newest = [...group].sort((a, b) => b.id - a.id);
      const lead = newest.find((s) => s.color_name) || newest[0];
      // An old, archived spool may be the only one with a store link or a price.
      const known = [...newest, ...all.filter((s) => s.archived && sameFilament(s, lead)).sort((a, b) => b.id - a.id)];
      const linked = known.find((s) => restockUrl(s, settings));
      return {
        id: lead.id,
        ids: group.map((s) => s.id),
        title: [lead.brand_name, lead.material_name].filter(Boolean).join(' ') || `Spool ${lead.id}`,
        detail: `${lead.subtype || 'Basic'}, ${colorName(lead)}`,
        color: lead.color,
        grams: Math.round(group.reduce((sum, s) => sum + remainingGrams(s), 0)),
        cost: Number(known.find((s) => Number(s.cost) > 0)?.cost) || 0,
        url: linked ? restockUrl(linked, settings) : null,
        status: shoppingStatus(group),
      };
    })
    .filter((f) => f.grams < threshold)
    .sort((a, b) => a.grams - b.grams || a.title.localeCompare(b.title));
}
