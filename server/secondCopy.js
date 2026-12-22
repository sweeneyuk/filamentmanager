// Keeps a full copy of the app's data (database, photos, timelapses, print files) in a second
// folder, meant to be on another drive. The folder is /backup in the container, or FM_BACKUP_DIR.
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { dataDir, zipDatabase } = require('./backup');

const FOLDERS = ['media', 'prints'];
const INFO = 'copy-info.json';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const COPY_EVERY = 23 * HOUR;
const KEEP_DATABASES = 30; // one a day
const KEEP_DELETED = 30 * DAY; // files deleted in the app stay in the copy this long
const ALERT_AFTER = 2 * DAY;
const DB_ZIP = /^filamentmanager_\d{4}-\d{2}-\d{2}\.zip$/;

const PROBLEMS = {
  ENOSPC: 'The backup folder is full.',
  EDQUOT: 'The backup folder is full.',
  EACCES: "The app isn't allowed to write to the backup folder.",
  EPERM: "The app isn't allowed to write to the backup folder.",
  EROFS: 'The backup folder is read-only.',
};
const problem = (message) => Object.assign(new Error(message), { friendly: true });
const explain = (err) => (err.friendly && err.message) || PROBLEMS[err.code] || `The copy stopped: ${err.message}`;
const isGone = (err) => err.code === 'ENOENT';

// Every ordinary file under root/folder, as { 'media/1_photo.jpg': stats }.
async function listFiles(root, folder) {
  const found = {};
  const walk = async (rel) => {
    let entries;
    try { entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true }); } catch (err) {
      if (isGone(err)) return;
      throw err;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(child);
      else if (e.isFile() && !e.name.endsWith('.part')) {
        try { found[child] = await fsp.stat(path.join(root, child)); } catch (err) { if (!isGone(err)) throw err; }
      }
    }
  };
  await walk(folder);
  return found;
}

const listAll = async (root) => Object.assign({}, ...(await Promise.all(FOLDERS.map((f) => listFiles(root, f)))));

// Written beside the target and renamed, so a copy that is cut short never replaces a good file.
async function copyFile(from, to, stats) {
  const part = `${to}.part`;
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.copyFile(from, part);
    await fsp.utimes(part, stats.atime, stats.mtime).catch(() => {}); // some network shares refuse this
    await fsp.rename(part, to);
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
}

// Network shares can round times, so two seconds either way counts as the same.
const isStale = (source, copy) => !copy || copy.size !== source.size || source.mtimeMs > copy.mtimeMs + 2000;

