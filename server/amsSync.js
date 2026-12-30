// Keeps spool records and AMS slot assignments in step with what the printer reports.
//
// A Bambu spool has one RFID tag on each side, each with its own tag_uid. Its tray_uuid is the
// same from either side, so that is what identifies a physical roll. Rolls are never matched by
// colour once a record has been tied to a roll: two black PETG rolls look identical.

const valid = (id) => (typeof id === 'string' && id !== '' && !/^0+$/.test(id) ? id : null);
const hexOf = (tray) => (tray.tray_color ? `#${tray.tray_color.substring(0, 6)}` : '#FFFFFF');

// SQL for "this record has never been tied to a physical roll" (spools aliased as s).
const NEVER_TAGGED = `s.tray_uuid IS NULL AND IFNULL(s.rfid, '') = ''
  AND NOT EXISTS (SELECT 1 FROM spool_rfids r WHERE r.spool_id = s.id)`;

// How long to wait for a roll's tray_uuid and remaining % before adding a tag we don't know. The tag can
// be reported first, and it may just be the other side of a roll that already has a record.
const ROLL_ID_WAIT_MS = Number(process.env.FM_AMS_WAIT_MS) || 60 * 1000;

// How far apart the printer's remaining % and a record's may be for them to be the same roll.
const SAME_WEIGHT_PERCENT = 10;

// Below this a roll has clearly been used, so it was most likely loaded before and has a record.
const PART_USED_PERCENT = 90;

// Remaining % as read by the AMS, or null if it doesn't know (-1; 0 is also sent before it is measured).
const remainOf = (tray) => (Number(tray.remain) > 0 ? Number(tray.remain) : null);
const isUnmeasured = (tray) => tray.remain !== undefined && remainOf(tray) === null;
const weightGap = (record, remain) => {
  if (remain === null || !(record.total_weight > 0)) return Infinity;
  return Math.abs(remain - 100 * (1 - (record.used_weight || 0) / record.total_weight));
};

// The product line, such as "matte" for a "PLA Matte" tray. Plain and Basic are the same.
const lineOf = (name) => {
  const line = String(name || '').trim().toLowerCase();
  return line === 'basic' ? '' : line;
};
const trayLine = (tray) => {
  const name = String(tray.tray_sub_brands || '').trim();
  const type = String(tray.tray_type);
  return lineOf(name.toLowerCase().startsWith(type.toLowerCase()) ? name.slice(type.length) : name);
};

