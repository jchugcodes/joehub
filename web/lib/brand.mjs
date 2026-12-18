/**
 * v10 brand geometry and colors, defined once. components/Brand.tsx draws them in the app,
 * and scripts/brand-icons.mjs draws the same shapes into the favicon, home-screen and manifest icons.
 * docs/DESIGN_SYSTEM.md says where each color role is used.
 */

/** Tangerine fill and accent text, light then dark. The app reads them from CSS variables in app/globals.css. */
export const BRAND = {
  fill: "#FF7A00",
  fillDark: "#FFB03A",
  accent: "#A84E00",
  accentDark: "#FFC14A",
  page: "#F5F6F4",
  pageDark: "#0E1310",
  ink: "#1F2A24",
};

/**
 * The tile on a 32-unit grid: a rounded square (2..30, corner radius 7) with its top-left quarter cut
 * away, so it hints at a J (Joe's square mark with the larger notch, Dec 18). The notch runs to the
 * centre (16, 16) with 2-unit fillets. Every straight edge lands on an even unit, so the tile is
 * pixel-sharp at 16px.
 */
export const MARK_VIEWBOX = "0 0 32 32";
export const MARK_PATH = "M16 4A2 2 0 0 1 18 2H23A7 7 0 0 1 30 9V23A7 7 0 0 1 23 30H9A7 7 0 0 1 2 23V18A2 2 0 0 1 4 16H14A2 2 0 0 0 16 14Z";

/**
 * "joehub" as single-weight strokes with a rounded-square o, so it never waits for a web font.
 * Centerlines: x-height 7 to 15, ascenders from 1.2, the j's descender to 20. The baseline is
 * at 16.1 once the stroke is counted, which is 0.24 of the height above the bottom edge.
 */
export const WORDMARK_VIEWBOX = "0 -0.2 69 21.4";
export const WORDMARK_ASPECT = 69 / 21.4;
export const WORDMARK_STROKE = 2.2;
export const WORDMARK_STROKES = [
  "M3.7 7V17.5a2.5 2.5 0 0 1-2.5 2.5", // j
  "M11.1 7h2.8a2.6 2.6 0 0 1 2.6 2.6v2.8a2.6 2.6 0 0 1-2.6 2.6h-2.8a2.6 2.6 0 0 1-2.6-2.6v-2.8a2.6 2.6 0 0 1 2.6-2.6Z", // o, the rounded square
  "M21.3 11H29.3A4 4 0 1 0 28.13 13.83", // e
  "M34.1 1.2V15M34.1 11a4 4 0 0 1 8 0V15", // h
  "M46.9 7V11a4 4 0 0 0 8 0M54.9 7V15", // u
  "M59.7 1.2V15M63.7 7a4 4 0 1 1 0 8a4 4 0 1 1 0-8Z", // b
];
/** The j's dot. */
export const WORDMARK_DOT = { cx: 3.7, cy: 2.7, r: 1.4 };
