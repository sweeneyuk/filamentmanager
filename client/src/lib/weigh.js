import { remainingGrams } from './spools.js';

const grams = (v) => (String(v ?? '').trim() === '' ? NaN : Number(v));

/**
 * Filament left on a spool from what the scale says. The server does the same sum when it saves.
 * Returns null until both numbers make sense.
 */
export function weighResult(spool, scale, empty) {
  const onScale = grams(scale);
  const emptySpool = grams(empty);
  if (!(onScale > 0) || !(emptySpool >= 0)) return null;
  const total = Number(spool.total_weight) || 0;
  const left = onScale - emptySpool;
  return {
    left: Math.round(Math.min(total, Math.max(0, left))),
    before: Math.round(remainingGrams(spool)),
    belowEmpty: left < 0,
    aboveFull: left > total,
  };
}
