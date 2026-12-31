// Draws the app icons from the Orbit ring (the sidebar logo) in the token colours.
// Run after changing the logo or its colours: node dev/make-icons.mjs (needs Playwright's Chromium).
// Installed apps only fetch an icon again when its address changes, so rename the files if the drawing changes.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = (name) => new URL(`../public/${name}`, import.meta.url);
const tokens = readFileSync(new URL('../src/ui/tokens.css', import.meta.url), 'utf8');
const token = (name) => tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`))[1];

// diameter: outer ring size out of 100. The band is 8/30 of it, as in .ui-nav__logo.
// corner: tile corner radius, or null for no tile.
function icon({ diameter, corner }) {
  const band = (diameter * 8) / 30;
  const tile = corner === null ? '' : `\n  <rect width="100" height="100" rx="${corner}" fill="${token('bg')}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${tile}
  <circle cx="50" cy="50" r="${+((diameter - band) / 2).toFixed(2)}" fill="none" stroke="${token('accent')}" stroke-width="${+band.toFixed(2)}"/>
</svg>
`;
}

writeFileSync(out('favicon.svg'), icon({ diameter: 96, corner: null }));

const rounded = icon({ diameter: 68, corner: 22 });
const fullBleed = icon({ diameter: 60, corner: 0 }); // phones crop this to their own shape
const browser = await chromium.launch();
for (const [name, size, svg] of [
  ['orbit-192.png', 192, rounded],
  ['orbit-512.png', 512, rounded],
  ['orbit-maskable-512.png', 512, fullBleed],
  ['orbit-apple-180.png', 180, fullBleed],
]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
  await page.screenshot({ path: out(name).pathname, omitBackground: true });
  await page.close();
}
await browser.close();
