import { colorName } from '../../lib/colors.js';
import { matchesSearch } from '../../lib/search.js';
import { statusPill } from './status.js';

export const NO_FILTERS = { search: '', status: '', material: '', period: '' };

export const PERIODS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '365', label: 'Last 12 months' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

export function filterPrints(prints, { search, status, material, period }, now = Date.now()) {
  return (prints || []).filter((p) => {
    const spools = p.spools_used || [];
    if (status && statusPill(p.status).label !== status) return false;
    if (material && !spools.some((s) => s.material === material)) return false;
    if (period) {
      const at = new Date(String(p.created_at).replace(' ', 'T')).getTime();
      if (!(at >= now - Number(period) * DAY_MS)) return false;
    }
    return matchesSearch(search, [
      // File names join words with underscores, which people don't type.
      p.print_name, String(p.print_name || '').replace(/[_-]+/g, ' '),
      ...spools.flatMap((s) => [s.brand, s.material, colorName(s), colorName({ color: s.color })]),
    ], p.id);
  });
}