function createSecondCopy({ getQuery, runQuery, sendAlert = () => {}, dir = process.env.FM_BACKUP_DIR || '/backup', now = Date.now }) {
  let job = null; // { type: 'copy' | 'restore', done, total }
  let error = null;
  let alerted = false;

  const setting = async (key) => (await getQuery('SELECT value FROM settings WHERE key = ?', [key]))?.value || null;
  const save = (key, value) => runQuery('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
  const isConnected = () => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
  const readInfo = async () => {
    try { return JSON.parse(await fsp.readFile(path.join(dir, INFO), 'utf8')); } catch (err) {
      if (isGone(err) || err instanceof SyntaxError) return null;
      throw err;
    }
  };
  // The newest database in the copy, as a full path.
  const newestDatabase = async () => {
    const names = await fsp.readdir(path.join(dir, 'database')).catch(() => []);
    const newest = names.filter((n) => DB_ZIP.test(n)).sort().pop();
    return newest ? path.join(dir, 'database', newest) : null;
  };
  // A folder filled by another install, such as the one being replaced after a server died.
  const isForeign = async (info) => (await newestDatabase()) !== null && (!info?.id || info.id !== await setting('second_copy_id'));

  async function status() {
    const last = await setting('second_copy_last');
    const base = { connected: isConnected(), wasConnected: !!last, last, error, job, foreign: false, canRestore: false };
    if (!base.connected) return base;
    try {
      const info = await readInfo();
      return {
        ...base, foreign: await isForeign(info), canRestore: !!(await newestDatabase()),
        last: info?.last || last, files: info?.files || 0, bytes: info?.bytes || 0,
        sameDrive: fs.statSync(dir).dev === fs.statSync(dataDir).dev,
      };
    } catch (err) {
      return { ...base, error: explain(err) };
    }
  }

  // Runs one job at a time and remembers how it went.
  async function run(type, work) {
    if (job) throw Object.assign(new Error('A copy is already running.'), { status: 409 });
    job = { type, done: 0, total: 0 };
    try {
      await work(job);
      error = null;
      alerted = false;
      return true;
    } catch (err) {
      error = explain(err);
      console.error(`[SECOND COPY] ${type} failed:`, err.message);
      return false;
    } finally {
      job = null;
    }
  }

  const copy = () => run('copy', async (progress) => {
    if (!isConnected()) throw problem('The backup folder is not connected.');
    const started = new Date(now()).toISOString();
    let id = await setting('second_copy_id');
    if (!id) { id = crypto.randomUUID(); await save('second_copy_id', id); }
    const before = await readInfo();
    if (await isForeign(before)) {
      // Another setup's copy is moved aside whole, so its files are never mixed with or replaced by ours.
      const aside = path.join(dir, `earlier-${started.replace(/[:.]/g, '-')}`);
      await fsp.mkdir(aside);
      for (const name of ['database', ...FOLDERS, INFO]) {
        await fsp.rename(path.join(dir, name), path.join(aside, name)).catch((err) => { if (!isGone(err)) throw err; });
      }
    }

    const databases = path.join(dir, 'database');
    await fsp.mkdir(databases, { recursive: true });
    const name = `filamentmanager_${started.slice(0, 10)}.zip`;
    await zipDatabase(path.join(databases, `${name}.part`));
    await fsp.rename(path.join(databases, `${name}.part`), path.join(databases, name));

    const [source, copied] = [await listAll(dataDir), await listAll(dir)];
    const stale = Object.keys(source).filter((f) => isStale(source[f], copied[f]));
    progress.total = stale.length;
    for (const file of stale) {
      try {
        await copyFile(path.join(dataDir, file), path.join(dir, file), source[file]);
      } catch (err) {
        if (!isGone(err) || fs.existsSync(path.join(dataDir, file))) throw err; // deleted in the app meanwhile
        delete source[file];
      }
      progress.done += 1;
    }

    // Files deleted in the app are kept for a while, in case that was a mistake.
    const missing = {};
    for (const file of Object.keys(copied).filter((f) => !source[f])) {
      const since = before?.id === id && before.missing?.[file] ? before.missing[file] : started;
      if (now() - Date.parse(since) >= KEEP_DELETED) await fsp.rm(path.join(dir, file), { force: true });
      else missing[file] = since;
    }
    const old = (await fsp.readdir(databases)).filter((n) => DB_ZIP.test(n)).sort().slice(0, -KEEP_DATABASES);
    for (const n of old) await fsp.rm(path.join(databases, n), { force: true });

    const stats = Object.values(source);
    const info = { id, last: started, files: stats.length, bytes: stats.reduce((n, s) => n + s.size, 0), missing };
    const infoPath = path.join(dir, INFO);
    await fsp.writeFile(`${infoPath}.part`, JSON.stringify(info));
    await fsp.rename(`${infoPath}.part`, infoPath);
    await save('second_copy_last', started);
    console.log(`[SECOND COPY] Done: ${stale.length} new or changed of ${stats.length} files.`);
  });

  /** Brings back every file, then hands the database zip to `restoreDatabase`, which restarts the app. */
  const restore = (restoreDatabase) => run('restore', async (progress) => {
    const zip = isConnected() && await newestDatabase();
    if (!zip) throw problem('There is no copy to restore.');
    const [here, copied] = [await listAll(dataDir), await listAll(dir)];
    const { missing = {} } = (await readInfo()) || {};
    const wanted = Object.keys(copied).filter((f) => !missing[f] && here[f]?.size !== copied[f].size);
    progress.total = wanted.length;
    for (const file of wanted) {
      await copyFile(path.join(dir, file), path.join(dataDir, file), copied[file]);
      progress.done += 1;
    }
    await restoreDatabase(zip);
  });

  /** Called every hour: copies once a day, and says so when copies have stopped working. */
  async function check() {
    try {
      if (job) return;
      const last = await setting('second_copy_last');
      const connected = isConnected();
      if (!connected && !last) return; // never set up
      if (connected) {
        const info = await readInfo().catch(() => null);
        if (await isForeign(info)) return; // the owner decides whether to restore it or replace it
        if (info?.last && now() - Date.parse(info.last) < COPY_EVERY) return;
        if (await copy()) return;
      }
      if (alerted || (last && now() - Date.parse(last) < ALERT_AFTER)) return;
      alerted = true;
      await sendAlert('backup', {
        title: 'Backup copy not working', body: connected ? error : 'The backup folder is no longer connected.',
        url: '/settings', tag: 'backup',
      });
    } catch (err) {
      console.error('[SECOND COPY] Check failed:', err.message);
    }
  }

  return { status, copy, restore, check, isBusy: () => !!job, isConnected };
}

module.exports = { createSecondCopy };
