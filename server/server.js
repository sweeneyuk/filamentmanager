const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const AdmZip = require('adm-zip');
const { db, initDb, populateDefaults, allQuery, getQuery, runQuery } = require('./database');
const { sendAlert } = require('./push');
const { connectMqtt, getAmsStatus, getPrintState, assignSpoolToTray, setIo } = require('./mqtt');
const { setBroadcastIo, broadcastSpoolUpdated, broadcastSpoolAdded, broadcastSpoolDeleted, broadcastArchiveUpdated, broadcastArchiveDeleted } = require('./broadcast');
const { getBambuVariantId } = require('./bambuCatalog');
const { serveCamera } = require('./liveCamera');
const { findTimelapse, findTimelapsesRoute } = require('./timelapse');
const { redactUrl } = require('./redact');
const { LIMITS, HA_TOKEN_NEEDED, trustProxySetting, securityHeaders, readEntry, sendsSavedTokenElsewhere, errorHandler } = require('./security');
const { resolveVariantId } = require('./geminiVariant');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const port = parseInt(process.env.FM_PORT || '3000', 10);

const server = http.createServer(app);

app.disable('x-powered-by');
app.set('trust proxy', trustProxySetting());

const customDomain = process.env.DOMAIN 
  ? (process.env.DOMAIN.startsWith('http') ? process.env.DOMAIN : `https://${process.env.DOMAIN}`) 
  : 'https://fm.msglover.me';

const allowedOrigins = [customDomain, 'http://localhost:5173', 'http://localhost:3000'];

const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  }
});

const { authenticateToken, authenticateSocket, hasUsers } = require('./auth');
const { announceSetupCode } = require('./setupCode');

io.use(authenticateSocket);
app.set('io', io);

setIo(io);
setBroadcastIo(io);

io.on('connection', (socket) => {
  const { getPrintState, getAmsStatus } = require('./mqtt');
  
  // Immediately send latest print states to the new client
  const states = getPrintState();
  for (const pid of Object.keys(states)) {
    socket.emit('print_state_update', { printer_id: pid, state: states[pid] });
  }

  // Immediately send latest AMS status to the new client
  const amsStates = getAmsStatus();
  for (const pid of Object.keys(amsStates)) {
    socket.emit('ams_update', { printer_id: pid, ams: amsStates[pid] });
  }

  serveCamera(socket);
});

// Middleware
app.use(securityHeaders());
app.use(cors({ origin: allowedOrigins }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  console.log(`[ACCESS] ${req.method} ${redactUrl(req.url)}`);
  next();
});

const { createSecondCopy } = require('./secondCopy');
const { createGoogleDrive } = require('./googleDrive');
const { createDriveRoutes } = require('./driveRoutes');
const authRoutes = require('./authRoutes');
const printersRoutes = require('./printersRoutes');

// Auth routes (unprotected)
app.use('/api/auth', authRoutes);

// Full copies: a second folder and Google Drive. Google sends the browser back to an open route.
const drive = createGoogleDrive({ getQuery, runQuery });
const driveCopy = createSecondCopy({ getQuery, runQuery, sendAlert, place: 'drive', store: drive.store });
const driveRoutes = createDriveRoutes({ drive, driveCopy });
app.use('/api/google-drive', driveRoutes.open);

// Pictures in alerts
const pushRoutes = require('./pushRoutes');
app.use('/api/push', pushRoutes.openRouter);

// Protect all other API routes
app.use('/api', authenticateToken);

// Serve React static files in production
app.use(express.static(path.join(__dirname, '../client/dist')));

// Initialize DB and connect MQTT
initDb().then(async () => {
  populateDefaults();
  connectMqtt();
  if (!(await hasUsers())) announceSetupCode();
}).catch(console.error);

// API Endpoints
app.use('/api/printers', authenticateToken, printersRoutes);
app.use('/api/push', pushRoutes.router);

const { autoBackupCheck, createBackup, restoreBackup, backupsDir } = require('./backup');

// Start auto-backup check interval (runs every 1 hour)
setInterval(() => autoBackupCheck(db), 60 * 60 * 1000);
// Check once on startup
setTimeout(() => autoBackupCheck(db), 5000);

// Full copies, once a day (checked every hour). One after the other, to go easy on the disk.
const secondCopy = createSecondCopy({ getQuery, runQuery, sendAlert });
const checkCopies = async () => { await secondCopy.check(); await driveCopy.check(); };
setInterval(checkCopies, 60 * 60 * 1000);
setTimeout(checkCopies, 60 * 1000);

// Set up multer for restore uploads
const uploadBackup = multer({
  dest: path.join(process.env.FM_DATA_DIR || path.join(__dirname, 'data'), 'temp'),
  limits: { fileSize: LIMITS.backupUpload }
});

