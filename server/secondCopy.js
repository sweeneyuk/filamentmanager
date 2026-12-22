// Keeps a full copy of the app's data (database, photos, timelapses, print files) somewhere else:
// a folder on another drive (copyFolder.js) or Google Drive (googleDrive.js).
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { dataDir, zipDatabase } = require('./backup');
const { createFolderStore, listFiles, isGone } = require('./copyFolder');

const FOLDERS = ['media', 'prints'];
const INFO = 'copy-info.json';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const COPY_EVERY = 23 * HOUR;
const KEEP_DATABASES = 30; // one a day
const KEEP_DELETED = 30 * DAY; // files deleted in the app stay in the copy this long
const ALERT_AFTER = 2 * DAY;
const DB_ZIP = /^database\/filamentmanager_\d{4}-\d{2}-\d{2}\.zip$/;

// Stores can round times, so two seconds either way counts as the same.
const isStale = (source, copy) => !copy || copy.size !== source.size || source.mtimeMs > copy.mtimeMs + 2000;

// Work files for the database. Beside the data, so they never fill the container's own disk.
async function withWorkDir(work) {
  const dir = await fsp.mkdtemp(path.join(dataDir, 'copying-'));
  try { return await work(dir); } finally { await fsp.rm(dir, { recursive: true, force: true }); }
}

const PLACES = {
  folder: { lastKey: 'second_copy_last', gone: 'The backup folder is not connected.', lost: 'The backup folder is no longer connected.', title: 'Backup copy not working' },
  drive: { lastKey: 'drive_copy_last', gone: 'Google Drive is not connected.', lost: 'Google Drive is no longer connected.', title: 'Google Drive backup not working' },
};

