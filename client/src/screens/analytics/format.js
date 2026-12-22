export function formatWeight(grams) {
  if (grams >= 1000) return `${(grams / 1000).toFixed(2)} kg`;
  return `${Number(grams.toFixed(grams < 10 ? 1 : 0))} g`;
}

export function formatHours(seconds) {
  const hours = seconds / 3600;
  return `${hours < 10 ? Number(hours.toFixed(1)) : Math.round(hours)} h`;
}

/** "23 more than the year before", or null when there is nothing to compare with. */
export function compare(now, before, name, show, less = 'less') {
  const difference = now - before;
  if (show(Math.abs(difference)) === show(0)) return `Same as the ${name}`;
  return `${show(Math.abs(difference))} ${difference > 0 ? 'more' : less} than the ${name}`;
}
