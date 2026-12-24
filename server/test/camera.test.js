const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.FM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-camera-'));
let connections = 0;
const origLoad = Module._load;
Module._load = function (req) {
  if (req === './liveCamera') return { currentImage: () => Buffer.from('end photo'), nextFrame: async () => { connections += 1; return { image: Buffer.from('live') }; } };
  return origLoad.apply(this, arguments);
};
const { captureCameraSnapshot, takePicture } = require('../camera');

test('an alert at the end of a print uses the photo being taken, not a second connection', async () => {
  const printer = { id: 1, ip: '1.2.3.4', access_code: 'code' };
  const id = 987654321;
  try {
    const saving = captureCameraSnapshot(printer, id);
    assert.equal((await takePicture(printer)).toString(), 'end photo');
    assert.equal(connections, 0);
    await saving;
    assert.equal((await takePicture(printer)).toString(), 'live');
    assert.equal((await takePicture({ ...printer, id: 2 })).toString(), 'live');
  } finally {
    fs.rmSync(path.join(__dirname, '../data/media', `${id}_photo.jpg`), { force: true });
  }
});

test.after(() => { setTimeout(() => process.exit(0), 50); });
