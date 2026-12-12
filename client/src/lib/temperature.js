// Temperature and fan decoding, moved unchanged from PrintStatus.jsx.
// The owner has confirmed these readings are correct: do not change the maths.
// Only the fallback target for an idle nozzle was changed (2026-12-12).

export function nozzleReadings(state) {
  const extInfo = state?.raw?.device?.extruder?.info;
  if (Array.isArray(extInfo) && extInfo.length > 1) {
    const labels = ['Left nozzle', 'Right nozzle'];
    const decoded = extInfo.map((ext) => {
      const isPacked = ext.temp > 1000;
      const temp = isPacked ? (ext.temp & 0xFFFF) : (ext.temp || 0);
      const explicitTarget = isPacked ? (ext.temp >> 16) : ext.htar;
      return { ext, temp, explicitTarget };
    });
    // nozzle_target_temper is the active nozzle's target only. An idle nozzle
    // reports no target of its own, so it must not borrow the other one's.
    const extState = state.raw.device.extruder.state;
    const activeId = typeof extState === 'number' ? (extState >> 8) & 1 : undefined;
    const anyExplicit = decoded.some((d) => d.explicitTarget > 1);
    const mayBorrow = (ext) => (activeId !== undefined ? ext.id === activeId : !anyExplicit);
    // Reversed so the left nozzle (originally index 1) comes first.
    return decoded.reverse().map(({ ext, temp, explicitTarget }, i) => {
      const fallback = mayBorrow(ext) ? (state.raw.nozzle_target_temper || 0) : 0;
      const target = explicitTarget > 1 ? explicitTarget : fallback;
      return { label: labels[i] || `Nozzle ${i + 1}`, temp, target };
    });
  }
  return [{ label: 'Nozzle', temp: state?.nozzleTemp || 0, target: state?.nozzleTarget || 0 }];
}

export function chamberReading(state) {
  let temp = state?.chamberTemp || 0;
  let target = state?.chamberTarget || 0;
  if (temp > 150) {
    if (temp > 65535) {
      target = target || ((temp >> 16) & 0xFFFF);
      temp = temp & 0xFFFF;
    } else if (temp > 300 && (temp & 0xFF) <= 150) {
      target = target || ((temp >> 8) & 0xFF);
      temp = temp & 0xFF;
    } else if (temp <= 150000) {
      temp = Math.round(temp / 1000);
    }
  }
  return { temp, target };
}

const FANS = [
  ['cooling_fan_speed', 'Part'],
  ['heatbreak_fan_speed', 'Hotend'],
  ['big_fan1_speed', 'Aux'],
  ['big_fan2_speed', 'Chamber'],
];

export function fanReadings(raw) {
  return FANS.map(([key, label]) => {
    if (!raw) return { label, percent: null };
    const speed = parseInt(raw[key] || 0, 10) || 0;
    return { label, percent: Math.round((speed / 15) * 100) };
  });
}
