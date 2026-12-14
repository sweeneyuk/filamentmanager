// Display logic for the Bambu Lab E1 air purifier, from the server's state.purifier.

const MODES = { off: 'Off', silent: 'Silent', standard: 'Standard', max: 'Max', auto: 'Auto' };

// PM2.5 in µg/m³, using the usual 12 / 35 breakpoints.
export function airQuality(pm) {
  if (!Number.isFinite(pm)) return null;
  if (pm <= 12) return { label: 'Good', tone: 'accent' };
  if (pm <= 35) return { label: 'Moderate', tone: 'warning' };
  return { label: 'Poor', tone: 'danger' };
}

// Percent of filter life left, or null when the purifier has not reported it.
export function filterLeft(used, total) {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(100 * (1 - used / total))));
}

export function filterTone(left) {
  if (left === null) return 'neutral';
  if (left <= 10) return 'danger';
  if (left <= 25) return 'warning';
  return 'accent';
}

// Returns what the print status screen shows, or null when no purifier is connected.
export function purifierView(purifier) {
  if (!purifier || purifier.connected !== true) return null;
  const left = filterLeft(purifier.filterUsed, purifier.filterTotal);
  return {
    mode: MODES[purifier.gear] || (purifier.gear ? 'Unknown' : null),
    running: purifier.gear != null && purifier.gear !== 'off',
    pm: Number.isFinite(purifier.pm) ? purifier.pm : null,
    air: airQuality(purifier.pm),
    rpm: Number.isFinite(purifier.rpm) ? purifier.rpm : null,
    filterLeft: left,
    filterTone: filterTone(left),
  };
}
