// Keeps each print's sliced file and its G-code usage table under <data>/prints.
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { runQuery, getQuery } = require('./database');
const { connectFtp, findRemotePrintFile, detectPlateNumber, slicerWeightsFromZip } = require('./ftp');
const { extract3mfThumbnailBuffer } = require('./3mfUtils');
const { parseGcodeUsage } = require('./gcodeUsage');

const dataDir = () => process.env.FM_DATA_DIR || path.join(__dirname, 'data');
const printsDir = () => {
  const d = path.join(dataDir(), 'prints');
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
};
const usagePath = (archiveId) => path.join(printsDir(), `${archiveId}.usage.json`);

const EMPTY = { filePath: null, table: null, slicer: null, thumbnailBuffer: null };

// Pick the plate's G-code inside a sliced 3MF.
function plateGcodeEntry(zip, plateNumber) {
  const gcodes = zip.getEntries().filter((e) => /^Metadata\/plate_\d+\.gcode$/i.test(e.entryName));
  if (gcodes.length === 0) return null;
  if (plateNumber) {
    const exact = gcodes.find((e) => e.entryName.toLowerCase() === `metadata/plate_${plateNumber}.gcode`);
    if (exact) return exact;
  }
  if (gcodes.length === 1) return gcodes[0];
  return gcodes.find((e) => e.entryName.toLowerCase() === 'metadata/plate_1.gcode') || gcodes[0];
}

function slicerWeightsFromGcode(text) {
  const m = text.match(/;\s*filament used \[g\]\s*=\s*([\d.,\s]+)/i);
  if (!m) return null;
  const weights = m[1].split(',').map((s) => parseFloat(s.trim())).filter((n) => !Number.isNaN(n));
  return weights.length ? { weights, filaments: null, layerMap: null, layerCounts: null } : null;
}

/**
 * Download the print's file from the printer once, keep it, parse its usage table.
 * Returns { filePath, table, slicer, thumbnailBuffer }; all null when the printer has no matching file.
 */
async function savePrintFile(printer, { gcodeFile, subtaskName, fileName, archiveId }) {
  let client;
  try {
    client = await connectFtp(printer);
    const remotePath = await findRemotePrintFile(client, gcodeFile, subtaskName, fileName);
    if (!remotePath) { client.close(); return { ...EMPTY }; }

    const isGcode = remotePath.toLowerCase().endsWith('.gcode');
    const ext = isGcode ? '.gcode' : '.gcode.3mf';
    const localPath = path.join(printsDir(), `${archiveId}${ext}`);
    await client.downloadTo(localPath, remotePath);
    client.close();
    client = null;

    let table = null;
    let slicer = null;
    let thumbnailBuffer = null;
    if (isGcode) {
      const text = fs.readFileSync(localPath, 'utf8');
      table = parseGcodeUsage(text);
      slicer = slicerWeightsFromGcode(text);
    } else {
      const zip = new AdmZip(localPath);
      const plate = detectPlateNumber(gcodeFile, subtaskName);
      const entry = plateGcodeEntry(zip, plate);
      if (entry) table = parseGcodeUsage(entry.getData().toString('utf8'));
      const platePicked = plate || (entry ? parseInt(entry.entryName.match(/plate_(\d+)/i)[1], 10) : 1);
      slicer = slicerWeightsFromZip(zip, platePicked);
      thumbnailBuffer = extract3mfThumbnailBuffer(zip, platePicked);
    }

    fs.writeFileSync(usagePath(archiveId), JSON.stringify({ ...(table || {}), slicer }));
    const filePath = `/prints/${archiveId}${ext}`;
    await runQuery('UPDATE archives SET print_file_path = ? WHERE id = ?', [filePath, archiveId]);
    console.log(`[PrintFile] Saved ${remotePath} as ${filePath} (${table ? 'G-code usage parsed' : 'no G-code found'})`);
    return { filePath, table, slicer, thumbnailBuffer };
  } catch (err) {
    if (client) client.close();
    console.error('[PrintFile] Failed to save print file:', err.message);
    return { ...EMPTY };
  }
}

function loadUsage(archiveId) {
  try {
    return JSON.parse(fs.readFileSync(usagePath(archiveId), 'utf8'));
  } catch (_) {
    return null;
  }
}

// Resolve a stored "/prints/..." path inside the data dir; null if it escapes.
function printFileAbsPath(relPath) {
  if (!relPath) return null;
  const base = path.resolve(dataDir());
  const abs = path.resolve(path.join(base, relPath.replace(/^\/+/, '')));
  return abs.startsWith(path.join(base, 'prints') + path.sep) ? abs : null;
}

function downloadName(printName, relPath) {
  const ext = String(relPath || '').toLowerCase().endsWith('.gcode') ? '.gcode' : '.gcode.3mf';
  const safe = String(printName || '').replace(/[^A-Za-z0-9 ._-]/g, '').trim();
  return `${safe || 'print'}${ext}`;
}

function deletePrintFiles(archiveId, relPath) {
  for (const p of [printFileAbsPath(relPath), usagePath(archiveId)]) {
    if (p && fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch (e) { console.error('[PrintFile] Delete failed:', e.message); }
    }
  }
}

// GET /api/archives/:id/file — the print's saved sliced file, named after the print.
async function sendPrintFile(req, res) {
  const row = await getQuery('SELECT print_name, print_file_path FROM archives WHERE id = ?', [req.params.id]).catch(() => null);
  const abs = row ? printFileAbsPath(row.print_file_path) : null;
  if (!abs || !fs.existsSync(abs)) return res.status(404).json({ error: 'No saved file for this print' });
  return res.download(abs, downloadName(row.print_name, row.print_file_path));
}

module.exports = { savePrintFile, loadUsage, printFileAbsPath, downloadName, deletePrintFiles, sendPrintFile };