function createAmsSync({
  getQuery,
  allQuery,
  runQuery,
  isPrinting = () => false,
  getVariantId = () => null,
  onSpoolAdded = () => {},
  onSpoolUpdated = () => {},
  log = console,
  now = Date.now,
}) {
  const waiting = new Map(); // slot -> { tagUid, since } for tags seen without a tray_uuid

  // Printer reports arrive faster than they can be written, so all changes run one at a time.
  let queue = Promise.resolve();
  const inTurn = (task) => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };

  // Ties a roll's identifiers to one record, taking them off any other. Returns true if anything was new.
  async function claim(spoolId, tagUid, trayUuid) {
    const spool = await getQuery('SELECT rfid, tray_uuid FROM spools WHERE id = ?', [spoolId]);
    if (!spool) return false;
    let changed = false;
    if (trayUuid && spool.tray_uuid !== trayUuid) {
      await runQuery('UPDATE spools SET tray_uuid = NULL WHERE tray_uuid = ? AND id != ?', [trayUuid, spoolId]);
      await runQuery('UPDATE spools SET tray_uuid = ? WHERE id = ?', [trayUuid, spoolId]);
      changed = true;
    }
    if (tagUid) {
      const linked = await getQuery('SELECT 1 AS found FROM spool_rfids WHERE spool_id = ? AND rfid = ?', [spoolId, tagUid]);
      if (!linked) {
        await runQuery('UPDATE spools SET rfid = NULL WHERE rfid = ? AND id != ?', [tagUid, spoolId]);
        await runQuery('DELETE FROM spool_rfids WHERE rfid = ?', [tagUid]);
        await runQuery('INSERT INTO spool_rfids (spool_id, rfid) VALUES (?, ?)', [spoolId, tagUid]);
        if (!spool.rfid) await runQuery('UPDATE spools SET rfid = ? WHERE id = ?', [tagUid, spoolId]);
        changed = true;
      }
    }
    return changed;
  }

  // Puts a spool in one slot, removing it from any other. Returns true if the assignments changed.
  async function place(printerId, trayId, spoolId) {
    const elsewhere = 'spool_id = ? AND NOT (printer_id = ? AND tray_id = ?)';
    const stale = await getQuery(`SELECT 1 AS found FROM ams_assignments WHERE ${elsewhere}`, [spoolId, printerId, trayId]);
    if (stale) await runQuery(`DELETE FROM ams_assignments WHERE ${elsewhere}`, [spoolId, printerId, trayId]);
    const current = await getQuery('SELECT spool_id FROM ams_assignments WHERE printer_id = ? AND tray_id = ?', [printerId, trayId]);
    if (current && current.spool_id == spoolId) return Boolean(stale); // eslint-disable-line eqeqeq
    await runQuery(`
      INSERT INTO ams_assignments (printer_id, tray_id, spool_id) VALUES (?, ?, ?)
      ON CONFLICT(printer_id, tray_id) DO UPDATE SET spool_id = excluded.spool_id
    `, [printerId, trayId, spoolId]);
    return true;
  }

  // True while an unknown tag in this slot should be left alone, as more about the roll may be on the way.
  function stillWaiting(slot, tagUid, remain) {
    const seen = waiting.get(slot);
    if (seen?.tagUid === tagUid) return now() - seen.since < ROLL_ID_WAIT_MS;
    waiting.set(slot, { tagUid, since: now() });
    log.log(`[AMS] ${slot}: unknown tag ${tagUid} (remain ${remain ?? 'none'}%), waiting for a settled reading`);
    return true;
  }

  async function findRecord(printerId, trayId, tray, tagUid, trayUuid) {
    const slot = `${printerId}/${trayId}`;
    if (trayUuid) {
      const row = await getQuery('SELECT id FROM spools WHERE tray_uuid = ?', [trayUuid]);
      if (row) return { id: row.id, how: 'tray_uuid' };
    }

    if (tagUid) {
      const row = await getQuery(`
        SELECT s.id, s.tray_uuid FROM spools s
        LEFT JOIN spool_rfids sr ON sr.spool_id = s.id
        WHERE s.rfid = ? OR sr.rfid = ?
        LIMIT 1
      `, [tagUid, tagUid]);
      // A record tied to a different roll picked this tag up by mistake: don't reuse it.
      if (row && (!trayUuid || !row.tray_uuid || row.tray_uuid === trayUuid)) return { id: row.id, how: 'tag_uid' };
    }

    if (!trayUuid && stillWaiting(slot, tagUid, tray.remain)) return { wait: true };

    // A record added by hand and chosen for this slot before the tag was read.
    const assigned = await getQuery(`
      SELECT s.id FROM ams_assignments a
      JOIN spools s ON s.id = a.spool_id
      JOIN materials m ON m.id = s.material_id
      WHERE a.printer_id = ? AND a.tray_id = ? AND m.name = ? COLLATE NOCASE AND ${NEVER_TAGGED}
    `, [printerId, trayId, tray.tray_type]);
    if (assigned) return { id: assigned.id, how: 'record already in this slot' };

    if (isUnmeasured(tray) && stillWaiting(slot, tagUid, tray.remain)) return { wait: true };

    // Records of the same filament that aren't loaded and aren't tied to a roll by tray_uuid.
    const loose = await allQuery(`
      SELECT s.id, s.subtype, s.total_weight, s.used_weight, (${NEVER_TAGGED}) AS untagged,
        (SELECT COUNT(*) FROM spool_rfids r WHERE r.spool_id = s.id) AS tags
      FROM spools s
      JOIN brands b ON s.brand_id = b.id
      JOIN materials m ON s.material_id = m.id
      WHERE (b.name = 'Bambu' OR b.name = 'Bambu Lab')
        AND m.name = ? COLLATE NOCASE
        AND UPPER(s.color) = UPPER(?)
        AND IFNULL(s.archived, 0) = 0
        AND s.tray_uuid IS NULL
        AND s.id NOT IN (SELECT spool_id FROM ams_assignments WHERE spool_id IS NOT NULL)
      ORDER BY s.id
    `, [tray.tray_type, hexOf(tray)]);
    const remain = remainOf(tray);
    const line = trayLine(tray);
    const byWeight = (x, y) => (weightGap(x, remain) - weightGap(y, remain)) || 0; // Infinity - Infinity is NaN
    const byLine = (x, y) => (lineOf(y.subtype) === line) - (lineOf(x.subtype) === line);

    // Saved before rolls were tracked by tray_uuid, with one side's tag. This may be its other side,
    // or a new roll of the same filament: only the weight can tell. A part-used roll takes the closest
    // record even if the weights disagree, as what the app has for older rolls is often off.
    if (trayUuid) {
      const partUsed = remain !== null && remain < PART_USED_PERCENT;
      const candidates = loose.filter((s) => !s.untagged && s.tags < 2 && line.startsWith(lineOf(s.subtype)));
      const [older] = candidates
        .filter((s) => partUsed || weightGap(s, remain) <= SAME_WEIGHT_PERCENT)
        .sort((x, y) => byLine(x, y) || byWeight(x, y));
      if (older) return { id: older.id, how: 'older record of the same filament' };
      // The first reading of a roll can be off, so give it time to settle before calling this a new one.
      if (candidates.length && remain !== null && stillWaiting(slot, tagUid, tray.remain)) return { wait: true };
    }

    // Added by hand and never loaded. If several fit, they are the same filament, so take the closest.
    const [unused] = loose.filter((s) => s.untagged).sort((x, y) => byLine(x, y) || byWeight(x, y));
    if (unused) return { id: unused.id, how: 'unused record added by hand' };

    return null;
  }

  async function createRecord(tray) {
    const brand = await getQuery("SELECT id FROM brands WHERE name = 'Bambu' OR name = 'Bambu Lab'");
    const brandId = brand
      ? brand.id
      : (await runQuery("INSERT INTO brands (name, default_empty_weight) VALUES ('Bambu', 250)")).lastID;
    const material = await getQuery('SELECT id FROM materials WHERE name = ? COLLATE NOCASE', [tray.tray_type]);
    const materialId = material
      ? material.id
      : (await runQuery('INSERT INTO materials (name) VALUES (?)', [tray.tray_type])).lastID;

    const subBrand = tray.tray_sub_brands || '';
    let subtype = 'Basic';
    if (subBrand.toLowerCase().includes('matte')) subtype = 'Matte';
    else if (subBrand.toLowerCase().includes('silk')) subtype = 'Silk';
    else if (subBrand.toLowerCase().includes('support')) subtype = subBrand;

    const color = hexOf(tray);
    const total = Number(tray.tray_weight) || 1000;
    const used = Math.round(total * (1 - (remainOf(tray) ?? 100) / 100));
    const result = await runQuery(`
      INSERT INTO spools (brand_id, material_id, subtype, color, total_weight, empty_weight, used_weight, shopify_variant_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [brandId, materialId, subtype, color, total, 250, used, getVariantId(tray.tray_type, subtype, color)]);
    return result.lastID;
  }

  async function syncTray(printerId, trayId, tray) {
    const slot = `${printerId}/${trayId}`;
    if (!tray.tray_type || !valid(tray.tag_uid)) waiting.delete(slot);
    if (!tray.tray_type) {
      // Keep assignments during a print, so a runout or a brief empty report doesn't lose the spool.
      if (isPrinting(printerId)) return false;
      const assigned = await getQuery('SELECT spool_id FROM ams_assignments WHERE printer_id = ? AND tray_id = ?', [printerId, trayId]);
      if (!assigned) return false;
      await runQuery('DELETE FROM ams_assignments WHERE printer_id = ? AND tray_id = ?', [printerId, trayId]);
      log.log(`[AMS] Unassigned spool from empty tray ${trayId}`);
      return true;
    }

    // Only Bambu RFID spools are matched and added automatically.
    const tagUid = valid(tray.tag_uid);
    if (!tagUid) return false;
    const trayUuid = valid(tray.tray_uuid);

    let match = await findRecord(printerId, trayId, tray, tagUid, trayUuid);
    if (match?.wait) return false;
    waiting.delete(slot);
    const isNew = !match;
    if (isNew) match = { id: await createRecord(tray), how: 'new record' };

    const linked = await claim(match.id, tagUid, trayUuid);
    const moved = await place(printerId, trayId, match.id);

    if (isNew) onSpoolAdded(match.id);
    else if (linked) onSpoolUpdated(match.id);
    if (linked || moved) {
      log.log(`[AMS] Printer ${printerId} tray ${trayId}: spool ${match.id} by ${match.how} (tag_uid ${tagUid}, tray_uuid ${trayUuid || 'none'}, remain ${tray.remain ?? 'none'}%)`);
    }
    return moved;
  }

  /** Applies a printer's AMS report. Resolves to true if any slot assignment changed. */
  const sync = (printerId, units) => inTurn(async () => {
    let changed = false;
    const reported = new Set((Array.isArray(units) ? units : [])
      .flatMap((u) => (Array.isArray(u.tray) ? u.tray : []).map((t) => `${printerId}/${u.id}-${t.id}`)));
    for (const slot of waiting.keys()) {
      if (slot.startsWith(`${printerId}/`) && !reported.has(slot)) waiting.delete(slot);
    }
    for (const unit of Array.isArray(units) ? units : []) {
      for (const tray of Array.isArray(unit.tray) ? unit.tray : []) {
        if (tray.id === undefined) continue;
        const trayId = `${unit.id}-${tray.id}`;
        try {
          if (await syncTray(printerId, trayId, tray)) changed = true;
        } catch (e) {
          log.error('[AMS] Sync error for slot', trayId, ':', e.message);
        }
      }
    }
    return changed;
  });

  /** A spool chosen by hand for a slot. Any roll tag in that slot now belongs to the chosen record. */
  const assign = (printerId, trayId, spoolId, tray) => inTurn(async () => {
    await place(printerId, trayId, spoolId);
    const tagUid = valid(tray?.tag_uid);
    if (tagUid) await claim(spoolId, tagUid, valid(tray.tray_uuid));
  });

  /** True while a printer has a roll that isn't settled, so its report should be applied again later. */
  const isWaiting = (printerId) => [...waiting.keys()].some((slot) => slot.startsWith(`${printerId}/`));

  return { sync, assign, isWaiting };
}

module.exports = { createAmsSync, ROLL_ID_WAIT_MS };
