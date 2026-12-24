const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { db } = require('./database');
const { currentImage, nextFrame } = require('./liveCamera');

const getSetting = (key) => {
  return new Promise((resolve, reject) => {
    db.get('SELECT value FROM settings WHERE key = ?', [key], (err, row) => {
      if (err) return reject(err);
      resolve(row ? row.value : null);
    });
  });
};

const saveArchivePhoto = async (printer, archiveId) => {
  const ip = printer.ip;
  const accessCode = printer.access_code;
  
  if (!ip || !accessCode) {
    throw new Error('Printer IP or Access Code not configured');
  }

  const safeArchiveId = parseInt(archiveId, 10);
  if (isNaN(safeArchiveId)) {
    throw new Error('Invalid archive ID');
  }

  const mediaDir = path.join(__dirname, 'data', 'media');
  if (!fs.existsSync(mediaDir)) {
    fs.mkdirSync(mediaDir, { recursive: true });
  }

  const localPhotoPath = path.join(mediaDir, `${safeArchiveId}_photo.jpg`);
  const rtspUrl = `rtsps://bblp:${accessCode}@${ip}:322/streaming/live/1`;
  const args = [
    '-y',
    '-tls_verify', '0',
    '-rtsp_transport', 'tcp',
    '-i', rtspUrl,
    '-vframes', '1',
    '-update', '1',
    localPhotoPath
  ];

  // Somebody is watching the live picture: use that instead of opening a second connection.
  const live = currentImage(printer.id);
  if (live) {
    fs.writeFileSync(localPhotoPath, live);
    console.log(`[RTSP] Saved the live picture as ${localPhotoPath}`);
    return `/media/${safeArchiveId}_photo.jpg`;
  }

  const maxRetries = 3;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    console.log(`[RTSP] Attempting to capture camera snapshot for archive ${safeArchiveId} (Attempt ${attempt}/${maxRetries})...`);
    
    try {
      await new Promise((resolve, reject) => {
        execFile('ffmpeg', args, { timeout: 15000 }, (error, stdout, stderr) => {
          if (error) {
            reject(error);
          } else if (fs.existsSync(localPhotoPath)) {
            resolve();
          } else {
            reject(new Error('FFmpeg completed but file was not created'));
          }
        });
      });
      
      console.log(`[RTSP] Successfully captured snapshot to ${localPhotoPath}`);
      return `/media/${safeArchiveId}_photo.jpg`;
    } catch (err) {
      console.error(`[RTSP] Attempt ${attempt} failed: ${err.message}`);
      if (attempt < maxRetries) {
        console.log(`[RTSP] Waiting 5 seconds before retrying...`);
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }

  console.error(`[RTSP] Failed to capture snapshot after ${maxRetries} attempts.`);
  return null;
};

// The end-of-print photo being taken right now, by printer id.
const photosUnderway = new Map();
const captureCameraSnapshot = (printer, archiveId) => {
  const photo = saveArchivePhoto(printer, archiveId);
  photosUnderway.set(printer.id, photo);
  const done = () => { if (photosUnderway.get(printer.id) === photo) photosUnderway.delete(printer.id); };
  photo.then(done, done);
  return photo;
};

/** One picture from the camera as a JPEG, or null. Shares the end-of-print photo instead of connecting twice. */
const takePicture = async (printer) => {
  const photo = photosUnderway.get(printer.id);
  if (photo) {
    const saved = await photo.catch(() => null);
    return saved ? fs.promises.readFile(path.join(__dirname, 'data', saved)) : null;
  }
  return (await nextFrame(printer)).image || null;
};

const extractFrameFromMp4 = (mp4Path, outputPath) => {
  return new Promise((resolve) => {
    // Extract the very last frame using -sseof -1 and pull 1 frame
    const args = [
      '-y',
      '-sseof', '-1',
      '-i', mp4Path,
      '-update', '1',
      '-vframes', '1',
      '-q:v', '2',
      outputPath
    ];
    
    console.log(`[FFMPEG] Extracting fallback frame from MP4...`);
    execFile('ffmpeg', args, { timeout: 10000 }, (error) => {
      if (error) {
        console.error(`[FFMPEG] MP4 extraction error: ${error.message}`);
        // Fallback again: just grab a frame from the middle if sseof fails on some files
        const fallbackArgs = ['-y', '-i', mp4Path, '-vframes', '1', '-q:v', '2', outputPath];
        execFile('ffmpeg', fallbackArgs, { timeout: 10000 }, (err2) => {
          if (err2 || !fs.existsSync(outputPath)) return resolve(null);
          resolve(outputPath);
        });
        return;
      }
      
      if (fs.existsSync(outputPath)) {
        resolve(outputPath);
      } else {
        resolve(null);
      }
    });
  });
};

module.exports = {
  captureCameraSnapshot,
  takePicture,
  extractFrameFromMp4
};