// --- Backup Routes ---
app.get('/api/backups', (req, res) => {
  try {
    if (!fs.existsSync(backupsDir)) {
      return res.json([]);
    }
    const files = fs.readdirSync(backupsDir)
      .filter(f => f.endsWith('.zip'))
      .map(f => {
        const stats = fs.statSync(path.join(backupsDir, f));
        return { name: f, size: stats.size, time: stats.mtime.getTime() };
      })
      .sort((a, b) => b.time - a.time);
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/backups/manual', async (req, res) => {
  try {
    const filename = await createBackup();
    res.json({ success: true, filename });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The current database is kept as an ordinary backup first, in case the wrong one was picked.
const replaceDatabase = async (zipPath) => {
  await createBackup().catch((err) => console.error('[Backup] Could not keep the current database:', err.message));
  return restoreBackup(zipPath, db);
};

app.post('/api/backups/restore', uploadBackup.single('backup'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No backup file provided' });
  }
  
  try {
    await replaceDatabase(req.file.path);
    // Delete temp file (though it gets overwritten or we restart anyway)
    fs.unlinkSync(req.file.path);
    res.json({ success: true, message: 'Restore complete. Server restarting.' });
  } catch (err) {
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/backups/download/:filename', (req, res) => {
  const filename = req.params.filename;
  if (!filename.endsWith('.zip') || filename.includes('/') || filename.includes('\\')) {
    return res.status(400).json({ error: 'Invalid filename' });
  }
  const filePath = path.join(backupsDir, filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Backup not found' });
  }
  res.download(filePath);
});

app.get('/api/second-copy', async (req, res) => res.json(await secondCopy.status()));
app.use('/api/google-drive', driveRoutes.router);

// Both answer at once; the page follows progress through the status above.
for (const [base, copy, notConnected] of [
  ['/api/second-copy', secondCopy, 'The backup folder is not connected.'],
  ['/api/google-drive', driveCopy, 'Google Drive is not connected.'],
]) {
  app.post(`${base}/run`, async (req, res) => {
    if (!await copy.isConnected()) return res.status(400).json({ error: notConnected });
    if (copy.isBusy()) return res.status(409).json({ error: 'A copy is already running.' });
    copy.copy();
    return res.status(202).json({ success: true });
  });
  app.post(`${base}/restore`, async (req, res) => {
    const status = await copy.status();
    if (secondCopy.isBusy() || driveCopy.isBusy()) return res.status(409).json({ error: 'A copy is already running.' });
    if (!status.canRestore) return res.status(400).json({ error: status.error || 'There is no copy to restore.' });
    copy.restore(replaceDatabase);
    return res.status(202).json({ success: true });
  });
}

// GET /api/settings
app.get('/api/settings', (req, res) => {
  db.all('SELECT key, value FROM settings', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const settings = {};
    const sensitiveKeys = ['access_code', 'password', 'token', 'secret', 'gemini_api_key'];
    rows.forEach(r => {
      if (sensitiveKeys.some(k => r.key.toLowerCase().includes(k)) && r.value) {
        settings[r.key] = '********';
      } else {
        settings[r.key] = r.value;
      }
    });
    res.json(settings);
  });
});

// Would this request send the saved Home Assistant token to a new address?
const haTokenNeeded = async (body) => {
  const rows = await allQuery("SELECT key, value FROM settings WHERE key IN ('ha_url', 'ha_token')");
  const saved = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return sendsSavedTokenElsewhere({ savedUrl: saved.ha_url, savedToken: saved.ha_token, newUrl: body.ha_url, newToken: body.ha_token });
};

// POST /api/settings
app.post('/api/settings', async (req, res) => {
  const settings = req.body || {};
  if (await haTokenNeeded(settings)) return res.status(400).json({ error: HA_TOKEN_NEEDED });
  if (settings.oidc_issuer !== undefined) {
    const saved = (await allQuery("SELECT value FROM settings WHERE key = 'oidc_issuer'"))[0]?.value || '';
    // Accounts are tied to one identity provider, so a new one starts with fresh links.
    if (saved !== settings.oidc_issuer) await runQuery('UPDATE users SET oidc_subject = NULL');
  }
  const protectedKeys = ['jwt_secret', 'vapid_public_key', 'vapid_secret_key', 'second_copy_id', 'second_copy_last',
    'drive_client_id', 'drive_client_secret', 'drive_refresh_token', 'drive_copy_last'];
  db.serialize(() => {
    db.run('BEGIN TRANSACTION');
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(settings)) {
      if (protectedKeys.includes(key)) {
        continue; // Block modifying critical system credentials
      }
      if (value !== '********') {
        stmt.run(key, value);
      }
    }
    stmt.finalize();
    db.run('COMMIT', () => {
      res.json({ success: true });
    });
  });
});

// GET /api/brands
app.get('/api/brands', (req, res) => {
  db.all('SELECT * FROM brands ORDER BY name ASC', (err, rows) => {
    if (err) res.status(500).json({ error: err.message });
    else res.json(rows);
  });
});

// GET /api/jobs
app.get('/api/jobs', (req, res) => {
  db.all('SELECT * FROM jobs ORDER BY updated_at DESC', (err, rows) => {
    if (err) res.status(500).json({ error: err.message });
    else {
      // Parse spool_data JSON
      rows.forEach(r => {
        if (r.spool_data) {
          try { r.spool_data = JSON.parse(r.spool_data); } catch(e) {}
        }
      });
      res.json(rows);
    }
  });
});

// POST /api/jobs
app.post('/api/jobs', (req, res) => {
  const { project_name, customer_name, notes, status, filament_cost, electricity_cost, wear_cost, labor_cost, total_cost, markup_amount, final_price, print_time_hours, spool_data } = req.body;
  const stmt = db.prepare(`
    INSERT INTO jobs (project_name, customer_name, notes, status, filament_cost, electricity_cost, wear_cost, labor_cost, total_cost, markup_amount, final_price, print_time_hours, spool_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(project_name, customer_name, notes, status || 'Quote', filament_cost, electricity_cost, wear_cost, labor_cost, total_cost, markup_amount, final_price, print_time_hours, JSON.stringify(spool_data || []), function(err) {
    if (err) res.status(500).json({ error: err.message });
    else res.json({ id: this.lastID, success: true });
  });
});

// PUT /api/jobs/:id
app.put('/api/jobs/:id', (req, res) => {
  const id = req.params.id;
  const { project_name, customer_name, notes, status } = req.body;
  const stmt = db.prepare(`
    UPDATE jobs SET project_name = ?, customer_name = ?, notes = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `);
  stmt.run(project_name, customer_name, notes, status, id, function(err) {
    if (err) res.status(500).json({ error: err.message });
    else res.json({ success: true, changes: this.changes });
  });
});

// DELETE /api/jobs/:id
app.delete('/api/jobs/:id', (req, res) => {
  const id = req.params.id;
  db.run('DELETE FROM jobs WHERE id = ?', id, function(err) {
    if (err) res.status(500).json({ error: err.message });
    else res.json({ success: true, changes: this.changes });
  });
});

// --- Filament catalogue (bundled research + SpoolmanDB, refreshed monthly) ---
const { createCatalog } = require('./filamentCatalog');
const filamentCatalog = createCatalog();
if (process.env.NODE_ENV !== 'test') filamentCatalog.start();

app.get('/api/catalog/status', (req, res) => res.json(filamentCatalog.status()));
app.get('/api/catalog/brands', (req, res) => res.json(filamentCatalog.brands()));
app.get('/api/catalog/lines', (req, res) => {
  if (!req.query.brand) return res.status(400).json({ error: 'brand is required' });
  res.json(filamentCatalog.linesFor(String(req.query.brand)));
});
app.post('/api/catalog/refresh', async (req, res) => {
  res.json(await filamentCatalog.refresh({ force: true }));
});

// GET /api/knowledge/brands
app.get('/api/knowledge/brands', (req, res) => {
  try {
    const { BRAND_SPOOL_WEIGHTS } = require('./brandKnowledge');
    
    // Fetch overrides from the DB
    db.all('SELECT * FROM brand_knowledge_overrides', [], (err, rows) => {
      if (err) {
        // If error (e.g. table doesn't exist yet for some reason), just return static list
        console.error('Error fetching brand knowledge overrides:', err);
        return res.json(BRAND_SPOOL_WEIGHTS);
      }
      
      // Clone the static list so we can modify it
      let mergedKnowledge = [...BRAND_SPOOL_WEIGHTS];
      
      if (rows && rows.length > 0) {
        rows.forEach(override => {
          let parsedVariants = [];
          try {
            if (override.variants_json) parsedVariants = JSON.parse(override.variants_json);
          } catch(e) {}
          
          const index = mergedKnowledge.findIndex(k => k.brand.toLowerCase() === override.brand_name.toLowerCase());
          const overrideObj = {
            brand: override.brand_name,
            weight: override.weight,
            note: override.note || 'Custom override',
            variants: parsedVariants.length > 0 ? parsedVariants : undefined,
            confidence: 'override'
          };
          
          if (index !== -1) {
            mergedKnowledge[index] = overrideObj;
          } else {
            mergedKnowledge.push(overrideObj);
          }
        });
      }
      
      res.json(mergedKnowledge);
    });
  } catch (e) {
    res.status(500).json({ error: 'Failed to load brand knowledge base' });
  }
});

// POST /api/chat
app.post('/api/chat', async (req, res) => {
  const { messages } = req.body;
  if (!messages || !Array.isArray(messages)) return res.status(400).json({ error: 'Messages array is required' });
  
  const { chatWithAssistant } = require('./ai');
  const response = await chatWithAssistant(messages);
  if (response.error) {
    res.status(500).json({ error: response.error });
  } else {
    res.json(response);
  }
});

// GET /api/scrapsaver/models
app.get('/api/scrapsaver/models', (req, res) => {
  db.all('SELECT * FROM scrap_models ORDER BY weight_g ASC', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// POST /api/scrapsaver/models
app.post('/api/scrapsaver/models', (req, res) => {
  const { name, weight_g, url, description } = req.body;
  if (!name || !weight_g) return res.status(400).json({ error: 'Name and weight are required' });
  
  db.run('INSERT INTO scrap_models (name, weight_g, url, description) VALUES (?, ?, ?, ?)', [name, parseFloat(weight_g), url, description], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ id: this.lastID, name, weight_g, url, description });
  });
});

// DELETE /api/scrapsaver/models/:id
app.delete('/api/scrapsaver/models/:id', (req, res) => {
  db.run('DELETE FROM scrap_models WHERE id = ?', [req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

// POST /api/brands
app.post('/api/brands', (req, res) => {
  const { name, default_empty_weight } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  
  db.run('INSERT INTO brands (name, default_empty_weight) VALUES (?, ?)', [name, default_empty_weight || 250], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ id: this.lastID, name, default_empty_weight });
  });
});

// GET /api/materials
app.get('/api/materials', (req, res) => {
  db.all('SELECT * FROM materials', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// POST /api/materials
app.post('/api/materials', (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  
  db.run('INSERT INTO materials (name) VALUES (?)', [name], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ id: this.lastID, name });
  });
});

// GET /api/spools
app.get('/api/spools', (req, res) => {
  const query = `
    SELECT s.*, b.name as brand_name, m.name as material_name,
           (SELECT GROUP_CONCAT(rfid, ', ') FROM spool_rfids WHERE spool_id = s.id) as rfid_aliases
    FROM spools s 
    LEFT JOIN brands b ON s.brand_id = b.id 
    LEFT JOIN materials m ON s.material_id = m.id
  `;
  db.all(query, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// POST /api/spools
app.post('/api/spools', (req, res) => {
  const { brand_id, material_id, subtype, color, color_name, cost, total_weight, empty_weight, used_weight, location, shopify_variant_id, rfid } = req.body;
  
  db.get('SELECT b.name as brand, m.name as material FROM brands b, materials m WHERE b.id = ? AND m.id = ?', [brand_id, material_id], (err, row) => {
    let finalVariantId = shopify_variant_id || null;
    if (row && row.brand.includes('Bambu Lab') && !finalVariantId) {
      finalVariantId = getBambuVariantId(row.material, subtype, color) || null;
    }
    
    db.run(`
      INSERT INTO spools (brand_id, material_id, subtype, color, color_name, cost, total_weight, empty_weight, used_weight, location, shopify_variant_id, rfid)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [brand_id, material_id, subtype, color, color_name, cost, total_weight, empty_weight, used_weight || 0, location, finalVariantId, rfid || null], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      const spoolId = this.lastID;
      if (rfid) {
        db.run('INSERT OR IGNORE INTO spool_rfids (spool_id, rfid) VALUES (?, ?)', [spoolId, rfid]);
      }
      broadcastSpoolAdded(spoolId);
      res.json({ id: spoolId });
    });
  });
});

