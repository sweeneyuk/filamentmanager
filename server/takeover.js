// Which tray did an auto-refill take over from?
//
// On a multi-colour print the printer reaches the refill tray at a colour change, so the tray that was
// feeding just before is usually a different colour, not the one that ran out. Bambu only refills from a
// tray holding the same material and colour, so the run-out tray is the print's tray that matches the new
// tray's filament.

const trayInfo = (amsList, trayId) => {
  if (!trayId || !Array.isArray(amsList)) return null;
  const [unitId, slotId] = String(trayId).split('-');
  const unit = amsList.find((u) => String(u.id) === unitId);
  const tray = unit && Array.isArray(unit.tray) ? unit.tray.find((t) => String(t.id) === slotId) : null;
  if (!tray || !tray.tray_type) return null;
  return {
    type: String(tray.tray_type).toUpperCase().trim(),
    color: String(tray.tray_color || '').replace('#', '').substring(0, 6).toUpperCase(),
  };
};

/**
 * @param {string} newTray     tray now feeding, not one of the print's trays
 * @param {string[]} printTrays trays the print's filaments are currently mapped to
 * @param {object[]} amsList    AMS units as reported by the printer
 * @returns {string|null} the run-out tray, or null when it can't be told apart (or this isn't a refill)
 */
function findTakeoverSource(newTray, printTrays, amsList) {
  const trays = [...new Set((printTrays || []).filter((t) => t && t !== newTray))];
  if (trays.length === 0) return null;
  const want = trayInfo(amsList, newTray);
  if (!want) return trays.length === 1 ? trays[0] : null;
  const matches = trays.filter((t) => {
    const have = trayInfo(amsList, t);
    if (!have) return trays.length === 1;
    return have.type === want.type && (!want.color || !have.color || have.color === want.color);
  });
  return matches.length === 1 ? matches[0] : null;
}

module.exports = { findTakeoverSource, trayInfo };
