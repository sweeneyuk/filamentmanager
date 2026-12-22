const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const sqlite3 = require('sqlite3');

const { LIMITS, readEntry } = require('./security');

const dataDir = process.env.FM_DATA_DIR || path.join(__dirname, 'data');
const backupsDir = path.join(dataDir, 'backups');
const dbPath = path.join(dataDir, 'filamentmanager.db');

if (!fs.existsSync(backupsDir)) {
  fs.mkdirSync(backupsDir, { recursive: true });
}

const run = (conn, method, ...args) => new Promise((resolve, reject) => {
  conn[method](...args, (err, result) => (err ? reject(err) : resolve(result)));
});
const open = (file) => new Promise((resolve, reject) => {
  const conn = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve(conn)));
});

// Work folders left by a backup that was cut short, for example by a restart.
for (const name of fs.readdirSync(dataDir).filter((n) => /^(snapshot|copying)-\w{6}$/.test(n))) {
  fs.rmSync(path.join(dataDir, name), { recursive: true, force: true });
}

/**
 * Zips a snapshot of the live database. The snapshot is taken by SQLite itself, so it is complete
 * even when the app is writing at that moment, and it is checked before it counts as a backup.
 * @param {string} zipPath Where to write the zip.
 */
const zipDatabase = async (zipPath) => {
  if (!fs.existsSync(dbPath)) throw new Error('Database file not found.');
  const work = fs.mkdtempSync(path.join(dataDir, 'snapshot-'));
  try {
    const snapshot = path.join(work, 'filamentmanager.db');
    const live = await open(dbPath);
    try {
      live.configure('busyTimeout', 10000);
      await run(live, 'run', 'VACUUM INTO ?', [snapshot]);
    } finally { await run(live, 'close'); }
    const copy = await open(snapshot);
    try {
      const { quick_check: result } = await run(copy, 'get', 'PRAGMA quick_check');
      if (result !== 'ok') throw new Error(`The database is damaged: ${result}`);
    } finally { await run(copy, 'close'); }
    const zip = new AdmZip();
    zip.addLocalFile(snapshot);
    zip.writeZip(zipPath);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
};

/**
 * Creates a zip backup of the database.
 * @returns {Promise<string>} The filename of the created backup.
 */
const createBackup = async () => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFilename = `backup_${timestamp}.zip`;
  await zipDatabase(path.join(backupsDir, backupFilename));
  return backupFilename;
};

/**
 * Prunes old backups to maintain the retention count.
 * @param {number} retentionCount Number of backups to keep.
 */
const pruneBackups = (retentionCount) => {
  if (retentionCount <= 0) return;
  
  const files = fs.readdirSync(backupsDir)
    .filter(f => f.startsWith('backup_') && f.endsWith('.zip'))
    .map(f => ({ name: f, time: fs.statSync(path.join(backupsDir, f)).mtime.getTime() }))
    .sort((a, b) => b.time - a.time);

  if (files.length > retentionCount) {
    const toDelete = files.slice(retentionCount);
    for (const file of toDelete) {
      try {
        fs.unlinkSync(path.join(backupsDir, file.name));
        console.log(`[Backup] Pruned old backup: ${file.name}`);
      } catch (err) {
        console.error(`[Backup] Failed to prune ${file.name}:`, err.message);
      }
    }
  }
};

/**
 * Checks if an auto backup is due and runs it.
 * @param {object} db The sqlite3 database connection to read/write settings.
 */
const autoBackupCheck = (db) => {
  db.all('SELECT key, value FROM settings WHERE key IN ("auto_backup_enabled", "auto_backup_interval_days", "auto_backup_retention", "last_auto_backup_time")', async (err, rows) => {
    if (err || !rows) return;
    
    const settings = {};
    rows.forEach(r => settings[r.key] = r.value);

    if (settings.auto_backup_enabled !== 'true') return;

    const intervalDays = parseInt(settings.auto_backup_interval_days || '1', 10);
    const retentionCount = parseInt(settings.auto_backup_retention || '5', 10);
    const lastTime = settings.last_auto_backup_time ? new Date(settings.last_auto_backup_time).getTime() : 0;
    const now = Date.now();
    const msInDay = 24 * 60 * 60 * 1000;

    if (now - lastTime >= intervalDays * msInDay) {
      console.log(`[Backup] Running scheduled auto-backup (Interval: ${intervalDays} days)`);
      try {
        await createBackup();
        pruneBackups(retentionCount);
        db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['last_auto_backup_time', new Date().toISOString()]);
      } catch (backupErr) {
        console.error(`[Backup] Auto-backup failed:`, backupErr.message);
      }
    }
  });
};

/**
 * Safely restores a backup zip by closing the DB, overwriting the file, and restarting.
 * @param {string} zipPath Path to the uploaded zip file
 * @param {object} db Active sqlite database instance
 */
const restoreBackup = (zipPath, db) => {
  return new Promise((resolve, reject) => {
    try {
      const zip = new AdmZip(zipPath);
      const zipEntries = zip.getEntries();
      
      const dbEntry = zipEntries.find(e => e.entryName === 'filamentmanager.db');
      if (!dbEntry) {
        return reject(new Error('Invalid backup file: filamentmanager.db not found inside zip.'));
      }

      // Read it first, so a damaged or oversized file is refused while the live database is still open.
      const data = readEntry(dbEntry, LIMITS.backupDatabase);
      if (data.subarray(0, 15).toString('latin1') !== 'SQLite format 3') {
        return reject(new Error('Invalid backup file: it does not contain a SQLite database.'));
      }

      console.log('[Backup] Valid backup file detected. Closing active database connection...');
      
      // Close DB safely before overwriting
      db.close((err) => {
        if (err) {
          console.error('[Backup] Failed to close database:', err.message);
          return reject(err);
        }

        console.log('[Backup] Database closed. Extracting backup...');
        try {
          // Extract the db file directly to the data directory, overwriting the existing one
          fs.writeFileSync(`${dbPath}.restoring`, data);
          fs.renameSync(`${dbPath}.restoring`, dbPath);
          console.log('[Backup] Restore complete. Triggering server restart.');
          
          resolve();
          
          // Small delay to allow the HTTP response to be sent before dying
          setTimeout(() => {
            process.exit(0);
          }, 1000);
        } catch (extractErr) {
          console.error('[Backup] Extraction failed:', extractErr.message);
          reject(extractErr);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
};

module.exports = {
  dataDir,
  zipDatabase,
  createBackup,
  pruneBackups,
  autoBackupCheck,
  restoreBackup,
  backupsDir
};