function createSecondCopy({ getQuery, runQuery, sendAlert = () => {}, place = 'folder', store = createFolderStore(), now = Date.now }) {
  const { lastKey, gone, lost, title } = PLACES[place];
  let job = null; // { type: 'copy' | 'restore', done, total }
  let error = null;
  let alerted = false;
  let seen = null; // what the last look at the store found, so following a job doesn't ask it again

  const problem = (message) => Object.assign(new Error(message), { friendly: true });
  const explain = (err) => (err.friendly && err.message) || store.explain(err) || `The copy stopped: ${err.message}`;
  const setting = async (key) => (await getQuery('SELECT value FROM settings WHERE key = ?', [key]))?.value || null;
  const save = (key, value) => runQuery('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
  const listAll = async (list) => Object.assign({}, ...(await Promise.all(FOLDERS.map(list))));
  const listApp = () => listAll((f) => listFiles(dataDir, f));

  // Reads the store's own note, its databases (oldest first) and whether another install made it,
  // such as the one being replaced after a server died.
  async function look() {
    const text = await store.readText(INFO);
    let info = null;
    try { info = JSON.parse(text); } catch { /* damaged: treated as missing */ }
    const files = await store.list('database');
    const databases = Object.keys(files).filter((n) => DB_ZIP.test(n)).sort();
    const foreign = databases.length > 0 && (!info?.id || info.id !== await setting('second_copy_id'));
    return { info, files, databases, foreign };
  }

  async function status() {
    const last = await setting(lastKey);
    const base = { connected: await store.isConnected(), wasConnected: !!last, last, error, job, foreign: false, canRestore: false };
    if (!base.connected) return base;
    try {
      if (!seen || (!job && now() - seen.at > 60 * 1000)) {
        store.refresh?.();
        const { info, databases, foreign } = await look();
        seen = {
          at: now(), foreign, canRestore: databases.length > 0, last: info?.last || null,
          files: info?.files || 0, bytes: info?.bytes || 0, ...(await store.details(dataDir)),
        };
      }
      const { at, ...found } = seen;
      return { ...base, ...found, last: found.last || last };
    } catch (err) {
      return { ...base, error: explain(err) };
    }
  }

  // Runs one job at a time and remembers how it went.
  async function run(type, work) {
    if (job) return false;
    job = { type, done: 0, total: 0 };
    try {
      if (!await store.isConnected()) throw problem(gone);
      store.refresh?.();
      await work(job);
      error = null;
      alerted = false;
      return true;
    } catch (err) {
      error = explain(err);
      console.error(`[BACKUP COPY] ${place} ${type} failed:`, err.message);
      return false;
    } finally {
      job = null;
      seen = null;
    }
  }

  const copy = () => run('copy', async (progress) => {
    const started = new Date(now()).toISOString();
    let id = await setting('second_copy_id');
    if (!id) { id = crypto.randomUUID(); await save('second_copy_id', id); }
    let { info, databases, foreign } = await look();
    if (foreign) {
      // Another setup's copy is moved aside whole, so its files are never mixed with or replaced by ours.
      await store.setAside(`earlier-${started.replace(/[:.]/g, '-')}`, ['database', ...FOLDERS, INFO]);
      [info, databases] = [null, []];
    }
    // Claimed before anything is copied, so a first copy that is cut short is still known as ours.
    if (info?.id !== id) {
      info = { id, last: null, missing: {} };
      await store.writeText(INFO, JSON.stringify(info));
    }

    const database = `database/filamentmanager_${started.slice(0, 10)}.zip`;
    await withWorkDir(async (dir) => {
      const zip = path.join(dir, 'database.zip');
      await zipDatabase(zip);
      await store.put(database, zip, await fsp.stat(zip));
    });

    const [source, copied] = [await listApp(), await listAll(store.list)];
    const stale = Object.keys(source).filter((f) => isStale(source[f], copied[f]));
    progress.total = stale.length;
    for (const file of stale) {
      try {
        await store.put(file, path.join(dataDir, file), source[file]);
      } catch (err) {
        if (!isGone(err) || fs.existsSync(path.join(dataDir, file))) throw err; // deleted in the app meanwhile
        delete source[file];
      }
      progress.done += 1;
    }

    // Files deleted in the app are kept for a while, in case that was a mistake.
    const missing = {};
    for (const file of Object.keys(copied).filter((f) => !source[f])) {
      const since = info.missing?.[file] || started;
      if (now() - Date.parse(since) >= KEEP_DELETED) await store.remove(file);
      else missing[file] = since;
    }
    const kept = [...new Set([...databases, database])].sort();
    for (const old of kept.slice(0, -KEEP_DATABASES)) await store.remove(old);

    const stats = Object.values(source);
    await store.writeText(INFO, JSON.stringify({ id, last: started, files: stats.length, bytes: stats.reduce((n, s) => n + s.size, 0), missing }));
    await save(lastKey, started);
    console.log(`[BACKUP COPY] ${place}: ${stale.length} new or changed of ${stats.length} files.`);
  });

  /** Brings back every file, then hands the database zip to `restoreDatabase`, which restarts the app. */
  const restore = (restoreDatabase) => run('restore', async (progress) => {
    const { info, files, databases } = await look();
    const newest = databases.at(-1);
    if (!newest) throw problem('There is no copy to restore.');
    await withWorkDir(async (dir) => {
      // The database comes first, so a copy that can't be read is found before anything changes.
      const zip = path.join(dir, 'database.zip');
      await store.get(newest, zip, files[newest]);
      const [here, copied] = [await listApp(), await listAll(store.list)];
      const wanted = Object.keys(copied).filter((f) => !info?.missing?.[f] && here[f]?.size !== copied[f].size);
      progress.total = wanted.length;
      for (const file of wanted) {
        await store.get(file, path.join(dataDir, file), copied[file]);
        progress.done += 1;
      }
      await restoreDatabase(zip);
    });
  });

  /** Called every hour: copies once a day, and says so when copies have stopped working. */
  async function check() {
    try {
      if (job) return;
      const last = await setting(lastKey);
      const connected = await store.isConnected();
      if (!connected && !last) return; // never set up
      if (connected && await isFine()) return;
      if (alerted || (last && now() - Date.parse(last) < ALERT_AFTER)) return;
      alerted = true;
      await sendAlert('backup', { title, body: connected ? error : lost, url: '/settings?tab=backups', tag: `backup-${place}` });
    } catch (err) {
      console.error('[BACKUP COPY] Check failed:', err.message);
    }
  }
  async function isFine() {
    try {
      store.refresh?.();
      const { info, foreign } = await look();
      if (foreign) return true; // the owner decides whether to restore it or replace it
      if (info?.last && now() - Date.parse(info.last) < COPY_EVERY) return true;
    } catch (err) {
      error = explain(err);
      return false;
    }
    return copy();
  }

  return { status, copy, restore, check, isBusy: () => !!job, isConnected: store.isConnected, reset: () => { error = null; seen = null; alerted = false; } };
}

module.exports = { createSecondCopy };
