// Watches running prints for things worth telling the owner about, and words the alerts.
const { checkSpools } = require('./spoolCheck');

const RUNOUT_STAGE = 'Paused (Filament Runout)';
const USER_PAUSE_STAGE = 'Paused (User)';
const EXTERNAL = ['128', '254', '255']; // single-slot holders, named as on Print status

const settingMs = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) ? n : fallback;
};

const grams = (g) => (g < 1 ? 'less than 1 g' : `about ${Math.round(g)} g`);

function duration(seconds) {
  const minutes = Math.round((Number(seconds) || 0) / 60);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
}

function createPrintAlerts({ allQuery, getQuery, sendAlert, unitsOf, printerCount = () => 1, onChange = () => {}, now = Date.now }) {
  // How often a running print's spools are checked, and how long a shortage must last before it is
  // sent out: the printer can report the previous print's slots for a few messages.
  const checkEvery = settingMs('FM_SPOOL_CHECK_MS', 10000);
  const settleTime = settingMs('FM_SPOOL_ALERT_DELAY_MS', 20000);
  const pauseDelay = settingMs('FM_PAUSE_ALERT_DELAY_MS', 8000);
  const watches = new Map(); // printer id -> what has been seen and sent for its current print

  const send = (printer, type, title, body, url = '/') => sendAlert(type, {
    title: printerCount() > 1 ? `${printer.name}: ${title}` : title, body, url, tag: `${type}-${printer.id}`,
  }, { printer });

  const spoolName = async (id) => {
    const s = id && await getQuery(`
      SELECT s.color_name, s.subtype, m.name AS material, b.name AS brand FROM spools s
      LEFT JOIN materials m ON m.id = s.material_id LEFT JOIN brands b ON b.id = s.brand_id WHERE s.id = ?`, [id]);
    if (!s) return null;
    const line = s.subtype && s.subtype.toLowerCase() !== 'basic' ? s.subtype : null;
    return [s.color_name || s.brand, s.material, line].filter(Boolean).join(' ') || null;
  };

  const slotName = async (printer, trayId) => {
    const [unit, slot] = String(trayId).split('-');
    const custom = (await getQuery('SELECT value FROM settings WHERE key = ?', [`ams_name_${printer.id}_${unit}`]))?.value;
    if (EXTERNAL.includes(unit)) return custom || 'the external spool';
    return `${custom || `AMS ${Number(unit) + 1}`} slot ${Number(slot) + 1}`;
  };
  // "Black PETG in AMS 1 slot 2", or just the slot when no spool is assigned to it.
  const describe = async (printer, trayId, spoolId) => {
    const [name, slot] = [await spoolName(spoolId), await slotName(printer, trayId)];
    return name ? `${name} in ${slot}` : `The spool in ${slot}`;
  };

  /** A print has started, or was already running when the server came up (`known`). */
  const printStarted = (printer, { known = false } = {}) => {
    clearTimeout(watches.get(printer.id)?.pauseTimer);
    watches.set(printer.id, { known, checkedAt: -Infinity, firstShort: new Map(), sent: new Set(), changedAt: {}, spoolIn: {}, busy: false });
  };

  /** Compares what the print still needs with what is on its spools. `trays` is filament -> tray. */
  const watchSpools = async (printer, state, trays) => {
    const watch = watches.get(printer.id);
    if (!watch || watch.busy || now() - watch.checkedAt < checkEvery) return;
    if (!state.usageTable && !state.predictedWeights?.length) return;
    watch.busy = true;
    watch.checkedAt = now();
    try {
      const rows = await allQuery('SELECT tray_id, spool_id FROM ams_assignments WHERE printer_id = ?', [printer.id]);
      const assignments = Object.fromEntries(rows.filter((r) => r.spool_id).map((r) => [r.tray_id, r.spool_id]));
      for (const [tray, spoolId] of Object.entries(assignments)) {
        const before = watch.spoolIn[tray] ?? state.initialAssignments?.[tray];
        if (before && before !== spoolId) watch.changedAt[tray] = state.layerNum || 0;
        watch.spoolIn[tray] = spoolId;
      }
      const spools = Object.fromEntries((await allQuery('SELECT id, total_weight, used_weight FROM spools')).map((s) => [s.id, s]));
      const warnings = checkSpools({
        table: state.usageTable, slicerWeights: state.predictedWeights, slotTrays: trays, takeovers: state.takeovers,
        assignments, changedAt: watch.changedAt, runoutSpools: state.runoutSpools, spools, units: unitsOf(printer.id),
      });
      if (watches.get(printer.id) !== watch || !['RUNNING', 'PAUSE'].includes(state.status)) return; // that print has ended

      const changed = JSON.stringify(warnings) !== JSON.stringify(state.spoolWarnings || []);
      state.spoolWarnings = warnings;
      if (changed) onChange(printer.id, state);

      const short = warnings.filter((w) => !w.refillTray);
      for (const id of [...watch.firstShort.keys()]) if (!short.some((w) => w.spoolId === id)) watch.firstShort.delete(id);
      for (const w of short) {
        if (!watch.firstShort.has(w.spoolId)) watch.firstShort.set(w.spoolId, now());
        if (watch.sent.has(w.spoolId) || now() - watch.firstShort.get(w.spoolId) < settleTime) continue;
        watch.sent.add(w.spoolId);
        // Already running before the server restarted, so this was most likely sent then.
        if (watch.known) continue;
        const what = await describe(printer, w.trayId, w.spoolId);
        send(printer, 'spool_short', 'A spool will run out',
          `${what} is ${grams(w.short)} short for ${state.name || 'this print'}. It has ${Math.round(w.left)} g left and the print needs ${Math.round(w.needed)} g.`);
      }
    } catch (err) {
      console.error(`[ALERTS] Spool check for printer ${printer.id} failed:`, err.message);
    } finally {
      watch.busy = false;
    }
  };

  /** The printer has stopped to wait for more filament. */
  const ranOut = async (printer, state, trayId) => {
    const what = trayId ? await describe(printer, trayId, state.runoutSpools?.[trayId] || await spoolIn(printer, trayId)) : 'The filament';
    return send(printer, 'runout', 'Filament ran out', `${what} is empty. ${state.name || 'The print'} is paused at ${state.progress || 0}% until you load more.`);
  };
  const spoolIn = async (printer, trayId) => (
    await getQuery('SELECT spool_id FROM ams_assignments WHERE printer_id = ? AND tray_id = ?', [printer.id, trayId]))?.spool_id;

  /** A spool ran out and the AMS carried on from another one. */
  const refilled = async (printer, state, { fromTray, toTray, spoolId }) => send(printer, 'runout', 'A spool ran out',
    `${await describe(printer, fromTray, spoolId)} is empty. ${state.name || 'The print'} is carrying on from ${await slotName(printer, toTray)}.`);

  /** Waits a moment, because the reason for a pause can arrive after the pause itself. */
  const paused = (printer, state) => {
    const watch = watches.get(printer.id);
    if (!watch) return;
    clearTimeout(watch.pauseTimer);
    watch.pauseTimer = setTimeout(() => {
      if (state.status !== 'PAUSE' || [RUNOUT_STAGE, USER_PAUSE_STAGE].includes(state.stage)) return;
      send(printer, 'paused', 'Print paused', `${state.name || 'The print'} has paused at ${state.progress || 0}%. Check the printer to carry on.`);
    }, pauseDelay);
    watch.pauseTimer.unref?.();
  };

  /** A print has been settled. Cancelled prints stay quiet: whoever cancelled it already knows. */
  const ended = async (printer, { archiveId, outcome, progress }) => {
    clearTimeout(watches.get(printer.id)?.pauseTimer);
    watches.delete(printer.id);
    if (outcome !== 'FINISH' && outcome !== 'FAILED') return;
    const print = await getQuery('SELECT print_name, duration_seconds, filament_used_g FROM archives WHERE id = ?', [archiveId]);
    const name = print?.print_name || 'Your print';
    if (outcome === 'FAILED') {
      send(printer, 'failed', 'Print failed', `${name} stopped at ${progress || 0}%.`, '/archive');
      return;
    }
    const used = Number.isFinite(print?.filament_used_g) ? ` and used ${Math.round(print.filament_used_g)} g` : '';
    send(printer, 'finished', 'Print finished', `${name} is done. It took ${duration(print?.duration_seconds)}${used}.`, '/archive');
  };

  return { printStarted, watchSpools, ranOut, refilled, paused, ended };
}

module.exports = { createPrintAlerts, RUNOUT_STAGE };
