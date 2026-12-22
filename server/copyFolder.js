// The full copy kept in an ordinary folder. copyDrive.js offers the same methods for Google Drive.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const isGone = (err) => err.code === 'ENOENT';

// Every ordinary file under root/folder, as { 'media/1_photo.jpg': { size, mtimeMs } }.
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

// Written beside the target and renamed, so a copy that is cut short never replaces a good file.
async function writeSafely(to, write) {
  const part = `${to}.part`;
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await write(part);
    await fsp.rename(part, to);
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
}

const setTime = (file, mtimeMs) => fsp.utimes(file, new Date(mtimeMs), new Date(mtimeMs)).catch(() => {}); // some network shares refuse this

const copyFile = (from, to, { mtimeMs }) => writeSafely(to, async (part) => {
  await fsp.copyFile(from, part);
  await setTime(part, mtimeMs);
});

const PROBLEMS = {
  ENOSPC: 'The backup folder is full.',
  EDQUOT: 'The backup folder is full.',
  EACCES: "The app isn't allowed to write to the backup folder.",
  EPERM: "The app isn't allowed to write to the backup folder.",
  EROFS: 'The backup folder is read-only.',
};

function createFolderStore(dir = process.env.FM_BACKUP_DIR || '/backup') {
  const at = (rel) => path.join(dir, rel);
  return {
    isConnected: async () => { try { return (await fsp.stat(dir)).isDirectory(); } catch { return false; } },
    explain: (err) => PROBLEMS[err.code],
    list: (folder) => listFiles(dir, folder),
    put: (rel, from, stats) => copyFile(from, at(rel), stats),
    get: (rel, to, stats) => copyFile(at(rel), to, stats),
    remove: (rel) => fsp.rm(at(rel), { force: true }),
    readText: async (rel) => { try { return await fsp.readFile(at(rel), 'utf8'); } catch (err) { if (isGone(err)) return null; throw err; } },
    writeText: (rel, text) => writeSafely(at(rel), (part) => fsp.writeFile(part, text)),
    // Moves everything out of the way, whole, into one folder.
    setAside: async (label, names) => {
      await fsp.mkdir(at(label));
      for (const name of names) {
        await fsp.rename(at(name), at(`${label}/${name}`)).catch((err) => { if (!isGone(err)) throw err; });
      }
    },
    details: async (dataDir) => ({ sameDrive: (await fsp.stat(dir)).dev === (await fsp.stat(dataDir)).dev }),
  };
}

module.exports = { createFolderStore, listFiles, writeSafely, setTime, isGone };
