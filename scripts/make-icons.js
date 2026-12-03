/*
 * Generates the app icons from the SVG below:  npm run icons   (needs Playwright: npm i -g playwright)
 *
 * Outputs into assets/:
 *   icon.png (1024), icon.icns (macOS, PNG entries), icon.ico (Windows, PNG entries),
 *   trayTemplate.png / trayTemplate@2x.png (macOS menu bar, black on transparent),
 *   tray.png / tray@2x.png (colored, small)
 * No macOS-only tools needed: .icns and .ico are written directly.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ASSETS = path.join(__dirname, '..', 'assets');
const TILE = '#2f5d7c';

// A parcel with a check mark: orders that are ready to go.
const glyph = (stroke, width) => `
  <g fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3.2 20 7.6v8.8L12 20.8 4 16.4V7.6z"/>
    <path d="M4 7.6 12 12l8-4.4M12 12v8.8"/>
    <path d="m8 5.4 8 4.4"/>
  </g>`;

const appIcon = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
  <rect x="100" y="100" width="824" height="824" rx="185" fill="${TILE}"/>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)"/>
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".10"/><stop offset="1" stop-color="#000" stop-opacity=".10"/></linearGradient></defs>
  <g transform="translate(232 222) scale(23.3)">${glyph('#ffffff', 1.55)}</g>
  <circle cx="712" cy="704" r="128" fill="#ffffff"/>
  <path d="m654 704 40 40 76-82" fill="none" stroke="${TILE}" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const trayIcon = (size, color) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">${glyph(color, 1.9)}</svg>`;

async function render(page, svg, size) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  return page.locator('svg').screenshot({ omitBackground: true });
}

function ico(images) {
  // images: [{ size, png }]
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const dir = images.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...dir, ...images.map((i) => i.png)]);
}

function icns(entries) {
  // entries: [{ type: 'ic07', png }]
  const parts = entries.map(({ type, png }) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 'ascii');
    h.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([h, png]);
  });
  const total = 8 + parts.reduce((n, p) => n + p.length, 0);
  const h = Buffer.alloc(8);
  h.write('icns', 0, 'ascii');
  h.writeUInt32BE(total, 4);
  return Buffer.concat([h, ...parts]);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const png = {};
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) png[s] = await render(page, appIcon(s), s);
  fs.writeFileSync(path.join(ASSETS, 'icon.png'), png[1024]);
  fs.writeFileSync(path.join(ASSETS, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: png[size] }))));
  fs.writeFileSync(path.join(ASSETS, 'icon.icns'), icns([
    { type: 'icp4', png: png[16] }, { type: 'icp5', png: png[32] }, { type: 'icp6', png: png[64] },
    { type: 'ic07', png: png[128] }, { type: 'ic08', png: png[256] }, { type: 'ic09', png: png[512] }, { type: 'ic10', png: png[1024] },
    { type: 'ic11', png: png[32] }, { type: 'ic12', png: png[64] }, { type: 'ic13', png: png[256] }, { type: 'ic14', png: png[512] },
  ]));
  fs.writeFileSync(path.join(ASSETS, 'trayTemplate.png'), await render(page, trayIcon(16, '#000'), 16));
  fs.writeFileSync(path.join(ASSETS, 'trayTemplate@2x.png'), await render(page, trayIcon(32, '#000'), 32));
  fs.writeFileSync(path.join(ASSETS, 'tray.png'), await render(page, trayIcon(16, TILE), 16));
  fs.writeFileSync(path.join(ASSETS, 'tray@2x.png'), await render(page, trayIcon(32, TILE), 32));
  await browser.close();
  console.log('Icons written to', ASSETS);
})();
