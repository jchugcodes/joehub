import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appearanceIsDark, normalizeAppearance } from "../lib/appearance.mjs";
import { settingsBack } from "../lib/settings-back.mjs";

test("appearance defaults to system and resolves light, dark, and the OS scheme", () => {
  assert.equal(normalizeAppearance(null), "system");
  assert.equal(normalizeAppearance("nope"), "system");
  assert.equal(normalizeAppearance("light"), "light");
  assert.equal(appearanceIsDark("system", false), false);
  assert.equal(appearanceIsDark("system", true), true);
  assert.equal(appearanceIsDark("dark", false), true);
  assert.equal(appearanceIsDark("light", true), false);
});

test("settings back falls back to Today on a direct load", () => {
  const origin = "http://127.0.0.1:3000";
  assert.equal(settingsBack("", 1, origin), "/");
  assert.equal(settingsBack("https://example.com/out", 4, origin), "/");
  assert.equal(settingsBack(`${origin}/tasks`, 2, origin), "back");
  assert.equal(settingsBack("", 2, origin), "back");
});

test("dark tokens keep the v10 roles and checkbox marks on the passing pairs", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const tailwind = readFileSync(new URL("../tailwind.config.cjs", import.meta.url), "utf8");
  const dark = css.slice(css.indexOf("html.dark,"));
  assert.match(dark, /--brand-rgb:\s*255 176 58/);
  assert.match(dark, /--accent-rgb:\s*255 193 74/);
  assert.match(dark, /--warn-rgb:\s*255 77 77/);
  assert.match(dark, /--gain-rgb:\s*94 236 188/);
  assert.match(dark, /--on-brand:\s*#0e1310/);
  assert.match(dark, /--on-warn:\s*#0e1310/);
  assert.match(dark, /--on-gain:\s*#0e1310/);
  // The older names follow the roles instead of carrying their own greens and corals.
  assert.match(css, /--finance-rgb: var\(--accent-rgb\)/);
  assert.match(css, /--chart-positive: var\(--gain\)/);
  assert.match(css, /--chart-negative: var\(--warn\)/);
  assert.doesNotMatch(dark, /--finance-rgb|--chart-positive|--chart-negative/);
  assert.match(dark, /--ink:\s*#ecf1ee/);
  assert.match(dark, /--page:\s*#0e1310/);
  assert.match(dark, /--line:\s*#616b63/);
  assert.match(dark, /--spend-dot:\s*#d5ddd7/);
  assert.equal(dark.includes("#2e8b6a"), false);
  assert.match(tailwind, /darkMode:\s*"class"/);
  // A checked item is an ink mark on the page color in both themes; green is only for gains.
  // TG2: both lists use the design system's check (.ds-check): ink with the mark in on-ink when on.
  assert.match(readFileSync(new URL("../app/grocery/page.tsx", import.meta.url), "utf8"), /className="ds-check" data-on=\{item\.checked \? "true" : "false"\}/);
  assert.match(readFileSync(new URL("../app/tasks/page.tsx", import.meta.url), "utf8"), /className="ds-check" data-on=\{done \? "true" : "false"\}/);
  assert.match(css, /\.ds-check\[data-on="true"\] \{\s*background: var\(--ink\);\s*border-color: var\(--ink\);\s*color: var\(--on-ink\);/);
});
