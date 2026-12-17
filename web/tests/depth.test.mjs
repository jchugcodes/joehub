import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

// XL · Loading and depth: the depth tokens, where they are applied, the loading and motion rules,
// and contrast on the translucent surfaces in their worst cases.

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const css = read("app/globals.css");
const lightBlock = css.slice(css.indexOf(":root {"), css.indexOf("html.dark,"));
const darkBlock = css.slice(css.indexOf("html.dark,"), css.indexOf("}", css.indexOf("html.dark,")));

function tokens(block, base = {}) {
  const out = { ...base };
  for (const match of block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[match[1]] = match[2].trim();
  return out;
}

const LIGHT = tokens(lightBlock);
const DARK = tokens(darkBlock, LIGHT);

/** A token as [r, g, b, alpha]: a hex, an "r g b" triple, rgb(var(--x)), or rgb(r g b / a). */
function color(vars, name) {
  let value = vars[name];
  for (let hops = 0; hops < 6 && value && value.startsWith("var("); hops += 1) value = vars[value.slice(6, -1)];
  if (!value) throw new Error(`no token --${name}`);
  if (/^#[0-9a-f]{6}$/i.test(value)) return [...[1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)), 1];
  if (/^\d+ \d+ \d+$/.test(value)) return [...value.split(" ").map(Number), 1];
  const inner = value.match(/^rgb\(var\(--([a-z0-9-]+)\)\)$/);
  if (inner) return color(vars, inner[1]);
  const alpha = value.match(/^rgb\((\d+) (\d+) (\d+) \/ ([0-9.]+)\)$/);
  if (alpha) return [Number(alpha[1]), Number(alpha[2]), Number(alpha[3]), Number(alpha[4])];
  throw new Error(`cannot read --${name}: ${value}`);
}

function over([r, g, b, a], [r2, g2, b2]) {
  return [r * a + r2 * (1 - a), g * a + g2 * (1 - a), b * a + b2 * (1 - a), 1];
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

test("the depth levels are defined once, with light shadows and a dark highlight instead of black", () => {
  for (const name of ["shadow-raised", "shadow-floating", "shadow-bar", "shadow-overlay", "glass-bar", "glass-overlay", "glass-filter", "scrim", "reveal-rise"]) {
    assert.equal((lightBlock.match(new RegExp(`--${name}:`, "g")) || []).length, 1, `light --${name}`);
  }
  for (const name of ["shadow-raised", "shadow-floating", "shadow-bar", "shadow-overlay", "glass-bar", "glass-overlay", "scrim"]) {
    assert.equal((darkBlock.match(new RegExp(`--${name}:`, "g")) || []).length, 1, `dark --${name}`);
  }
  // Light: soft, layered, tinted with the ink's hue rather than pure black.
  assert.match(LIGHT["shadow-raised"], /^0 1px 2px .*, 0 2px 8px -2px /);
  assert.match(LIGHT["shadow-overlay"], /0 16px 48px/);
  assert.equal(LIGHT["shadow-rgb"], "22 32 26");
  // Dark: a faint top highlight and a hairline edge, and no drop shadow.
  for (const name of ["shadow-raised", "shadow-floating", "shadow-bar", "shadow-overlay"]) {
    assert.match(DARK[name], /^inset 0 1px 0 rgb\(255 255 255 \/ 0\.\d+\)/, `dark ${name}`);
    for (const part of DARK[name].split(/,(?![^(]*\))/)) {
      assert.match(part.trim(), /^(inset 0 1px 0|0 0 0 1px) rgb\(255 255 255/, `dark ${name}: ${part}`);
    }
  }
  // Older names point at the new ones.
  assert.equal(LIGHT["tab-bg"], "var(--glass-bar)");
});

test("tailwind names the levels, and the older shadow sizes point at them", () => {
  const require = createRequire(import.meta.url);
  const shadows = require("../tailwind.config.cjs").theme.extend.boxShadow;
  assert.equal(shadows.raised, "var(--shadow-raised)");
  assert.equal(shadows.floating, "var(--shadow-floating)");
  assert.equal(shadows.overlay, "var(--shadow-overlay)");
  assert.equal(shadows.lg, "var(--shadow-floating)");
  assert.equal(shadows.xl, "var(--shadow-floating)");
  assert.equal(shadows["2xl"], "var(--shadow-overlay)");
});

test("the shared components carry the levels, so screens get depth without their own shadows", () => {
  assert.match(css, /\.card \{[^}]*box-shadow: var\(--shadow-raised\);/);
  assert.match(read("components/Skeleton.tsx"), /border border-line bg-surface shadow-raised/);
  const shell = read("components/AppShell.tsx");
  assert.match(shell, /<ul className="glass-bar /);
  assert.doesNotMatch(shell, /bg-tab|backdrop-blur/);
  const panel = read("components/OverlayPanel.tsx");
  assert.match(panel, /glass-overlay absolute inset-y-0 right-0 w-\[342px\]/, "the phone panel is glass");
  assert.match(panel, /\$\{phase === "enter" \? "" : "shadow-overlay"\} \$\{wide \? "absolute inset-0 border-l border-line bg-surface"/, "the desktop panel is solid, with the overlay shadow once it moves");
  assert.match(panel, /data-overlay="scrim"[\s\S]*className="scrim absolute inset-0"/, "the page behind a phone panel dims");
  assert.match(panel, /clipPath: "inset\(0 0 0 -48px\)"/, "the desktop pin lets the shadow show and still clips the slide");
  assert.match(panel, /scrim scrim-enter fixed inset-0 z-50/, "the confirm dialog's scrim");
  assert.match(panel, /dialog-enter w-full max-w-\[280px\] rounded-\[20px\] bg-surface p-4 shadow-overlay/);
  const sheet = read("components/Sheet.tsx");
  assert.equal((sheet.match(/glass-overlay sheet-enter/g) || []).length, 2, "the short phone sheets rise in, in glass");
  assert.match(sheet, /className="sheet-enter fixed inset-x-0 z-10 [^"]*bg-surface shadow-overlay"/, "the full-height form sheet rises in, solid");
  assert.equal((sheet.match(/scrim scrim-enter absolute inset-0/g) || []).length, 2);
  assert.match(sheet, /panel-enter sticky top-2/, "the docked desktop sheet settles in");
  for (const [file, text] of [["OverlayPanel", panel], ["Sheet", sheet]]) assert.doesNotMatch(text, /shadow-2xl/, `${file} names the overlay level`);
  // Every dialog shares the scrim and the settle-in, including the hand-rolled confirms.
  const dialogs = {
    "app/tasks/page.tsx": 1,
    "app/grocery/page.tsx": 2,
    // Accounts' hand-rolled confirm went with its dead non-overlay layout; it uses the shared ConfirmDialog.
    "components/FinanceAccounts.tsx": 0,
    // Bills' hand-rolled confirm went the same way (FO).
    "components/FinanceBills.tsx": 0,
    "components/FinanceTransactions.tsx": 0,
    "components/OverlayPanel.tsx": 1,
  };
  for (const [file, count] of Object.entries(dialogs)) {
    const text = read(file);
    assert.doesNotMatch(text, /bg-black\/\d+/, `${file} uses the scrim token`);
    assert.equal((text.match(/scrim scrim-enter fixed inset-0 z-50/g) || []).length, count, `${file} scrims`);
    assert.equal((text.match(/dialog-enter /g) || []).length, count, `${file} dialogs settle in`);
  }
  assert.match(read("components/FinanceAccounts.tsx"), /<ConfirmDialog\s+title="Delete this account\?"/);
  // Transactions' hand-rolled Reset confirm moved into the transaction's panel, on the shared ConfirmDialog (FO).
  assert.match(read("components/FinanceTransactions.tsx"), /<ConfirmDialog\s+title="Reset to Ledger\?"/);
  assert.doesNotMatch(read("components/Sheet.tsx"), /bg-black\/\d+/);
  // The add buttons float.
  assert.match(read("app/tasks/page.tsx"), /aria-label="Add a task" className="reveal fixed [^"]*shadow-floating"/);
  assert.match(read("app/grocery/page.tsx"), /className="reveal fixed bottom-\[100px\][^"]*shadow-floating/);
});

test("glass falls back to the solid surface without backdrop-filter or when less transparency is asked for", () => {
  assert.match(css, /\.glass-bar \{\s*background: var\(--glass-bar\);\s*-webkit-backdrop-filter: var\(--glass-filter\);\s*backdrop-filter: var\(--glass-filter\);/);
  assert.match(css, /\.glass-overlay \{\s*--muted: var\(--muted-aa\);\s*background: var\(--glass-overlay\);\s*-webkit-backdrop-filter: var\(--glass-filter\);\s*backdrop-filter: var\(--glass-filter\);/);
  const supports = css.slice(css.indexOf("@supports not ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px)))"));
  assert.match(supports, /^@supports not[^{]*\{\s*\.glass-bar,\s*\.glass-overlay \{\s*background: var\(--surface\);/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-transparency: reduce)"));
  assert.match(reduced, /\.glass-bar,\s*\.glass-overlay \{\s*background: var\(--surface\);\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;/);
  // Blur stays small: one filter, on the tab bar and the short sheets and panels only. The scrim only dims,
  // so no two blurs ever stack while a panel slides.
  assert.equal(LIGHT["glass-filter"], "saturate(1.4) blur(24px)");
  assert.match(css, /\.scrim \{\s*background: var\(--scrim\);\s*\}/);
  assert.equal((css.match(/backdrop-filter: var\(/g) || []).length, 4, "glass-bar and glass-overlay, each with the -webkit- twin");
});

test("text passes AA on the glass even with the most contrasting color filling the blur behind it", () => {
  // Worst cases: the blur never averages anything away, and the backdrop is solid ink, the brand fill,
  // warn, the page, or the scrim over ink. Real backdrops are blurred page content, so this is strict.
  for (const [theme, vars] of [["light", LIGHT], ["dark", DARK]]) {
    const backdrops = {
      ink: color(vars, "ink"),
      brand: color(vars, "brand"),
      warn: color(vars, "warn"),
      page: color(vars, "page"),
      "scrim over ink": over(color(vars, "scrim"), color(vars, "ink")),
      "scrim over brand": over(color(vars, "scrim"), color(vars, "brand")),
    };
    // The tab bar: the selected label in accent, the others in muted-aa (AppShell's INACTIVE_TEXT).
    for (const [backdrop, under] of Object.entries(backdrops)) {
      const ground = over(color(vars, "glass-bar"), under);
      for (const role of ["accent", "muted-aa"]) {
        const ratio = contrast(color(vars, role), ground);
        assert.ok(ratio >= 4.5, `${theme} ${role} on the tab bar over ${backdrop}: ${ratio.toFixed(2)}`);
      }
      // Sheets and phone panels: every text role (muted reads as muted-aa on glass).
      const sheet = over(color(vars, "glass-overlay"), under);
      for (const role of ["ink", "muted-aa", "accent", "warn", "gain"]) {
        const ratio = contrast(color(vars, role), sheet);
        assert.ok(ratio >= 4.5, `${theme} ${role} on a sheet over ${backdrop}: ${ratio.toFixed(2)}`);
      }
    }
  }
  assert.match(read("components/AppShell.tsx"), /const INACTIVE_TEXT = "text-muted-aa";/);
});

test("loading: skeletons fade in, content arrives in one reveal, and every live screen uses it", () => {
  assert.match(css, /\[data-skeleton\] \{\s*animation: fade-in var\(--motion-quick\) var\(--ease-fade\) backwards;/);
  assert.match(css, /\.reveal \{\s*animation: reveal-in var\(--motion-base\) var\(--ease-fade\) -40ms backwards;/);
  assert.match(css, /\.reveal-soft \{\s*animation: fade-in var\(--motion-base\) var\(--ease-fade\) backwards;/);
  assert.match(css, /@keyframes reveal-in \{\s*from \{\s*opacity: 0;\s*transform: translate3d\(0, var\(--reveal-rise\), 0\);/);
  assert.equal(LIGHT["reveal-rise"], "6px");
  const screens = {
    "app/tasks/page.tsx": /className="reveal mt-4 space-y-4" data-reveal="tasks"/,
    "app/grocery/page.tsx": /className="reveal" data-reveal="grocery"/,
    "components/FinanceOverview.tsx": /className="reveal min-w-0 flex-1 px-5 pb-10 lg:max-w-\[600px\]" data-reveal="overview"/,
    "components/FinanceSpending.tsx": /className="reveal px-5" data-reveal="spending"/,
    "components/FinanceGoals.tsx": /className="reveal px-5" data-reveal="goals"/,
    "components/FinanceAccounts.tsx": /data-reveal="accounts"/,
    "components/FinanceBills.tsx": /className="reveal px-5" data-reveal="bills"/,
  };
  for (const [file, pattern] of Object.entries(screens)) assert.match(read(file), pattern, file);
  assert.equal((read("app/more/settings/page.tsx").match(/className="reveal /g) || []).length, 3);
  // Errors arrive the same way.
  assert.match(read("components/Skeleton.tsx"), /className="reveal px-5 py-16 text-center" data-state="error"/);
  // Spending keeps its skeleton for the gate's minimum even once the data is in.
  assert.match(read("components/FinanceSpending.tsx"), /const bones = skeletonOn && \(hold === "skel" \|\| phase === "skeleton"\);/);
  // Overview waits briefly for the Bills figure on a first load, and fades a late one in place.
  const overview = read("components/FinanceOverview.tsx");
  assert.match(overview, /const BILLS_GRACE_MS = 300;/);
  assert.match(overview, /late=\{billsLate\}/);
});

test("motion animates only transform and opacity, and reduced motion turns it into short fades", () => {
  for (const name of ["reveal-in", "fade-in", "sheet-up", "settle-in", "skeleton-shimmer"]) {
    const start = css.indexOf(`@keyframes ${name} {`);
    assert.ok(start >= 0, name);
    const body = css.slice(start, css.indexOf("\n}\n", start));
    const properties = [...body.matchAll(/([a-z-]+):/g)].map((match) => match[1]);
    assert.ok(properties.length > 0, name);
    for (const property of properties) assert.ok(property === "opacity" || property === "transform", `${name} animates ${property}`);
  }
  const reduced = css.slice(css.indexOf("/* Reduced motion: nothing moves."));
  assert.match(
    reduced,
    /\[data-skeleton\],\s*\.reveal,\s*\.reveal-soft,\s*\.sheet-enter,\s*\.panel-enter,\s*\.dialog-enter,\s*\.scrim-enter \{\s*animation-name: fade-in;\s*animation-duration: var\(--motion-quick\);/,
  );
  assert.match(css, /@keyframes fade-in \{\s*from \{ opacity: 0; \}\s*\}/);
  // The tab pill cross-fades its colors over the quick token.
  assert.match(read("components/AppShell.tsx"), /const TAB_FADE = "transition-colors duration-quick ease-fade";/);
});

test("Overview's headline line takes the change line's color: gain the good way, warn the bad way, ink otherwise (FP)", () => {
  const overview = read("components/FinanceOverview.tsx");
  const headline = read("components/HeadlineCarousel.tsx");
  // One map from the direction rule's tone to a stroke; anything else (neutral, flat, no change) is ink.
  assert.match(headline, /const STROKE: Record<string, string> = \{ good: "var\(--gain\)", bad: "var\(--warn\)" \};/);
  assert.match(headline, /const stroke = \(view\.change && STROKE\[view\.change\.tone\]\) \|\| "var\(--ink\)";/);
  // The chart never reads the sign or the old chart roles: color comes only from the tone.
  const paths = headline.slice(headline.indexOf("function ChartPaths"), headline.indexOf("function ZeroLabel"));
  assert.doesNotMatch(paths, /chart-positive|chart-negative|--gain|--warn|deltaCents/);
  // The change line takes its color from the direction rule (lib/headline.mjs toneClass), never from the sign.
  assert.match(headline, /const changeTone = view\.change \? toneClass\(view\.change\.tone\) : "text-muted";/);
  // Over plan is still the one alarm on the pace bar, which lives in the check-in now (FQ).
  assert.doesNotMatch(overview, /data-month-bar/);
  assert.match(read("components/FinanceCheckin.tsx"), /check\.bar\.over \? "bg-warn" : "bg-brand"/);
});