// PUT /api/spools/:id
app.put('/api/spools/:id', (req, res) => {
  const { brand_id, material_id, subtype, color, color_name, cost, total_weight, empty_weight, used_weight, location, shopify_variant_id, rfid } = req.body;
  
  db.get('SELECT b.name as brand, m.name as material FROM brands b, materials m WHERE b.id = ? AND m.id = ?', [brand_id, material_id], (err, row) => {
    let finalVariantId = shopify_variant_id || null;
    if (row && row.brand.includes('Bambu Lab') && !finalVariantId) {
      finalVariantId = getBambuVariantId(row.material, subtype, color) || null;
    }

    db.run(`
      UPDATE spools 
      SET brand_id = ?, material_id = ?, subtype = ?, color = ?, color_name = ?, cost = ?, total_weight = ?, empty_weight = ?, used_weight = ?, location = ?, shopify_variant_id = ?, rfid = COALESCE(?, rfid)
      WHERE id = ?
    `, [brand_id, material_id, subtype, color, color_name, cost, total_weight, empty_weight, used_weight, location, finalVariantId, rfid || null, req.params.id], (err) => {
      if (err) return res.status(500).json({ error: err.message });
      if (rfid) {
        db.run('INSERT OR IGNORE INTO spool_rfids (spool_id, rfid) VALUES (?, ?)', [req.params.id, rfid]);
      }
      broadcastSpoolUpdated(req.params.id);
      res.json({ success: true });
    });
  });
});

