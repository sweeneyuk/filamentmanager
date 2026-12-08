const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-pf-'));
process.env.FM_DATA_DIR = dataDir;

const AdmZip = require('adm-zip');
const ftp = require('basic-ftp');

// Fake printer storage: remote path -> local file
const remote = {};
let downloads = 0;
ftp.Client.prototype.access = async function () {};
ftp.Client.prototype.close = function () {};
ftp.Client.prototype.size = async function (p) { if (remote[p]) return 1; throw new Error('550'); };
ftp.Client.prototype.list = async function () { return []; };
ftp.Client.prototype.downloadTo = async function (local, p) {
  if (!remote[p]) throw new Error('550');
  downloads++;
  fs.copyFileSync(remote[p], local);
};

const dbm = require('../database');
const { savePrintFile, loadUsage, printFileAbsPath, downloadName } = require('../printFile');

const printer = { ip: '1.2.3.4', access_code: 'x' };
const gpm = 1.26 * Math.PI * (1.75 / 2) ** 2 / 1000;
const gcode = (mm) => ['; filament_density: 1.26', 'M83', 'M620 S0A', `G1 X1 E${mm}`, 'M73 L1', `G1 X1 E${mm}`].join('\n');
const sliceInfo = (plates) => `<config>${plates.map(([i, g]) =>
  `<plate><metadata key="index" value="${i}"/><filament id="1" type="PLA" used_g="${g}"/></plate>`).join('')}</config>`;

function make3mf(name, entries) {
  const zip = new AdmZip();
  for (const [k, v] of Object.entries(entries)) zip.addFile(k, Buffer.from(v));
  const p = path.join(dataDir, name);
  zip.writeZip(p);
  return p;
}

async function newArchive() {
  const r = await dbm.runQuery("INSERT INTO archives (print_name, status) VALUES ('t', 'In Progress')");
  return r.lastID;
}

test.before(async () => { await dbm.initDb(); });

test('saves the file once and caches the usage table', async () => {
  remote['/cache/a.gcode.3mf'] = make3mf('a.3mf', {
    'Metadata/plate_1.gcode': gcode(100), 'Metadata/slice_info.config': sliceInfo([[1, 0.6]]), 'Metadata/plate_1.png': 'png1',
  });
  const id = await newArchive();
  downloads = 0;
  const r = await savePrintFile(printer, { gcodeFile: '/cache/a.gcode.3mf', subtaskName: 'a', archiveId: id });
  assert.equal(downloads, 1);
  assert.equal(r.filePath, `/prints/${id}.gcode.3mf`);
  assert.ok(fs.existsSync(path.join(dataDir, 'prints', `${id}.gcode.3mf`)));
  assert.ok(Math.abs(r.table.totals[0] - 200 * gpm) < 1e-6);
  assert.deepEqual(r.slicer.weights, [0.6]);
  assert.equal(r.thumbnailBuffer.toString(), 'png1');
  assert.ok(Math.abs(loadUsage(id).totals[0] - 200 * gpm) < 1e-6);
  const row = await dbm.getQuery('SELECT print_file_path FROM archives WHERE id = ?', [id]);
  assert.equal(row.print_file_path, `/prints/${id}.gcode.3mf`);
});

test('uses plate_<n>.gcode for the detected plate', async () => {
  remote['/cache/b.gcode.3mf'] = make3mf('b.3mf', {
    'Metadata/plate_1.gcode': gcode(100), 'Metadata/plate_2.gcode': gcode(300),
    'Metadata/slice_info.config': sliceInfo([[1, 0.6], [2, 1.8]]),
  });
  const id = await newArchive();
  const r = await savePrintFile(printer, { gcodeFile: '/data/Metadata/plate_2.gcode', subtaskName: 'b', archiveId: id });
  // gcode_file names the plate but not the 3MF; found by subtask name
  assert.ok(r.table, 'table parsed');
  assert.ok(Math.abs(r.table.totals[0] - 600 * gpm) < 1e-6);
  assert.deepEqual(r.slicer.weights, [1.8]);
});

