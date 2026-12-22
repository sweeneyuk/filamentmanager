// Words for the state of the full copy (Settings, Backups).
const DAY = 24 * 60 * 60 * 1000;

export function fileSize(bytes = 0) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** { tone, label, text } for GET /api/second-copy. */
export function describeCopy(copy, now = Date.now()) {
  const last = copy.last ? `Last full copy: ${when(copy.last)}.` : '';
  if (copy.job) {
    const { type, done, total } = copy.job;
    return { tone: 'info', label: type === 'restore' ? 'Restoring' : 'Copying', text: total ? `${done} of ${total} files.` : 'Getting started.' };
  }
  if (!copy.connected && !copy.wasConnected) return { tone: 'neutral', label: 'Not set up', text: 'Your photos and print files have no second copy yet.' };
  if (!copy.connected) return { tone: 'danger', label: 'Not connected', text: `The app can't find the backup folder any more. ${last}`.trim() };
  if (copy.foreign) {
    return { tone: 'warning', label: 'Copy found', text: `This folder holds a copy made by an earlier setup of the app. ${last} Restore it below, or press Copy now to start a new copy. The earlier one is kept beside it.`.replace('  ', ' ') };
  }
  if (copy.error) return { tone: 'danger', label: 'Not working', text: `${copy.error} ${last}`.trim() };
  if (!copy.last) return { tone: 'info', label: 'Ready', text: 'The backup folder is connected. The first copy starts by itself within the hour.' };
  const text = `${last} ${copy.files} photos, videos and print files, ${fileSize(copy.bytes)}.`;
  if (now - Date.parse(copy.last) > 2 * DAY) return { tone: 'warning', label: 'Out of date', text };
  return { tone: 'accent', label: 'Up to date', text };
}
