#!/usr/bin/env node
/**
 * Draws the v10 icon set from the tile in lib/brand.mjs and writes it into the app:
 *   app/icon.svg              the tab icon, Tangerine with its dark-mode fill
 *   app/favicon.ico           32, 16, and 48 px, for browsers that skip the SVG
 *   app/apple-icon.png        180 px, what an iPhone home-screen shortcut shows
 *   public/brand/icon-*.png   192 and 512 px for the web manifest
 *   public/brand/maskable-*   192 and 512 px with the tile inside the maskable safe zone
 *
 * Run it after changing the tile: `node scripts/brand-icons.mjs`. It needs Playwright with Chromium
 * (not a project dependency; it is only for regenerating these committed files).
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BRAND, MARK_PATH, MARK_VIEWBOX } from "../lib/brand.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

/** The tile's mass sits low-right of its box because the notch is top-left (about 2.2 units with the
 *  larger notch); nudge it back half way. */
const OPTICAL = -1.1;

export function iconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEWBOX}"><style>path{fill:${BRAND.fill}}@media (prefers-color-scheme:dark){path{fill:${BRAND.fillDark}}}</style><path d="${MARK_PATH}"/></svg>\n`;
}

/** The tile on a full-bleed page-color square, the tile `share` of the side wide. */
function plated(size, share) {
  const scale = (size * share) / 28;
  const offset = (size - 32 * scale) / 2 + OPTICAL * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${BRAND.page}"/><path transform="translate(${offset} ${offset}) scale(${scale})" d="${MARK_PATH}" fill="${BRAND.fill}"/></svg>`;
}

/** The tile alone on transparent, filling the box the way the favicon does. */
function bare(size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${MARK_VIEWBOX}"><path d="${MARK_PATH}" fill="${BRAND.fill}"/></svg>`;
}

/** An .ico that wraps PNG images, which every current browser reads. */
export function icoFromPngs(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((png) => png.data)]);
}

async function main() {
  let playwright;
  try {
    playwright = require("playwright");
  } catch {
    console.error("Playwright is not installed. Install it globally (npm i -g playwright) and run this again.");
    process.exit(1);
  }
  const browser = await playwright.chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {});
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const render = async (svg, size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
    return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  };
  try {
    mkdirSync(`${ROOT}public/brand`, { recursive: true });
    writeFileSync(`${ROOT}app/icon.svg`, iconSvg());
    const ico = [];
    for (const size of [32, 16, 48]) ico.push({ size, data: await render(bare(size), size) });
    writeFileSync(`${ROOT}app/favicon.ico`, icoFromPngs(ico));
    writeFileSync(`${ROOT}app/apple-icon.png`, await render(plated(180, 0.6), 180));
    for (const size of [192, 512]) {
      writeFileSync(`${ROOT}public/brand/icon-${size}.png`, await render(bare(size), size));
      writeFileSync(`${ROOT}public/brand/maskable-${size}.png`, await render(plated(size, 0.5), size));
    }
  } finally {
    await browser.close();
  }
  console.log("Wrote app/icon.svg, app/favicon.ico, app/apple-icon.png, and public/brand/*.png");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