test('falls back to the only plate_*.gcode when the plate is unknown', async () => {
  remote['/cache/c.gcode.3mf'] = make3mf('c.3mf', { 'Metadata/plate_3.gcode': gcode(50) });
  const id = await newArchive();
  const r = await savePrintFile(printer, { gcodeFile: '/cache/c.gcode.3mf', subtaskName: 'c', archiveId: id });
  assert.ok(Math.abs(r.table.totals[0] - 100 * gpm) < 1e-6);
});

test('plain .gcode on the printer is saved and parsed', async () => {
  const p = path.join(dataDir, 'd.gcode');
  fs.writeFileSync(p, gcode(10));
  remote['/cache/d.gcode'] = p;
  const id = await newArchive();
  const r = await savePrintFile(printer, { gcodeFile: '/cache/d.gcode', subtaskName: 'd', archiveId: id });
  assert.equal(r.filePath, `/prints/${id}.gcode`);
  assert.ok(Math.abs(r.table.totals[0] - 20 * gpm) < 1e-6);
});

test('no file on printer gives filePath null and table null', async () => {
  const id = await newArchive();
  const r = await savePrintFile(printer, { gcodeFile: '/cache/missing.3mf', subtaskName: 'zzz-missing', archiveId: id });
  assert.equal(r.filePath, null);
  assert.equal(r.table, null);
});

test('printFileAbsPath rejects ../ paths', () => {
  assert.equal(printFileAbsPath('/prints/../../etc/passwd'), null);
  assert.equal(printFileAbsPath('/prints/5.gcode.3mf'), path.join(dataDir, 'prints', '5.gcode.3mf'));
});

test('downloadName keeps safe characters and adds the extension', () => {
  assert.equal(downloadName('Gridfinity 2x2x3 - scan 1128_1', '/prints/1.gcode.3mf'), 'Gridfinity 2x2x3 - scan 1128_1.gcode.3mf');
  assert.equal(downloadName('a/b:c', '/prints/1.gcode.3mf'), 'abc.gcode.3mf');
  assert.equal(downloadName('', '/prints/1.gcode'), 'print.gcode');
});

const fakeRes = () => {
  const r = { statusCode: 200, body: null, downloaded: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.download = (abs, name) => { r.downloaded = { abs, name }; return r; };
  return r;
};

test('sendPrintFile downloads the saved file under the print name', async () => {
  const { sendPrintFile } = require('../printFile');
  const id = await newArchive();
  fs.mkdirSync(path.join(dataDir, 'prints'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'prints', `${id}.gcode.3mf`), 'x');
  await dbm.runQuery("UPDATE archives SET print_name = 'Gridfinity 2x2x3', print_file_path = ? WHERE id = ?", [`/prints/${id}.gcode.3mf`, id]);
  const res = fakeRes();
  await sendPrintFile({ params: { id: String(id) } }, res);
  assert.deepEqual(res.downloaded, { abs: path.join(dataDir, 'prints', `${id}.gcode.3mf`), name: 'Gridfinity 2x2x3.gcode.3mf' });
});

test('sendPrintFile returns 404 when the print has no saved file', async () => {
  const { sendPrintFile } = require('../printFile');
  const id = await newArchive();
  const res = fakeRes();
  await sendPrintFile({ params: { id: String(id) } }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.downloaded, null);
});

test('deletePrintFiles removes the file and its usage cache', async () => {
  const { deletePrintFiles } = require('../printFile');
  const d = path.join(dataDir, 'prints');
  fs.writeFileSync(path.join(d, '900.gcode.3mf'), 'x');
  fs.writeFileSync(path.join(d, '900.usage.json'), '{}');
  deletePrintFiles(900, '/prints/900.gcode.3mf');
  assert.ok(!fs.existsSync(path.join(d, '900.gcode.3mf')));
  assert.ok(!fs.existsSync(path.join(d, '900.usage.json')));
});
