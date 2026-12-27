// Model pictures for prints, saved in the media folder.
const fs = require('fs');
const path = require('path');
const { allQuery } = require('./database');

const dataDir = () => process.env.FM_DATA_DIR || path.join(__dirname, 'data');

const writeThumbnail = (buffer) => {
  const dir = path.join(dataDir(), 'media');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${Date.now()}_thumbnail.png`;
  fs.writeFileSync(path.join(dir, name), buffer);
  return `/media/${name}`;
};

/**
 * A print started on the printer's screen runs from internal storage, which the app can't read.
 * If the same plate was printed before, copy that print's picture. Returns the new path, or null.
 */
async function reuseThumbnail({ printerId, name, plate, archiveId }) {
  if (!name || name === 'Unknown Print') return null;
  const rows = await allQuery(`
    SELECT thumbnail_path FROM archives
    WHERE printer_id = ? AND print_name = ? AND id != ? AND thumbnail_path IS NOT NULL
      AND (plate_number IS NULL OR ? IS NULL OR plate_number = ?)
    ORDER BY plate_number IS NULL, id DESC
  `, [printerId, name, archiveId, plate, plate]);
  for (const row of rows) {
    const file = path.join(dataDir(), 'media', path.basename(row.thumbnail_path));
    if (fs.existsSync(file)) return writeThumbnail(fs.readFileSync(file)); // a copy, so deleting either print keeps the other's
  }
  return null;
}

module.exports = { writeThumbnail, reuseThumbnail };
