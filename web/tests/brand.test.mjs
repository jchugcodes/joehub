import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { BRAND, MARK_PATH } from "../lib/brand.mjs";
import { FIRST_SCREEN, firstScreenReady, LAUNCH, PREPAINT_SCRIPT, shouldLeave } from "../lib/launch.mjs";
import { MOTION } from "../lib/motion.mjs";
import { OVERLAY_EASE } from "../lib/overlay-motion.mjs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const css = read("app/globals.css");
const light = css.slice(css.indexOf(":root {"), css.indexOf("html.dark,"));
const dark = css.slice(css.indexOf("html.dark,"), css.indexOf("}", css.indexOf("html.dark,")));

function tokens(block, base = {}) {
  const out = { ...base };
  for (const match of block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[match[1]] = match[2].trim();
  return out;
}

/** Resolve a role to [r, g, b] from the CSS tokens: a hex, an "r g b" triple, or rgb(var(--x-rgb)). */
function rgb(vars, name) {
  let value = vars[name];
  for (let hops = 0; hops < 6 && value && value.startsWith("var("); hops += 1) value = vars[value.slice(6, -1)];
  if (!value) throw new Error(`no token --${name}`);
  const inner = value.match(/^rgb\(var\(--([a-z0-9-]+)\)\)$/);
  if (inner) return rgb(vars, inner[1]);
  if (/^#[0-9a-f]{6}$/i.test(value)) return [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16));
  if (/^\d+ \d+ \d+$/.test(value)) return value.split(" ").map(Number);
  throw new Error(`cannot read --${name}: ${value}`);
}

function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const LIGHT = tokens(light);
const DARK = tokens(dark, LIGHT);

test("the v10 roles carry the approved values in light and dark", () => {
  assert.deepEqual(rgb(LIGHT, "brand"), [255, 122, 0]);
  assert.deepEqual(rgb(DARK, "brand"), [255, 176, 58]);
  assert.deepEqual(rgb(LIGHT, "accent"), [168, 78, 0]);
  assert.deepEqual(rgb(DARK, "accent"), [255, 193, 74]);
  assert.deepEqual(rgb(LIGHT, "warn"), [196, 22, 28]);
  assert.deepEqual(rgb(DARK, "warn"), [255, 77, 77]);
  assert.deepEqual(rgb(LIGHT, "gain"), [11, 122, 82]);
  assert.deepEqual(rgb(DARK, "gain"), [94, 236, 188]);
  assert.equal(BRAND.fill, "#FF7A00");
  assert.equal(BRAND.fillDark, "#FFB03A");
});

test("every text role meets AA on the page and on surfaces, and text on a fill uses its pair", () => {
  for (const [theme, vars] of [["light", LIGHT], ["dark", DARK]]) {
    for (const role of ["accent", "warn", "gain", "ink", "muted-aa"]) {
      for (const ground of ["page", "surface"]) {
        const ratio = contrast(rgb(vars, role), rgb(vars, ground));
        assert.ok(ratio >= 4.5, `${theme} ${role} on ${ground} is ${ratio.toFixed(2)}`);
      }
    }
    for (const [fill, text] of [["brand", "on-brand"], ["warn", "on-warn"], ["gain", "on-gain"], ["ink", "page"]]) {
      const ratio = contrast(rgb(vars, fill), rgb(vars, text));
      assert.ok(ratio >= 4.5, `${theme} ${text} on ${fill} is ${ratio.toFixed(2)}`);
    }
  }
  // Tangerine is a fill, never a text color: it fails as text on white.
  assert.ok(contrast(rgb(LIGHT, "brand"), rgb(LIGHT, "surface")) < 3);
});

function sources(dir) {
  const out = [];
  for (const name of readdirSync(new URL(dir, root))) {
    const path = `${dir}/${name}`;
    if (statSync(new URL(path, root)).isDirectory()) out.push(...sources(path));
    else if (/\.(tsx|ts)$/.test(name)) out.push(path);
  }
  return out;
}

test("the brand fill is never used as a text color, and screens use roles instead of the old literals", () => {
  const files = [...sources("app"), ...sources("components")];
  for (const file of files) {
    const text = read(file);
    if (file !== "components/Brand.tsx") assert.doesNotMatch(text, /\btext-brand\b/, file);
  }
  const live = [
    "app/tasks/page.tsx",
    "app/grocery/page.tsx",
    "app/signin/page.tsx",
    "app/more/settings/page.tsx",
    "components/AppShell.tsx",
    "components/FinanceNow.tsx",
    "components/FinanceTabs.tsx",
    "components/Runway.tsx",
    "components/FinanceSpending.tsx",
    "components/FinanceCategory.tsx",
    "components/FinanceAccounts.tsx",
    "components/FinanceBills.tsx",
    "components/FinanceGoals.tsx",
    "components/FinanceTransactions.tsx",
    "app/finance/caps/page.tsx",
    "components/OverlayPanel.tsx",
  ];
  for (const file of live) {
    const text = read(file);
    assert.doesNotMatch(text, /\[#(?:E07A5F|2E8B6A|4EAE86|246C53)|"#E07A5F"|--finance-rgb|bg-finance-primary|text-white/i, file);
  }
  // Tasks and Grocery hold no money, so they hold no green.
  for (const file of ["app/tasks/page.tsx", "app/grocery/page.tsx"]) assert.doesNotMatch(read(file), /--gain|\b(?:bg|text|border)-gain\b/, file);
  // The selected tab is one state everywhere: accent text on a brand-fill pill.
  const shell = read("components/AppShell.tsx");
  assert.match(shell, /const ACTIVE_TEXT = "text-accent";/);
  assert.match(shell, /const ACTIVE_PILL = "bg-brand\/\[0\.14\]";/);
  // Finance's four names: the selected one carries the slanted brand tick under it (FV).
  assert.match(css, /\.finance-tab-row \.finance-toptab\[aria-current="page"\] \.finance-tab-label::after \{[^}]*background: var\(--brand\);\s*transform: skewX\(-14deg\);/);
});

test("tailwind maps the role names and points the older finance names at the roles", () => {
  const require = createRequire(import.meta.url);
  const colors = require("../tailwind.config.cjs").theme.extend.colors;
  assert.equal(colors.brand, "rgb(var(--brand-rgb) / <alpha-value>)");
  assert.equal(colors["on-brand"], "var(--on-brand)");
  assert.equal(colors.accent, "rgb(var(--accent-rgb) / <alpha-value>)");
  assert.equal(colors.warn, "rgb(var(--warn-rgb) / <alpha-value>)");
  assert.equal(colors.gain, "rgb(var(--gain-rgb) / <alpha-value>)");
  assert.equal(colors.finance.primary, colors.accent);
  assert.equal(colors.finance.positive, colors.gain);
  assert.equal(colors.finance.dining, colors.warn);
  assert.equal(colors.finance.warning, colors.warn);
});

test("motion tokens are one set, shared by CSS, JavaScript, and the sheets", () => {
  const value = (name) => (light.match(new RegExp(`--${name}:\\s*([^;]+);`)) || [])[1];
  assert.equal(value("motion-quick"), `${MOTION.quickMs}ms`);
  assert.equal(value("motion-base"), `${MOTION.baseMs}ms`);
  assert.equal(value("motion-slow"), `${MOTION.slowMs}ms`);
  assert.equal(value("ease-standard"), MOTION.easeStandard);
  assert.equal(value("ease-fade"), MOTION.easeFade);
  assert.equal(MOTION.easeStandard, OVERLAY_EASE);
  assert.equal(LAUNCH.fadeMs, MOTION.baseMs);
  assert.equal(LAUNCH.reducedFadeMs, MOTION.quickMs);
});

test("the launch screen waits only for the first screen, briefly, and has a hard stop", () => {
  assert.ok(LAUNCH.minMs <= 400, "the minimum hold stays a few hundred ms");
  assert.ok(LAUNCH.waitMs <= 1500, "the wait after hydration is short");
  assert.ok(LAUNCH.fallbackMs <= 4000 && LAUNCH.fallbackMs > LAUNCH.waitMs + LAUNCH.minMs);
  assert.equal(shouldLeave({ sinceNavigation: 200, sinceHydration: 50, ready: true }), false, "too soon: it would flash");
  assert.equal(shouldLeave({ sinceNavigation: LAUNCH.minMs, sinceHydration: 50, ready: true }), true);
  assert.equal(shouldLeave({ sinceNavigation: 2000, sinceHydration: 500, ready: false }), false, "still loading");
  assert.equal(shouldLeave({ sinceNavigation: 300, sinceHydration: LAUNCH.waitMs, ready: false }), true, "never sticks");
  const doc = (match) => ({ querySelector: (selector) => (selector === FIRST_SCREEN && match ? {} : null) });
  assert.equal(firstScreenReady(doc(true)), true);
  assert.equal(firstScreenReady(doc(false)), false);
  assert.match(FIRST_SCREEN, /#content \[data-ready="true"\]/);
  assert.match(FIRST_SCREEN, /#content \[data-ready="error"\]/);
});

test("CSS hides the launch screen on its own, fades it on hand-off, and respects reduced motion", () => {
  const rule = css.match(/\n\.launch-screen \{([^}]*)\}/)[1];
  assert.match(rule, /position: fixed;/);
  // It takes taps while it is up, so nothing reaches the controls hidden under it.
  assert.match(rule, /pointer-events: auto;/);
  assert.doesNotMatch(rule, /pointer-events: none;/);
  assert.match(rule, /background: var\(--page\);/);
  assert.match(rule, new RegExp(`animation: launch-fallback var\\(--motion-base\\) var\\(--ease-fade\\) ${LAUNCH.fallbackMs}ms forwards;`));
  assert.match(css, /@keyframes launch-fallback \{\s*to \{\s*opacity: 0;\s*visibility: hidden;\s*\}\s*\}/);
  const out = css.match(/\.launch-screen\[data-launch="out"\] \{([^}]*)\}/)[1];
  assert.match(out, /opacity: 0;/);
  assert.match(out, /pointer-events: none;/, "taps go through as soon as it starts to leave");
  assert.match(out, /animation: none;/);
  assert.match(out, /transition: opacity var\(--motion-base\) var\(--ease-fade\);/);
  assert.match(css, /html\[data-launch="skip"\] \.launch-screen \{\s*display: none;/);
  // Later screens add their own reduced-motion blocks, so find the one that holds the launch screen.
  const reducedAt = css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .launch-screen[data-launch=\"out\"]");
  assert.ok(reducedAt >= 0, "a reduced-motion block covers the launch screen");
  const reduced = css.slice(reducedAt);
  assert.match(reduced, /\.launch-screen\[data-launch="out"\] \{\s*transition-duration: var\(--motion-quick\);/);
  assert.match(reduced, /transform: none;/);
});

function prepaint({ saved = null, systemDark = false, path = "/tasks", search = "", storageThrows = false, referrer = "", origin = "https://joehub.example" } = {}) {
  const classes = new Set();
  const documentElement = { dataset: {}, classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) } };
  const context = {
    document: { documentElement, referrer },
    localStorage: { getItem: () => { if (storageThrows) throw new Error("blocked"); return saved; } },
    matchMedia: (query) => ({ matches: query.includes("dark") && systemDark }),
    location: { pathname: path, search, origin },
  };
  vm.runInNewContext(PREPAINT_SCRIPT, context);
  return { dark: classes.has("dark"), ...documentElement.dataset };
}

test("the pre-paint script sets the theme and skips the launch screen only over a sign-in error", () => {
  assert.deepEqual(prepaint({ saved: "dark" }), { dark: true, appearance: "dark", theme: "dark" });
  assert.deepEqual(prepaint({ saved: "light", systemDark: true }), { dark: false, appearance: "light", theme: "light" });
  assert.deepEqual(prepaint({ systemDark: true }), { dark: true, appearance: "system", theme: "dark" });
  assert.deepEqual(prepaint({ storageThrows: true, systemDark: true }), { dark: true, appearance: "system", theme: "dark" });
  assert.equal(prepaint({ path: "/signin", search: "?e=expired&next=%2Fgrocery" }).launch, "skip");
  assert.equal(prepaint({ path: "/signin" }).launch, undefined);
  assert.equal(prepaint({ path: "/tasks", search: "?e=1" }).launch, undefined);
});

test("a full load from a joehub page skips the launch screen; a cold open or another site does not", () => {
  // Caps Save reloads Spending with window.location.assign: the app was already open.
  assert.equal(prepaint({ path: "/finance/spending", referrer: "https://joehub.example/finance/caps?week=2026-11-30" }).launch, "skip");
  assert.equal(prepaint({ path: "/grocery", referrer: "https://joehub.example/" }).launch, "skip");
  // The theme is still set first.
  assert.deepEqual(prepaint({ saved: "dark", referrer: "https://joehub.example/tasks" }), { dark: true, appearance: "dark", theme: "dark", launch: "skip" });
  // A home-screen open has no referrer; Google's redirect after sign-in is another origin.
  assert.equal(prepaint({ path: "/tasks" }).launch, undefined);
  assert.equal(prepaint({ path: "/tasks", referrer: "https://accounts.google.com/" }).launch, undefined);
  // Only the exact origin counts: not a look-alike host or a different port.
  assert.equal(prepaint({ path: "/tasks", referrer: "https://joehub.example.evil.test/" }).launch, undefined);
  assert.equal(prepaint({ path: "/tasks", referrer: "https://joehub.example:8443/tasks" }).launch, undefined);
});

test("the root layout renders the launch screen first, with the pre-paint script in the head", () => {
  const layout = read("app/layout.tsx");
  assert.match(layout, /<head>\s*\{[^}]*\}\s*<script id="joehub-prepaint" dangerouslySetInnerHTML=\{\{ __html: PREPAINT_SCRIPT \}\} \/>\s*<\/head>/);
  assert.ok(layout.indexOf("<LaunchScreen version={VERSION} />") < layout.indexOf("<Suspense"), "outside and before the app's Suspense boundary");
  assert.match(layout, /const VERSION = process\.env\.NEXT_PUBLIC_JOEHUB_VERSION \|\| "dev";/);
  assert.doesNotMatch(layout, /next\/script|beforeInteractive/);
  const screen = read("components/LaunchScreen.tsx");
  assert.match(screen, /joehub \{version\}/);
  assert.match(screen, /aria-hidden="true"/);
  assert.doesNotMatch(screen, /fetch\(|\/api\//, "the launch screen never loads account data");
});

function pngSize(path) {
  const bytes = readFileSync(new URL(path, root));
  assert.equal(bytes.subarray(1, 4).toString("latin1"), "PNG", path);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

test("the icon set is drawn from the one tile and is the right size", () => {
  // The square tile with the larger notch (Joe, Dec 18): the top-left quarter is cut to the centre.
  assert.equal(MARK_PATH, "M16 4A2 2 0 0 1 18 2H23A7 7 0 0 1 30 9V23A7 7 0 0 1 23 30H9A7 7 0 0 1 2 23V18A2 2 0 0 1 4 16H14A2 2 0 0 0 16 14Z");
  const svg = read("app/icon.svg");
  assert.ok(svg.includes(`d="${MARK_PATH}"`));
  assert.match(svg, new RegExp(`fill:${BRAND.fill}`));
  assert.match(svg, new RegExp(`@media \\(prefers-color-scheme:dark\\)\\{path\\{fill:${BRAND.fillDark}\\}\\}`));
  assert.ok(read("components/Brand.tsx").includes("MARK_PATH"));
  assert.deepEqual(pngSize("app/apple-icon.png"), [180, 180]);
  for (const size of [192, 512]) {
    assert.deepEqual(pngSize(`public/brand/icon-${size}.png`), [size, size]);
    assert.deepEqual(pngSize(`public/brand/maskable-${size}.png`), [size, size]);
  }
  const ico = readFileSync(new URL("app/favicon.ico", root));
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, at) => ico.readUInt8(6 + at * 16)).sort((a, b) => a - b);
  assert.deepEqual(sizes, [16, 32, 48]);
});

test("the manifest opens in the browser, and nothing turns on iOS standalone mode", () => {
  const manifest = read("app/manifest.ts");
  assert.match(manifest, /display: "browser"/);
  assert.doesNotMatch(manifest, /"standalone"|"fullscreen"|"minimal-ui"/);
  for (const icon of ["icon-192", "icon-512", "maskable-192", "maskable-512"]) assert.match(manifest, new RegExp(`/brand/${icon}\\.png`));
  assert.match(manifest, /purpose: "maskable"/);
  for (const file of [...sources("app"), ...sources("components")]) {
    assert.doesNotMatch(read(file), /name="(?:apple-)?mobile-web-app-capable"|appleWebApp/, file);
  }
});

test("icons and the manifest skip the sign-in gate, and pages still go through it", () => {
  const source = read("middleware.ts");
  // The matcher is a JS string literal: JSON.parse reads its escapes the same way.
  const pattern = JSON.parse(source.match(/matcher: \[\s*("(?:[^"\\]|\\.)+")\s*,?\s*\]/)[1]);
  const matcher = new RegExp(`^${pattern}$`);
  for (const path of ["/favicon.ico", "/icon.svg", "/apple-icon.png", "/manifest.webmanifest", "/brand/icon-192.png", "/brand/maskable-512.png", "/_next/static/chunks/app.js", "/_next/image"]) {
    assert.equal(matcher.test(path), false, path);
  }
  for (const path of ["/tasks", "/grocery", "/finance/bills", "/signin", "/api/tasks", "/", "/more/settings"]) {
    assert.equal(matcher.test(path), true, path);
  }
  // Crafted paths that only start like a public file still go through the gate.
  for (const path of [
    "/icon.svg.html",
    "/icon.svgx",
    "/favicon.icox",
    "/faviconXico",
    "/apple-icon.png/../tasks",
    "/manifest.webmanifest/x",
    "/manifest.webmanifest.json",
    "/brand/icon-192.pngx",
    "/brand/icon-192.png/x",
    "/brand/other.png",
    "/brand/",
    "/brandx",
    "/_next/staticx",
    "/_next/imagex",
    "/finance/icon.svg",
  ]) {
    assert.equal(matcher.test(path), true, path);
  }
});
