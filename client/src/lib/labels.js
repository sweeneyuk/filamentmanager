import qrcode from 'qrcode-generator';

// How a 4 x 6 inch sheet is divided. Each label keeps its QR code on the left and its text on the right.
export const LAYOUTS = [
  { id: 'small', perSheet: 8, label: '8 small labels (2 x 1.5 in)' },
  { id: 'medium', perSheet: 4, label: '4 medium labels (4 x 1.5 in)' },
  { id: 'large', perSheet: 2, label: '2 large labels (4 x 3 in)' },
];

export const spoolUrl = (origin, id) => `${origin}/inventory?spool=${id}`;

/** The spool id from the page address a label opens, or null. */
export function scannedSpoolId(params) {
  const id = Number(params.get('spool'));
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function sheets(items, perSheet) {
  const pages = [];
  for (let i = 0; i < items.length; i += perSheet) pages.push(items.slice(i, i + perSheet));
  return pages;
}

/** A QR code as one SVG path on a grid of `size` squares, including the blank border scanners need. */
export function qrPath(text) {
  const BORDER = 3;
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) path += `M${col + BORDER} ${row + BORDER}h1v1h-1z`;
    }
  }
  return { path, size: count + BORDER * 2 };
}
