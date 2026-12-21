import { AlertTriangle, RefreshCcw } from 'lucide-react';
import { colorName } from '../../lib/colors.js';
import { slotNumber, unitName } from '../../lib/ams.js';

const slotName = (settings, printerId, trayId) => {
  const [unitId, index] = String(trayId).split('-');
  return `${unitName(settings, printerId, unitId)} slot ${slotNumber(unitId, parseInt(index, 10) || 0)}`;
};

/** Spools that won't last until the end of the print. */
export default function SpoolWarnings({ warnings, printerId, spools, settings }) {
  return (warnings || []).map((w) => {
    const spool = spools.find((s) => s.id === w.spoolId);
    const name = spool ? `${colorName(spool)} ${spool.material_name || ''}`.trim() : 'The spool';
    const slot = slotName(settings, printerId, w.trayId);
    const short = w.short < 1 ? 'less than 1 g' : `about ${Math.round(w.short)} g`;
    if (w.refillTray) {
      return (
        <div key={w.spoolId} className="ps-banner ps-banner--info" role="status">
          <RefreshCcw size={18} aria-hidden="true" />
          <span>
            <strong>{name} will run out.</strong> {slotName(settings, printerId, w.refillTray)} has a match with enough on it, so the AMS can carry on if auto refill is on.
          </span>
        </div>
      );
    }
    return (
      <div key={w.spoolId} className="ps-banner ps-banner--danger" role="status">
        <AlertTriangle size={18} aria-hidden="true" />
        <span>
          <strong>{name} will run out, {short} short.</strong> {slot} has {Math.round(w.left)} g left and this print needs {Math.round(w.needed)} g.
        </span>
      </div>
    );
  });
}
