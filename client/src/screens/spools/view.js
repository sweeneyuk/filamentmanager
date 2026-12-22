import { colorName } from '../../lib/colors.js';
import { remainingGrams, remainingFraction, stockState, restockUrl } from '../../lib/spools.js';
import { matchesSearch } from '../../lib/search.js';
import { spoolLocation, spoolDrift } from '../../lib/ams.js';

export const COLUMNS = [
  { key: 'id', label: 'ID' },
  { key: 'created_at', label: 'Added' },
  { key: 'last_used_at', label: 'Last used' },
  { key: 'color', label: 'Colour' },
  { key: 'material_name', label: 'Material' },
  { key: 'subtype', label: 'Subtype' },
  { key: 'brand_name', label: 'Brand' },
  { key: 'location', label: 'Location', sortable: false },
  { key: 'total_weight', label: 'Net' },
  { key: 'cost', label: 'Cost' },
  { key: 'remaining', label: 'Remaining' },
];

const date = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-GB') : null;
};

export function spoolView(spool, ctx) {
  const stock = stockState(spool, ctx.threshold);
  const url = restockUrl(spool, ctx.settings);
  const spare = stock !== 'ok' && !spool.archived && Boolean(ctx.lowIds) && !ctx.lowIds.has(spool.id);
  const loadedIn = spoolLocation(spool.id, ctx);
  return {
    spool,
    id: spool.id,
    title: [spool.brand_name, spool.material_name].filter(Boolean).join(' ') || `Spool ${spool.id}`,
    subtype: spool.subtype || 'Basic',
    colour: colorName(spool),
    grams: Math.round(remainingGrams(spool)),
    fraction: remainingFraction(spool),
    stock,
    location: loadedIn || spool.location || null,
    loaded: Boolean(loadedIn),
    added: date(spool.created_at) || '–',
    lastUsed: date(spool.last_used_at) || 'Never',
    // Low by itself, but matching spools have plenty.
    spare,
    restock: url && stock !== 'ok' && !spare ? url : null,
    archived: Boolean(spool.archived),
    drift: spoolDrift(spool, { ams: ctx.ams, assignments: ctx.assignments, driftPct: ctx.driftPct ?? 10 }),
  };
}

export const NO_FILTERS = { search: '', material: '', brand: '', location: '' };

export function filterViews(views, { search, material, brand, location }) {
  return views.filter((v) => (!material || v.spool.material_name === material)
    && (!brand || v.spool.brand_name === brand)
    && (!location || v.location === location)
    // The colour family is included so "green" finds "Mistletoe".
    && matchesSearch(search, [v.title, v.subtype, v.colour, colorName({ color: v.spool.color }), v.location, v.spool.location], v.id));
}

export const barTone = (stock) => (stock === 'out' ? 'danger' : stock === 'low' ? 'warning' : 'accent');