// POST /api/spools/:id/deduct
app.post('/api/spools/:id/deduct', (req, res) => {
  const amount = parseFloat(req.body.amount);
  if (isNaN(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Invalid amount' });
  }

  db.run(`UPDATE spools SET used_weight = used_weight + ? WHERE id = ?`, [amount, req.params.id], function(err) {
    if (err) res.status(500).json({ error: err.message });
    else {
      broadcastSpoolUpdated(req.params.id);
      res.json({ success: true, deducted: amount });
    }
  });
});

// POST /api/spools/:id/weigh — sets what is left from a scale reading of the whole spool
app.post('/api/spools/:id/weigh', (req, res) => {
  const scale = Number(req.body.scale_weight);
  const empty = Number(req.body.empty_weight ?? NaN);
  if (!(scale > 0 && scale <= 50000) || !(empty >= 0 && empty <= 50000)) {
    return res.status(400).json({ error: 'Enter the weight on the scale and the empty spool weight in grams.' });
  }
  db.run(`UPDATE spools SET empty_weight = ?, used_weight = MAX(0, MIN(total_weight, total_weight - ?)) WHERE id = ?`, [empty, scale - empty, req.params.id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    if (!this.changes) return res.status(404).json({ error: 'That spool no longer exists.' });
    broadcastSpoolUpdated(req.params.id);
    res.json({ success: true });
  });
});

// PUT /api/shopping — marks a filament's spools as ordered or not wanted again, or back to buying
app.put('/api/shopping', async (req, res) => {
  const { spool_ids: ids, status } = req.body;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(Number.isInteger) || !['buy', 'ordered', 'skip'].includes(status)) {
    return res.status(400).json({ error: 'Choose a filament and what to do with it.' });
  }
  try {
    await runQuery(
      `UPDATE spools SET shopping_status = ?, shopping_at = CURRENT_TIMESTAMP WHERE id IN (${ids.map(() => '?').join(',')})`,
      [status === 'buy' ? null : status, ...ids],
    );
    ids.forEach(broadcastSpoolUpdated);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/spools/:id/archive
app.put('/api/spools/:id/archive', (req, res) => {
  const { archived } = req.body;
  db.run('UPDATE spools SET archived = ? WHERE id = ?', [archived ? 1 : 0, req.params.id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    broadcastSpoolUpdated(req.params.id);
    res.json({ success: true });
  });
});

// DELETE /api/spools/:id
app.delete('/api/spools/:id', (req, res) => {
  const spoolId = req.params.id;
  db.serialize(() => {
    db.run('DELETE FROM ams_assignments WHERE spool_id = ?', [spoolId]);
    db.run('DELETE FROM spool_rfids WHERE spool_id = ?', [spoolId]);
    db.run('DELETE FROM spools WHERE id = ?', [spoolId], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      broadcastSpoolDeleted(spoolId);
      broadcastAmsAssignments();
      res.json({ success: true });
    });
  });
});

// POST /api/gemini/resolve-variant
app.post('/api/gemini/resolve-variant', async (req, res) => {
  try {
    const { materialName, subtype, colorName } = req.body;
    if (!colorName) {
      return res.status(400).json({ error: 'Color Name is required to search for a Variant ID.' });
    }
    const variantId = await resolveVariantId(materialName, subtype, colorName);
    res.json({ variantId });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Failed to resolve variant ID' });
  }
});

// GET /api/archives/:id/file — download the print's saved sliced file
app.get('/api/archives/:id/file', require('./printFile').sendPrintFile);

// GET /api/archives
app.get('/api/archives', (req, res) => {
  // Join to the archive_spools junction table for accurate per-print spool tracking
  const query = `
    SELECT 
      a.*,
      GROUP_CONCAT(CASE WHEN aps.id IS NOT NULL THEN COALESCE(sp.color, '') END, '|') as spool_colors,
      GROUP_CONCAT(CASE WHEN aps.id IS NOT NULL THEN COALESCE(sp.color_name, '') END, '|') as spool_color_names,
      GROUP_CONCAT(CASE WHEN aps.id IS NOT NULL THEN COALESCE(m.name, 'Unknown') END, '|') as spool_materials,
      GROUP_CONCAT(CASE WHEN aps.id IS NOT NULL THEN COALESCE(b.name, 'Unknown') END, '|') as spool_brands,
      GROUP_CONCAT(CASE WHEN aps.id IS NOT NULL THEN COALESCE(aps.weight_used_g, 0) END, '|') as spool_weights
    FROM archives a
    LEFT JOIN archive_spools aps ON aps.archive_id = a.id
    LEFT JOIN spools sp ON aps.spool_id = sp.id
    LEFT JOIN brands b ON sp.brand_id = b.id
    LEFT JOIN materials m ON sp.material_id = m.id
    GROUP BY a.id
    ORDER BY a.created_at DESC
  `;
  db.all(query, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const parsed = rows.map(({ timelapse_before, ...r }) => ({ // only the server needs that list
      ...r,
      spools_used: r.spool_brands ? r.spool_brands.split('|').map((brand, i) => ({
        brand,
        material: r.spool_materials ? r.spool_materials.split('|')[i] : '',
        color: r.spool_colors ? (r.spool_colors.split('|')[i] || null) : null,
        color_name: r.spool_color_names ? (r.spool_color_names.split('|')[i] || null) : null,
        weight_used_g: r.spool_weights ? parseFloat(r.spool_weights.split('|')[i]) : null,
      })) : []
    }));
    res.json(parsed);
  });
});

// POST /api/archives
app.post('/api/archives', (req, res) => {
  const { print_name, duration_seconds, energy_cost, filament_cost, total_cost, spool_id } = req.body;
  db.run(`
    INSERT INTO archives (print_name, status, duration_seconds, energy_cost, filament_cost, total_cost, spool_id) 
    VALUES (?, 'MANUAL', ?, ?, ?, ?, ?)
  `, [print_name, duration_seconds, energy_cost, filament_cost, total_cost, spool_id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    broadcastArchiveUpdated(this.lastID);
    res.json({ id: this.lastID });
  });
});

// DELETE /api/archives/:id
app.delete('/api/archives/:id', (req, res) => {
  const id = req.params.id;
  
  // First, fetch the media paths so we can delete the files
  db.get('SELECT timelapse_path, photo_path, thumbnail_path, print_file_path FROM archives WHERE id = ?', [id], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(404).json({ error: 'Archive not found' });
    require('./printFile').deletePrintFiles(id, row.print_file_path);
    
    // Delete media files to free up disk space
    const fs = require('fs');
    const path = require('path');
    const mediaDir = path.join(__dirname, 'data');
    
    [row.timelapse_path, row.photo_path, row.thumbnail_path].forEach(p => {
      if (p) {
        const localPath = path.resolve(path.join(mediaDir, p.replace(/^\//, '')));
        // Path traversal protection: ensure the resolved path is within mediaDir
        if (!localPath.startsWith(path.resolve(mediaDir))) {
          console.error('Suspicious path rejected during media delete:', localPath);
          return;
        }
        if (fs.existsSync(localPath)) {
          try { fs.unlinkSync(localPath); } catch (e) { console.error('Failed to delete media:', e.message); }
        }
      }
    });

    // Delete from database
    db.run('DELETE FROM archives WHERE id = ?', [id], (err) => {
      if (err) return res.status(500).json({ error: err.message });
      // Also delete from archive_spools junction table
      db.run('DELETE FROM archive_spools WHERE archive_id = ?', [id], () => {
        broadcastArchiveDeleted(id);
        res.json({ success: true });
      });
    });
  });
});

app.post('/api/archives/find-timelapses', findTimelapsesRoute(() => io));

// POST /api/archives/:id/regenerate-image
app.post('/api/archives/:id/regenerate-image', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid ID' });
  const source = req.body.source || 'live';

  try {
    const { captureCameraSnapshot, extractFrameFromMp4 } = require('./camera');
    const { analyzePrint } = require('./ai');
    const path = require('path');
    
    db.get('SELECT printer_id, print_name, duration_seconds, thumbnail_path, timelapse_path FROM archives WHERE id = ?', [id], async (err, archive) => {
      if (err || !archive) {
        return res.status(404).json({ error: 'Archive not found' });
      }

      db.get(
        archive.printer_id ? 'SELECT * FROM printers WHERE id = ?' : 'SELECT * FROM printers ORDER BY id ASC LIMIT 1',
        archive.printer_id ? [archive.printer_id] : [],
        async (pErr, printer) => {
          try {
            const absoluteThumbPath = archive.thumbnail_path ? path.join(__dirname, 'data', archive.thumbnail_path.replace(/^\//, '')) : null;

            const triggerAiAndRespond = async (photoPath, relativePath) => {
              db.run('UPDATE archives SET photo_path = ? WHERE id = ?', [relativePath, id]);
            
              // Fix: Always use the relative path to resolve against the data directory for AI analysis
              const absolutePhotoPath = path.join(__dirname, 'data', relativePath.replace(/^\//, ''));
              const aiResult = await analyzePrint(absolutePhotoPath, absoluteThumbPath, archive.print_name, archive.duration_seconds || 0);
            
              if (aiResult) {
                db.run('UPDATE archives SET ai_analysis = ? WHERE id = ?', [JSON.stringify(aiResult), id]);
              }
              broadcastArchiveUpdated(id);
              return res.json({ success: true, photo_path: relativePath, ai_analysis: aiResult });
            };

            if (source === 'live') {
              if (!printer) return res.status(400).json({ error: 'No printer configured for live snapshot.' });
              // 1. Try RTSP Snapshot First
              const rtspPhotoPath = await captureCameraSnapshot(printer, id);
              if (rtspPhotoPath) {
                return await triggerAiAndRespond(rtspPhotoPath, rtspPhotoPath);
              }
              return res.status(500).json({ error: 'Failed to capture RTSP live snapshot.' });
            } else {
              // 2. Fallback: Try to extract from an existing timelapse
              if (archive.timelapse_path) {
                const absoluteMp4Path = path.join(__dirname, 'data', archive.timelapse_path.replace(/^\//, ''));
                const fallbackPhotoPath = path.join(__dirname, 'data', 'media', `${id}_photo.jpg`);
                const extracted = await extractFrameFromMp4(absoluteMp4Path, fallbackPhotoPath);
                if (extracted) {
                  return await triggerAiAndRespond(extracted, `/media/${id}_photo.jpg`);
                }
              }

              // 3. Fallback: look for this print's own video on the printer
              if (!archive.timelapse_path) {
                const timelapse = printer ? await findTimelapse(printer, id, req.body.timeZone) : null;
                if (!timelapse) return res.status(404).json({ error: 'No timelapse is available for this print. If it is in the printer\'s internal storage, move it to the card and try again.' });
                const fallbackPhotoPath = path.join(__dirname, 'data', 'media', `${id}_photo.jpg`);
                const extracted = await extractFrameFromMp4(timelapse.localPath, fallbackPhotoPath);
                if (extracted) return await triggerAiAndRespond(extracted, `/media/${id}_photo.jpg`);
              }
              return res.status(500).json({ error: 'Failed to extract frame from timelapse.' });
            }
          } catch (e) {
            // Without this a failed snapshot is an unhandled rejection, which stops the server.
            console.error('[Snapshot] Failed:', e.message);
            if (!res.headersSent) res.status(500).json({ error: e.message });
          }
        }
      );
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const uploadArchiveMedia = multer({
  dest: 'data/media/',
  limits: { fileSize: 100 * 1024 * 1024 }, // 100MB limit for videos
  fileFilter: (req, file, cb) => {
    const isImage = file.mimetype.startsWith('image/');
    const isVideo = file.mimetype.startsWith('video/');
    if (!isImage && !isVideo) {
      return cb(new Error('Only images and videos are allowed'));
    }
    cb(null, true);
  }
});

const ALLOWED_MEDIA_EXTENSIONS = {
  photo: ['jpg', 'jpeg', 'png', 'webp'],
  video: ['mp4', 'webm', 'mov']
};

// POST /api/archives/:id/media
app.post('/api/archives/:id/media', uploadArchiveMedia.single('file'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { type } = req.body; // 'photo' or 'video'
  if (isNaN(id)) {
    if (req.file) fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'Invalid archive ID' });
  }
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  if (type !== 'photo' && type !== 'video') {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'Invalid media type' });
  }

  // Strictly validate file extension against allowlist to prevent stored XSS (e.g. .html/.svg)
  const rawExt = path.extname(req.file.originalname).toLowerCase().replace(/^\./, '');
  const allowed = ALLOWED_MEDIA_EXTENSIONS[type] || [];
  if (!allowed.includes(rawExt)) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: `Invalid file extension. Allowed for ${type}: ${allowed.join(', ')}` });
  }

  db.get('SELECT photo_path, timelapse_path FROM archives WHERE id = ?', [id], (err, archive) => {
    if (err || !archive) {
      fs.unlinkSync(req.file.path);
      return res.status(404).json({ error: 'Archive not found' });
    }

    const newFileName = `${id}_custom_${type}_${Date.now()}.${rawExt}`;
    const newFilePath = path.join(__dirname, 'data', 'media', newFileName);
    const relPath = `/media/${newFileName}`;

    fs.renameSync(req.file.path, newFilePath);

    let columnToUpdate = type === 'photo' ? 'photo_path' : 'timelapse_path';
    let oldPath = type === 'photo' ? archive.photo_path : archive.timelapse_path;

    // Delete old file if exists
    if (oldPath) {
      const oldAbsPath = path.join(__dirname, 'data', oldPath.replace(/^\//, ''));
      if (fs.existsSync(oldAbsPath)) {
        try { fs.unlinkSync(oldAbsPath); } catch(e) {}
      }
    }

    db.run(`UPDATE archives SET ${columnToUpdate} = ? WHERE id = ?`, [relPath, id], function(err) {
      if (err) return res.status(500).json({ error: 'Database update failed' });
      broadcastArchiveUpdated(id);
      res.json({ success: true, path: relPath });
    });
  });
});

// DELETE /api/archives/:id/media/:type
app.delete('/api/archives/:id/media/:type', (req, res) => {
  const { id, type } = req.params;
  if (type !== 'photo' && type !== 'video') return res.status(400).json({ error: 'Invalid media type' });

  db.get('SELECT photo_path, timelapse_path FROM archives WHERE id = ?', [id], (err, archive) => {
    if (err || !archive) return res.status(404).json({ error: 'Archive not found' });

    let columnToUpdate = type === 'photo' ? 'photo_path' : 'timelapse_path';
    let oldPath = type === 'photo' ? archive.photo_path : archive.timelapse_path;

    if (oldPath) {
      const oldAbsPath = path.join(__dirname, 'data', oldPath.replace(/^\//, ''));
      if (fs.existsSync(oldAbsPath)) {
        try { fs.unlinkSync(oldAbsPath); } catch(e) {}
      }
    }

    db.run(`UPDATE archives SET ${columnToUpdate} = NULL WHERE id = ?`, [id], function(err) {
      if (err) return res.status(500).json({ error: 'Database update failed' });
      broadcastArchiveUpdated(id);
      res.json({ success: true });
    });
  });
});

// GET /api/analytics
app.get('/api/analytics', (req, res) => {
  const query = `
    SELECT 
      a.id,
      a.print_name,
      a.status,
      a.duration_seconds,
      a.created_at,
      a.total_cost,
      a.energy_cost,
      a.filament_cost,
      a.filament_used_g,
      aps.weight_used_g as spool_weight_used_g,
      a.ai_analysis,
      aps.spool_id,
      m.name as material,
      b.name as brand,
      sp.subtype,
      sp.color,
      sp.color_name
    FROM archives a
    LEFT JOIN archive_spools aps ON aps.archive_id = a.id
    LEFT JOIN spools sp ON aps.spool_id = sp.id
    LEFT JOIN brands b ON sp.brand_id = b.id
    LEFT JOIN materials m ON sp.material_id = m.id
    WHERE a.status IN ('FINISH', 'COMPLETED', 'FAILED', 'CANCELLED')
    ORDER BY a.created_at ASC
  `;
  db.all(query, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// GET /api/ams
app.get('/api/ams', (req, res) => {
  res.json(getAmsStatus());
});

// GET /api/print_status
app.get('/api/print_status', (req, res) => {
    res.json(getPrintState());
});

// GET /api/ams/assignments
app.get('/api/ams/assignments', (req, res) => {
  db.all('SELECT printer_id, tray_id, spool_id FROM ams_assignments', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const assignments = {};
    rows.forEach(r => {
      if (!assignments[r.printer_id]) assignments[r.printer_id] = {};
      assignments[r.printer_id][r.tray_id] = r.spool_id;
    });
    res.json(assignments);
  });
});

// POST /api/ams/assignments
app.post('/api/ams/assignments', (req, res) => {
  const { printer_id, tray_id, spool_id } = req.body;
  if (!tray_id || !printer_id) return res.status(400).json({ error: 'printer_id and tray_id required' });
  
  if (spool_id === null || spool_id === '') {
    db.run('DELETE FROM ams_assignments WHERE printer_id = ? AND tray_id = ?', [printer_id, tray_id], err => {
      if (err) return res.status(500).json({ error: err.message });
      broadcastAmsAssignments();
      res.json({ success: true });
    });
  } else {
    // Update active print initialAssignments if a print is in progress on this printer
    const states = getPrintState();
    const pState = states?.[printer_id];
    if (pState && pState.initialAssignments) {
      pState.initialAssignments[tray_id] = spool_id;
    }

    assignSpoolToTray(printer_id, tray_id, spool_id)
      .then(() => {
        broadcastAmsAssignments();
        res.json({ success: true });
      })
      .catch(err => res.status(500).json({ error: err.message }));
  }
});

function broadcastAmsAssignments() {
  db.all('SELECT printer_id, tray_id, spool_id FROM ams_assignments', [], (err, rows) => {
    if (!err) {
      const assignments = {};
      rows.forEach(r => {
        if (!assignments[r.printer_id]) assignments[r.printer_id] = {};
        assignments[r.printer_id][r.tray_id] = r.spool_id;
      });
      io.emit('ams_assignments_update', assignments);
    }
  });
}

// Serve Media directory
app.use('/media', authenticateToken, express.static(path.join(__dirname, 'data/media')));

// GET /api/export/csv
app.get('/api/export/csv', (req, res) => {
  const { createObjectCsvStringifier } = require('csv-writer');
  const query = `
    SELECT s.*, b.name as brand_name, m.name as material_name 
    FROM spools s 
    LEFT JOIN brands b ON s.brand_id = b.id 
    LEFT JOIN materials m ON s.material_id = m.id
  `;
  db.all(query, [], async (err, rows) => {
    if (err) return res.status(500).send(err.message);
    const csvStringifier = createObjectCsvStringifier({
      header: [
        { id: 'id', title: 'ID' },
        { id: 'brand_name', title: 'Brand' },
        { id: 'material_name', title: 'Material' },
        { id: 'subtype', title: 'Subtype' },
        { id: 'color', title: 'Color' },
        { id: 'total_weight', title: 'Label Weight' },
        { id: 'empty_weight', title: 'Empty Weight' },
        { id: 'used_weight', title: 'Used Weight' },
        { id: 'cost', title: 'Cost' },
        { id: 'location', title: 'Location' },
        { id: 'created_at', title: 'Added At' },
        { id: 'last_used_at', title: 'Last Used' },
        { id: 'archived', title: 'Archived' }
      ]
    });
    const header = csvStringifier.getHeaderString();
    const records = csvStringifier.stringifyRecords(rows);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="spool_inventory.csv"');
    res.send(header + records);
  });
});

// POST /api/import/csv
const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    if (!file.originalname.match(/\.csv$/i)) {
      return cb(new Error('Only CSV files are allowed'));
    }
    cb(null, true);
  }
});
app.post('/api/import/csv', upload.single('csvFile'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No CSV file uploaded' });
  const csv = require('csv-parser');
  const fs = require('fs');
  const results = [];

  fs.createReadStream(req.file.path)
    .pipe(csv())
    .on('data', (data) => results.push(data))
    .on('end', () => {
      // Basic CSV import logic: insert brands/materials, then spools
      db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        const insertBrand = db.prepare('INSERT OR IGNORE INTO brands (name, default_empty_weight) VALUES (?, 250)');
        const insertMat = db.prepare('INSERT OR IGNORE INTO materials (name) VALUES (?)');
        
        results.forEach(r => {
          const brand = r.Brand || r.brand || '';
          const material = r.Material || r.material || '';
          if (brand) insertBrand.run(brand);
          if (material) insertMat.run(material);
        });
        insertBrand.finalize();
        insertMat.finalize();

        // Resolve IDs
        const brandMap = {};
        const matMap = {};
        db.all('SELECT id, name FROM brands', (err, bRows) => {
          if (!err) bRows.forEach(r => brandMap[r.name] = r.id);
          db.all('SELECT id, name FROM materials', (err, mRows) => {
            if (!err) mRows.forEach(r => matMap[r.name] = r.id);
            
            const insertSpool = db.prepare(`
              INSERT INTO spools (brand_id, material_id, subtype, location, color, color_name, cost, total_weight, empty_weight, used_weight, archived) 
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            results.forEach(r => {
              const brand = r.Brand || r.brand || '';
              const material = r.Material || r.material || '';
              
              // Color mapping
              let color = r.Color || '#ffffff';
              if (!r.Color && r.rgba) {
                let hexMatch = r.rgba.match(/[0-9A-Fa-f]{6}/);
                if (hexMatch) color = '#' + hexMatch[0];
              }
              
              const colorName = r['Color Name'] || r.color_name || '';

              insertSpool.run(
                brandMap[brand] || null,
                matMap[material] || null,
                r.Subtype || r.subtype || '',
                r.Location || r.storage_location || r.location || r[' location'] || r['Location '] || '',
                color,
                colorName,
                parseFloat(r.Cost || r.cost_per_kg) || 0,
                parseFloat(r['Label Weight'] || r.label_weight) || 1000,
                parseFloat(r['Empty Weight'] || r.empty_weight) || 250,
                parseFloat(r['Used Weight'] || r.weight_used || r.used_weight) || 0,
                (r.Archived === '1' || r.Archived?.toLowerCase() === 'true' || r.archived === '1' || r.archived?.toLowerCase() === 'true') ? 1 : 0
              );
            });
            insertSpool.finalize();
            db.run('COMMIT', () => {
              fs.unlink(req.file.path, () => {}); // Clean up temp file
              res.json({ success: true, message: 'CSV imported successfully!' });
            });
          });
        });
      });
    }).on('error', (err) => {
      fs.unlink(req.file.path, () => {}); // Clean up temp file on parse error
      res.status(400).json({ error: 'Failed to parse CSV: ' + err.message });
    });
});

const upload3mf = multer({
  dest: 'uploads/',
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB limit for 3mf
});

// POST /api/calculator/parse
app.post('/api/calculator/parse', upload3mf.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const zip = new AdmZip(req.file.path);
    const zipEntries = zip.getEntries();
    
    let weights = [];
    let printTimeSeconds = 0;
    
    const sliceInfoEntry = zipEntries.find(e => e.entryName.toLowerCase() === 'metadata/slice_info.config');
    const projectDetailsEntry = zipEntries.find(e => e.entryName.toLowerCase() === 'metadata/project_details.json');
    
    // First try project_details.json
    if (projectDetailsEntry) {
      try {
        const data = JSON.parse(readEntry(projectDetailsEntry, LIMITS.sliceMetadata).toString('utf8'));
        
        let wArr = [];
        let cArr = [];
        if (data.filament_weight) {
          wArr = Array.isArray(data.filament_weight) ? data.filament_weight : [data.filament_weight];
          cArr = data.filament_colors ? (Array.isArray(data.filament_colors) ? data.filament_colors : [data.filament_colors]) : [];
        } else if (data.plate_summary && data.plate_summary.length > 0) {
          wArr = data.plate_summary[0].filament_weight || [];
          cArr = data.plate_summary[0].filament_colors || [];
        }
        
        weights = wArr.map((w, i) => ({
          weight: w,
          hex: cArr[i] ? cArr[i].substring(0, 7) : '#888888'
        }));
        
        if (data.prediction) {
          printTimeSeconds = data.prediction;
        } else if (data.plate_summary && data.plate_summary.length > 0 && data.plate_summary[0].prediction) {
          printTimeSeconds = data.plate_summary[0].prediction;
        }
      } catch (e) {
        console.error("Failed to parse project_details.json", e);
      }
    }
    
    // If we didn't get weights/time, or just to be safe, check slice_info.config
    if ((weights.length === 0 || printTimeSeconds === 0) && sliceInfoEntry) {
      const contentStr = readEntry(sliceInfoEntry, LIMITS.sliceMetadata).toString('utf8');
      const filamentRegex = /<filament\s+([^>]+)>/gi;
      let match;
      while ((match = filamentRegex.exec(contentStr)) !== null) {
        const attrs = match[1];
        const weightMatch = attrs.match(/used_g="([\d\.]+)"/i);
        const colorMatch = attrs.match(/color="([^"]+)"/i);
        if (weightMatch) {
          weights.push({
            weight: parseFloat(weightMatch[1]),
            hex: colorMatch ? colorMatch[1].substring(0, 7) : '#888888'
          });
        }
      }
      
      if (weights.length === 0) {
        const weightMatch = contentStr.match(/<metadata\s+key="weight"\s+value="([\d\.\,\s]+)"/i);
        if (weightMatch && weightMatch[1]) {
           weights = [{ weight: parseFloat(weightMatch[1]), hex: '#888888' }];
        }
      }
      
      if (printTimeSeconds === 0) {
        const timeMatch = contentStr.match(/<metadata\s+key="prediction"\s+value="([\d]+)"/i);
        if (timeMatch && timeMatch[1]) {
          printTimeSeconds = parseInt(timeMatch[1], 10);
        }
      }
    }
    
    const prefix = Date.now().toString();
    const { extract3mfThumbnailBuffer } = require('./3mfUtils');
    const thumbnailBuffer = extract3mfThumbnailBuffer(zip);
    
    let thumbnailPath = null;
    if (thumbnailBuffer) {
      const localThumbPath = path.join(__dirname, 'data', 'media', `${prefix}_quote_thumb.png`);
      fs.writeFileSync(localThumbPath, thumbnailBuffer);
      thumbnailPath = `/media/${prefix}_quote_thumb.png`;
      console.log(`Successfully extracted quote 3MF thumbnail for prefix ${prefix}`);
    }
    
    fs.unlinkSync(req.file.path);
    
    res.json({
      weights,
      printTimeSeconds,
      thumbnailPath
    });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: 'Failed to parse 3mf file: ' + err.message });
  }
});

// POST /api/test/ha
app.post('/api/test/ha', async (req, res) => {
  const { getEnergyRate, getPrinterEnergyUsage } = require('./ha');
  const overrides = req.body || {};
  try {
    if (await haTokenNeeded(overrides)) return res.status(400).json({ success: false, message: HA_TOKEN_NEEDED });
    const rate = await getEnergyRate(overrides);
    const usage = await getPrinterEnergyUsage(overrides);
    res.json({ success: true, message: `Successfully connected to HA. Rate: ${rate}, Printer Energy: ${usage} kWh` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/ha/rate
app.get('/api/ha/rate', async (req, res) => {
  const { getEnergyRate } = require('./ha');
  try {
    const rate = await getEnergyRate();
    res.json({ rate });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/test/bambu
app.post('/api/test/bambu', async (req, res) => {
  const { connectFtp } = require('./ftp');
  const { db } = require('./database');
  const overrides = req.body || {};
  
  try {
    const ftpClient = await connectFtp(overrides);
    ftpClient.close();
    res.json({ success: true, message: 'Successfully connected to Bambu Lab Printer (MQTT/FTPS verified)' });
  } catch (err) {
    db.get("SELECT value FROM settings WHERE key = 'printer_mode'", (dbErr, row) => {
      const mode = row ? row.value : 'lan';
      if (mode === 'cloud') {
        res.json({ success: true, message: 'Successfully connected in Cloud Mode! (Note: FTPS media downloads are unavailable over cloud)' });
      } else {
        res.status(500).json({ success: false, message: `FTPS Connection Failed: ${err.message}` });
      }
    });
  }
});

// React Router fallback
app.use((req, res) => {
  res.sendFile(path.join(__dirname, '../client/dist/index.html'));
});

app.use(errorHandler);

server.listen(port, () => {
  console.log(`Backend server running on http://localhost:${port}`);
});
