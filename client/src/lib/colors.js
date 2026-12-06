function hexToHsl(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let hue;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  return { h: (hue * 60 + 360) % 360, s, l };
}

/** Plain-English colour family for a hex value, so the label always agrees with the swatch. */
export function nameFromHex(hex) {
  const { h, s, l } = hexToHsl(hex);
  if (l < 0.12) return 'Black';
  if (l > 0.92) return 'White';
  if (s < 0.12) return l < 0.35 ? 'Dark gray' : l > 0.8 ? 'Silver' : 'Gray';
  if (l > 0.85 && s < 0.6 && h >= 25 && h < 70) return 'Beige';
  if (h < 15 || h >= 345) return l > 0.7 ? 'Pink' : 'Red';
  if (h < 45) return l < 0.4 ? 'Brown' : 'Orange';
  if (h < 65) return s > 0.5 && l > 0.45 && h < 52 ? 'Gold' : 'Yellow';
  if (h < 160) return 'Green';
  if (h < 200) return 'Teal';
  if (h < 255) return 'Blue';
  if (h < 275) return 'Indigo';
  if (h < 300) return 'Purple';
  return l > 0.7 ? 'Pink' : 'Magenta';
}

// A custom colour_name wins when set; otherwise derive the label from the hex.
export function colorName(spool) {
  const custom = typeof spool?.color_name === 'string' ? spool.color_name.trim() : '';
  if (custom) return custom;
  if (spool?.color && /^#?[0-9a-f]{3,8}$/i.test(spool.color)) {
    return nameFromHex(spool.color);
  }
  return 'Unknown';
}

export function trayHex(trayColor) {
  if (!trayColor || typeof trayColor !== 'string') return null;
  const hex = trayColor.substring(0, 6);
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toLowerCase()}` : null;
}
