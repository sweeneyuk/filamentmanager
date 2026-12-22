// Analytics sums. Pure: rows from /api/analytics in, one row per print and spool.
import { colorName } from './colors.js';
import { groupSpools } from './shopping.js';

export const PERIODS = [
  { id: '30d', label: '30 days' },
  { id: '3m', label: '3 months' },
  { id: '12m', label: '12 months' },
  { id: 'all', label: 'All time' },
];

const DAY = 'day';
const WEEK = 'week';
const MONTH = 'month';
const YEAR = 'year';
const UNFINISHED = ['failed', 'cancelled'];
const num = (v) => Number(v) || 0;
const sum = (list, key) => list.reduce((total, item) => total + num(item[key]), 0);

const parse = (value) => new Date(String(value ?? '').replace(' ', 'T'));
const day = (d, days = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const month = (d, months = 0) => new Date(d.getFullYear(), d.getMonth() + months, 1);
const format = (d, options) => d.toLocaleDateString('en-GB', options);

const verdict = (raw) => {
  try {
    return (typeof raw === 'string' ? JSON.parse(raw) : raw)?.status || null;
  } catch {
    return null;
  }
};

/**
 * Failed means the printer gave up, or the camera check saw a problem in a print the printer called
 * finished: a printer can't tell that it has made spaghetti.
 */
function outcome(status, seen) {
  if (status === 'CANCELLED') return 'cancelled';
  return status === 'FAILED' || (seen && seen !== 'SUCCESS') ? 'failed' : 'finished';
}

function reason(seen) {
  if (!seen || seen === 'SUCCESS' || seen === 'UNKNOWN_FAILURE') return 'No reason recorded';
  const words = seen.replace(/_/g, ' ').toLowerCase();
  return words[0].toUpperCase() + words.slice(1);
}

/** One entry per print, with the filament each of its spools used. */
export function toPrints(rows) {
  const prints = new Map();
  for (const row of rows || []) {
    let print = prints.get(row.id);
    if (!print) {
      const seen = verdict(row.ai_analysis);
      const result = outcome(row.status, seen);
      print = {
        id: row.id,
        name: row.print_name || `Print ${row.id}`,
        at: parse(row.created_at),
        seconds: num(row.duration_seconds),
        grams: num(row.filament_used_g),
        cost: num(row.total_cost),
        filamentCost: num(row.filament_cost),
        energyCost: num(row.energy_cost),
        result,
        reason: result === 'failed' ? reason(seen) : null,
        spools: [],
      };
      prints.set(row.id, print);
    }
    if (!row.material) continue;
    // Older prints have no weight per spool: the first spool gets it all.
    const grams = row.spool_weight_used_g ?? (print.spools.length ? 0 : print.grams);
    print.spools.push({
      grams: num(grams),
      brand_name: row.brand,
      material_name: row.material,
      subtype: row.subtype,
      color: row.color,
      color_name: row.color_name,
    });
  }
  return [...prints.values()].filter((p) => !Number.isNaN(p.at.getTime()));
}

/** Start, chart steps and the matching earlier stretch for a period. */
function periodSpan(id, prints, now) {
  if (id === '30d') return { start: day(now, -29), unit: DAY, before: [day(now, -59), day(now, -29)], name: '30 days before' };
  if (id === '3m') return { start: day(now, -90), unit: WEEK, before: [day(now, -181), day(now, -90)], name: '3 months before' };
  const yearStart = month(now, -11);
  if (id === '12m') {
    // This month is part gone, so last year stops at the same date.
    return { start: yearStart, unit: MONTH, before: [month(now, -23), new Date(now.getFullYear() - 1, now.getMonth(), now.getDate() + 1)], name: 'year before' };
  }
  const first = month(new Date(Math.min(now, ...prints.map((p) => p.at))));
  const months = (now.getFullYear() - first.getFullYear()) * 12 + now.getMonth() - first.getMonth() + 1;
  if (months > 36) return { start: new Date(first.getFullYear(), 0, 1), unit: YEAR };
  return { start: months < 6 ? month(now, -5) : first, unit: MONTH };
}

const STEP = {
  [DAY]: (d) => day(d, 1),
  [WEEK]: (d) => day(d, 7),
  [MONTH]: (d) => month(d, 1),
  [YEAR]: (d) => new Date(d.getFullYear() + 1, 0, 1),
};

function stepNames(unit, start, withYear) {
  const dayMonth = format(start, { day: 'numeric', month: 'short' });
  if (unit === DAY) return { label: dayMonth, short: dayMonth, full: format(start, { weekday: 'short', day: 'numeric', month: 'short' }) };
  if (unit === WEEK) return { label: dayMonth, short: dayMonth, full: `Week from ${dayMonth}` };
  if (unit === YEAR) return { label: String(start.getFullYear()), short: String(start.getFullYear()), full: String(start.getFullYear()) };
  const full = format(start, { month: 'short', year: 'numeric' });
  const name = format(start, { month: 'short', ...(withYear ? { year: '2-digit' } : {}) });
  return { label: name, short: withYear ? name : name[0], full };
}

function chartSteps(prints, start, unit, now) {
  const steps = [];
  const withYear = start < month(now, -11);
  for (let from = start; from <= now; from = STEP[unit](from)) {
    const to = STEP[unit](from);
    const inside = prints.filter((p) => p.at >= from && p.at < to);
    steps.push({ ...stepNames(unit, from, withYear), grams: sum(inside, 'grams'), cost: sum(inside, 'cost'), prints: inside.length });
  }
  return steps;
}

/** Filaments used, matching spools together. */
function filaments(prints) {
  const used = prints.flatMap((p) => p.spools.map((s) => ({ ...s, print: p })));
  // One entry per distinct spool description first: matching compares every pair.
  const distinct = new Map();
  for (const u of used) {
    const key = JSON.stringify([u.brand_name, u.material_name, u.subtype, u.color, u.color_name]);
    if (!distinct.has(key)) distinct.set(key, { ...u, uses: [] });
    distinct.get(key).uses.push(u);
  }
  return groupSpools([...distinct.values()]).map((group) => {
    const lead = group.find((s) => s.color_name) || group[0];
    const uses = group.flatMap((s) => s.uses);
    const ids = new Set(uses.map((u) => u.print.id));
    const failed = new Set(uses.filter((u) => u.print.result === 'failed').map((u) => u.print.id));
    return {
      name: `${[lead.brand_name, lead.material_name, lead.subtype || 'Basic'].filter(Boolean).join(' ')}, ${colorName(lead)}`,
      color: lead.color,
      grams: sum(uses, 'grams'),
      prints: ids.size,
      failed: failed.size,
    };
  }).sort((a, b) => b.grams - a.grams);
}

function mostUsed(all, totalGrams) {
  const top = all.filter((f) => f.grams > 0).slice(0, 5);
  const rest = totalGrams - sum(top, 'grams');
  return rest > 0.5 ? [...top, { name: 'Everything else', color: null, grams: rest }] : top;
}

function reasons(prints) {
  const counts = new Map();
  prints.filter((p) => p.reason).forEach((p) => counts.set(p.reason, (counts.get(p.reason) || 0) + 1));
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

export function summarise(allPrints, periodId, now = new Date()) {
  const span = periodSpan(periodId, allPrints, now);
  const prints = allPrints.filter((p) => p.at >= span.start);
  const grams = sum(prints, 'grams');
  const used = filaments(prints);
  const count = (result) => prints.filter((p) => p.result === result).length;
  const lost = prints.filter((p) => UNFINISHED.includes(p.result));
  // Comparing with a stretch the app only saw part of would always look like growth.
  const [from, to] = span.before || [];
  const earlier = from && allPrints.some((p) => p.at < from) ? allPrints.filter((p) => p.at >= from && p.at < to) : null;
  return {
    prints: prints.length,
    seconds: sum(prints, 'seconds'),
    grams,
    cost: sum(prints, 'cost'),
    filamentCost: sum(prints, 'filamentCost'),
    energyCost: sum(prints, 'energyCost'),
    finished: count('finished'),
    failed: count('failed'),
    cancelled: count('cancelled'),
    lostGrams: sum(lost, 'grams'),
    lostCost: sum(lost, 'cost'),
    reasons: reasons(prints),
    // One bad print says nothing about a filament.
    worst: used.filter((f) => f.failed >= 2).sort((a, b) => b.failed / b.prints - a.failed / a.prints)[0] || null,
    used: mostUsed(used, grams),
    biggest: prints.filter((p) => p.grams > 0).sort((a, b) => b.grams - a.grams).slice(0, 4),
    unit: span.unit,
    steps: chartSteps(prints, span.start, span.unit, now),
    before: earlier && { prints: earlier.length, grams: sum(earlier, 'grams'), name: span.name },
  };
}

/** A round top for the chart and its gridlines, in whole numbers for counts. */
export function chartScale(max, whole = false) {
  if (!(max > 0)) return { top: 1, ticks: [0, 1] };
  const rough = max / 3;
  const size = 10 ** Math.floor(Math.log10(rough));
  let step = [1, 2, 2.5, 4, 5, 10].map((n) => n * size).find((n) => n >= rough * 0.999);
  if (whole) step = Math.max(1, Math.ceil(step));
  const ticks = [0];
  while (ticks[ticks.length - 1] < max * 0.999) ticks.push(Number((ticks[ticks.length - 1] + step).toPrecision(12)));
  return { top: ticks[ticks.length - 1], ticks };
}
