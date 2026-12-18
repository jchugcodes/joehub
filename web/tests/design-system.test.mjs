import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { clampPct, fillTileState, moneyParts, stackShares, tickCells, tickCounts } from "../lib/design-system.mjs";
import { ICON_NAMES, ICON_PATHS, iconPaths } from "../lib/icons.mjs";
import { isGatedPath } from "../lib/live-pages.mjs";
import { decide } from "../lib/gate.mjs";

// DS · Design system foundation: the tokens from Joe's design system, the shared components' math,
// the icon set, and the preview page's production gate.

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

const LIGHT = tokens(light);
const DARK = tokens(dark, LIGHT);

function hex(vars, name) {
  let value = vars[name];
  for (let hops = 0; hops < 6 && value && value.startsWith("var("); hops += 1) value = vars[value.slice(6, -1)];
  if (!value) throw new Error(`no token --${name}`);
  const inner = value.match(/^rgb\(var\(--([a-z0-9-]+)\)\)$/);
  if (inner) value = vars[inner[1]];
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

function contrast(vars, a, b) {
  const [hi, lo] = [luminance(hex(vars, a)), luminance(hex(vars, b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const toHex = (vars, name) => `#${hex(vars, name).map((n) => n.toString(16).padStart(2, "0")).join("")}`;

/** The values in Joe's design system (tokens.json), light then dark. */
const SYSTEM = {
  page: ["#f5f6f4", "#0e1310"],
  surface: ["#ffffff", "#161d18"],
  well: ["#eef0ec", "#222b25"],
  ink: ["#1f2a24", "#ecf1ee"],
  "on-ink": ["#ffffff", "#0e1310"],
  muted: ["#6b746e", "#8c978f"],
  "muted-strong": ["#56605a", "#a3ada6"],
  "line-strong": ["#858d87", "#616b63"],
  brand: ["#ff7a00", "#ffb03a"],
  accent: ["#a84e00", "#ffc14a"],
  warn: ["#c4161c", "#ff4d4d"],
  gain: ["#0b7a52", "#5eecbc"],
  hero: ["#1f2a24", "#222c26"],
  "on-hero": ["#ffffff", "#ecf1ee"],
  "hero-muted": ["#a9b5ad", "#a3ada6"],
  "hero-mid": ["#8fa096", "#83938a"],
  "hero-low": ["#4b5a51", "#465249"],
  "data-blue": ["#1e6fe0", "#3f86ee"],
  "data-gold": ["#a87400", "#b98a1e"],
  "data-cyan": ["#0e93b5", "#22a6c6"],
  "data-pink": ["#c2337f", "#d9488f"],
  "data-violet": ["#6b3fd0", "#8a63ee"],
  "data-slate": ["#64748b", "#8494ab"],
};

test("the design system's colors are in globals.css with their light and dark values", () => {
  for (const [name, [lightValue, darkValue]] of Object.entries(SYSTEM)) {
    assert.equal(toHex(LIGHT, name), lightValue, `light --${name}`);
    assert.equal(toHex(DARK, name), darkValue, `dark --${name}`);
  }
  // muted-aa and muted-strong are one value under two names.
  assert.equal(LIGHT["muted-aa"], "var(--muted-strong)");
  assert.equal(toHex(DARK, "muted-aa"), toHex(DARK, "muted-strong"));
  for (const [name, value] of [["radius-hero", "28px"], ["radius-card", "20px"], ["radius-md", "16px"], ["radius-sm", "12px"], ["radius-tick", "2px"], ["tap", "44px"]]) {
    assert.equal(LIGHT[name], value, name);
  }
});

test("every text role passes AA where the design system allows it, with its stated exceptions", () => {
  for (const [theme, vars] of [["light", LIGHT], ["dark", DARK]]) {
    const pass = (text, ground, min = 4.5) => {
      const ratio = contrast(vars, text, ground);
      assert.ok(ratio >= min, `${theme} ${text} on ${ground} is ${ratio.toFixed(2)}`);
    };
    for (const ground of ["page", "surface", "well"]) {
      pass("ink", ground);
      pass("muted-strong", ground);
    }
    pass("muted", "surface");
    for (const role of ["accent", "warn", "gain"]) for (const ground of ["page", "surface"]) pass(role, ground);
    pass("on-ink", "ink");
    pass("on-brand", "brand");
    pass("on-warn", "warn");
    pass("on-gain", "gain");
    pass("on-hero", "hero");
    pass("hero-muted", "hero");
    // Meaningful edges (checkboxes, inputs, axis lines) and data fills are non-text: 3:1.
    pass("line-strong", "surface", 3);
    for (const data of ["data-blue", "data-gold", "data-cyan", "data-pink", "data-violet", "data-slate"]) pass(data, "surface", 3);
    // The brand on hero is the gauge's lead part.
    pass("brand", "hero", 3);
  }
  // muted on page in light is 4.45:1, so only text 22px and up uses it there (tokens.json).
  const mutedOnPage = contrast(LIGHT, "muted", "page");
  assert.ok(mutedOnPage < 4.5 && mutedOnPage >= 3, mutedOnPage.toFixed(2));
});

test("the older category names point at the data palette, so nothing but gain is green", () => {
  assert.equal(LIGHT["cat-groceries"], "var(--data-blue)");
  assert.equal(LIGHT["cat-dining"], "var(--data-gold)");
  assert.equal(LIGHT["cat-transport"], "var(--data-cyan)");
  assert.equal(LIGHT["cat-shopping"], "var(--data-violet)");
  assert.equal(LIGHT["cat-loan"], "var(--data-pink)");
  assert.equal(LIGHT["cat-subscriptions"], "var(--data-slate)");
  assert.equal(LIGHT["cat-utilities"], "var(--data-slate)");
  assert.equal(LIGHT["cat-income"], "var(--gain)");
  // Dark redefines only the data colors; the category names follow them.
  assert.doesNotMatch(dark, /--cat-/);
  for (const [theme, vars] of [["light", LIGHT], ["dark", DARK]]) {
    for (const name of Object.keys(SYSTEM).filter((key) => key.startsWith("data-"))) {
      const [r, g, b] = hex(vars, name);
      assert.ok(!(g > r && g > b), `${theme} ${name} is not green`);
    }
  }
});

test("tailwind names the new roles, the hero and data sets, the steps, and the number styles", () => {
  const require = createRequire(import.meta.url);
  const extend = require("../tailwind.config.cjs").theme.extend;
  const colors = extend.colors;
  assert.equal(colors.well, "var(--well)");
  assert.equal(colors["on-ink"], "var(--on-ink)");
  assert.equal(colors["muted-strong"], "var(--muted-strong)");
  assert.equal(colors["muted-aa"], "var(--muted-aa)");
  assert.equal(colors["line-strong"], "var(--line-strong)");
  assert.deepEqual(colors.hero, { DEFAULT: "var(--hero)", muted: "var(--hero-muted)", mid: "var(--hero-mid)", low: "var(--hero-low)" });
  assert.equal(colors["on-hero"], "var(--on-hero)");
  assert.deepEqual(Object.keys(colors.data), ["blue", "gold", "cyan", "pink", "violet", "slate"]);
  assert.equal(extend.borderRadius.hero, "var(--radius-hero)");
  assert.equal(extend.borderRadius["ds-md"], "var(--radius-md)");
  assert.equal(extend.borderRadius["ds-sm"], "var(--radius-sm)");
  assert.equal(extend.borderRadius.md, "6px", "the older md keeps its size");
  assert.equal(extend.spacing.tap, "var(--tap)");
  assert.equal(extend.spacing.row, "60px");
  assert.equal(extend.fontSize.score[0], "5rem");
  assert.equal(extend.fontSize.score[1].fontWeight, "600");
  assert.equal(extend.fontSize.figure[0], "2rem");
  assert.equal(extend.fontSize.figure[1].fontWeight, "600");
});

test("the cut corner, ticks and fills are in CSS, and reduced motion stops them", () => {
  const notch = css.match(/\n\.notch \{([^}]*)\}/)[1];
  assert.match(notch, /background: var\(--notch-bg\);/);
  assert.match(notch, /border-bottom-right-radius: 20px;/);
  assert.match(css, /\.notch::before,\s*\.notch::after \{[^}]*width: 26px;[^}]*height: 26px;[^}]*radial-gradient\(circle at 100% 100%, transparent 25\.5px, var\(--notch-bg\) 26px\)/);
  assert.match(css, /\.hero-card \{\s*--notch-bg: var\(--page\);/);
  assert.match(css, /\.ds-ticks \{[^}]*transform: skewX\(-14deg\);/);
  assert.match(css, /\.ds-bar \{[^}]*transform: skewX\(-14deg\);/);
  assert.match(css, /\.ds-stackbar \{[^}]*transform: skewX\(-14deg\);/);
  // Ticks animate only transform and opacity; bars and fields grow.
  const tick = css.match(/@keyframes ds-tick \{([\s\S]*?)\n\}/)[1];
  assert.doesNotMatch(tick.replace(/transform|opacity/g, ""), /[a-z-]+:/);
  assert.match(css, /\.fill-tile-fill \{[^}]*transition: height /);
  assert.match(css, /\.ds-focus:focus-visible \{\s*outline: 2px solid var\(--ink\);\s*outline-offset: 2px;/);
  assert.match(css, /\.hero-card \.ds-focus:focus-visible \{\s*outline-color: var\(--on-hero\);/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .ds-ticks > i"));
  assert.match(reduced.slice(0, 400), /animation: none;\s*transition-duration: 0ms;/);
  assert.match(reduced.slice(0, 400), /\.fill-tile:active \{\s*transform: none;/);
});

test("ticks: the parts always fill exactly the count, and a small part never vanishes", () => {
  assert.deepEqual(tickCounts([{ value: 358 }, { value: 440 }, { value: 300 }], 40), [13, 16, 11]);
  assert.deepEqual(tickCounts([{ value: 18 }, { value: 12 }], 30), [18, 12]);
  assert.deepEqual(tickCounts([{ value: 4 }, { value: 3 }], 7), [4, 3]);
  assert.deepEqual(tickCounts([{ value: 1 }, { value: 999 }], 36), [1, 35]);
  assert.deepEqual(tickCounts([{ value: 0 }, { value: 5 }], 10), [0, 10]);
  // Nothing to show: the track is all empty ticks (the last part), never a blank gauge.
  assert.deepEqual(tickCounts([{ value: 0 }, { value: 0 }], 12), [0, 12]);
  assert.deepEqual(tickCounts([{ value: -5 }, { value: Number.NaN }], 6), [0, 6]);
  assert.deepEqual(tickCounts([], 10), []);
  // Thirds round to whole ticks that still add up.
  assert.deepEqual(tickCounts([{ value: 1 }, { value: 1 }, { value: 1 }], 10), [4, 3, 3]);
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let round = 0; round < 500; round += 1) {
    const parts = Array.from({ length: 1 + Math.floor(random() * 5) }, () => ({ value: random() < 0.2 ? 0 : Math.round(random() * 2000) }));
    const count = 1 + Math.floor(random() * 48);
    const counts = tickCounts(parts, count);
    assert.equal(counts.reduce((sum, c) => sum + c, 0), count, JSON.stringify({ parts, count }));
    const withValue = parts.filter((part) => part.value > 0).length;
    if (withValue <= count) parts.forEach((part, at) => part.value > 0 && assert.ok(counts[at] >= 1, JSON.stringify({ parts, count, counts })));
  }
  assert.deepEqual(tickCells([{ value: 2, color: "a" }, { value: 1, color: "b" }], 3), ["a", "a", "b"]);
});

test("stack bar: shares add up to the whole, in order, without empty parts", () => {
  const shares = stackShares([
    { name: "Rent", value: 1150 },
    { name: "Nothing", value: 0 },
    { name: "Buckets", value: 440 },
    { name: "Refund", value: -20 },
    { name: "Open", value: 150, hatch: true },
  ]);
  assert.deepEqual(shares.map((part) => part.name), ["Rent", "Buckets", "Open"]);
  assert.ok(Math.abs(shares.reduce((sum, part) => sum + part.share, 0) - 1) < 1e-9);
  assert.equal(shares[2].hatch, true);
  assert.deepEqual(stackShares([{ value: 0 }]), []);
});

test("fill tile: over a cap it turns warn with the alert icon and a full field; otherwise the fill is clamped", () => {
  assert.deepEqual(fillTileState({ pct: 140, color: "var(--data-gold)", icon: "dining", over: true }), { over: true, color: "var(--warn)", icon: "alert", pct: 100 });
  assert.deepEqual(fillTileState({ pct: 58, color: "var(--data-blue)", icon: "groceries" }), { over: false, color: "var(--data-blue)", icon: "groceries", pct: 58 });
  assert.equal(fillTileState({ pct: 130, color: "x", icon: "y" }).pct, 100);
  assert.equal(fillTileState({ pct: -3, color: "x", icon: "y" }).pct, 0);
  assert.equal(clampPct("nope"), 0);
  const tile = read("components/FillTile.tsx");
  assert.match(tile, /fillTileState\(\{ pct, color, icon, over \}\)/);
  assert.match(tile, /"data-over": state\.over \? "true" : "false"/);
  assert.match(css, /\.fill-tile\[data-over="true"\] \{\s*background: var\(--warn\);\s*color: var\(--on-warn\);/);
});

test("money: whole dollars with a typographic minus", () => {
  assert.deepEqual(moneyParts(358), { sign: "", digits: "358" });
  assert.deepEqual(moneyParts(-1234.6), { sign: "−", digits: "1,235" });
  assert.deepEqual(moneyParts(-0.2), { sign: "", digits: "0" });
});

test("icons: every name draws at least one well-formed path, including the five drawn to match", () => {
  for (const name of ["ticket", "undo", "expand", "offline", "alert", "home", "finance", "groceries", "dining", "transport", "shopping", "income"]) {
    assert.ok(ICON_NAMES.includes(name), name);
  }
  for (const name of ICON_NAMES) {
    const paths = ICON_PATHS[name];
    assert.ok(Array.isArray(paths) && paths.length > 0, `${name} has paths`);
    for (const d of paths) assert.match(d, /^M[\d.\s,MmLlHhVvCcSsQqTtAaZz-]+$/, `${name}: ${d}`);
  }
  assert.deepEqual(iconPaths("not-an-icon"), ["M12 12h.01"]);
  const icon = read("components/Icon.tsx");
  assert.match(icon, /strokeWidth=\{stroke \?\? strokeWidth \?\? 1\.8\}/);
  assert.match(icon, /strokeLinecap="round"/);
  assert.match(icon, /strokeLinejoin="round"/);
  assert.match(icon, /viewBox="0 0 24 24"/);
});

test("the shared components use the system and carry no emoji", () => {
  const files = ["HeroCard", "Ticks", "Legend", "StackBar", "ProgressBar", "FillTile", "ListRow", "Moment", "Money", "Icon", "DesignPreview"].map((name) => `components/${name}.tsx`);
  for (const file of files) assert.doesNotMatch(read(file), /\p{Extended_Pictographic}/u, file);
  assert.match(read("components/HeroCard.tsx"), /<div className="notch">\{notch\}<\/div>/);
  assert.match(read("components/Ticks.tsx"), /role="img" aria-label=\{label\}/);
  assert.match(read("components/StackBar.tsx"), /role="img" aria-label=\{label\}/);
  assert.match(read("components/ProgressBar.tsx"), /role="img" aria-label=/);
  assert.match(read("components/ListRow.tsx"), /min-h-row/);
});

test("the design preview is gated out of production", async () => {
  assert.equal(isGatedPath("/more/design"), true);
  const open = { NODE_ENV: "development", JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "design-gate-secret-value" };
  const decision = await decide(new Request("http://127.0.0.1/more/design"), { ...open, NEXT_PUBLIC_VERCEL_ENV: "production" }, Date.now());
  assert.equal(decision.type, "redirect");
  assert.equal(decision.location, "/tasks");
  const preview = await decide(new Request("http://127.0.0.1/more/design"), open, Date.now());
  assert.equal(preview.type, "next");
  const page = read("app/more/design/page.tsx");
  assert.match(page, /if \(productionNav\(process\.env\)\) notFound\(\);/);
});
