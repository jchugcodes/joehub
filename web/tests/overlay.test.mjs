import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { overlayHoldsEnabled, overlaysEnabled } from "../lib/overlay-flag.mjs";
import { focusReturnSelector, overlayDurations, overlayEscape, readOverlayHold, shouldCloseOutside, shouldDismissSwipe } from "../lib/overlay-motion.mjs";

test("overlays are on in production and the preview hold stays inert there", () => {
  const production = { VERCEL_ENV: "production" };
  assert.equal(overlaysEnabled(production), true);
  assert.equal(overlaysEnabled({ NEXT_PUBLIC_VERCEL_ENV: "production" }), true);
  assert.equal(overlaysEnabled({ VERCEL_ENV: "production", NEXT_PUBLIC_VERCEL_ENV: "preview" }), true);
  assert.equal(overlaysEnabled({ VERCEL_ENV: "preview" }), true);
  assert.equal(overlaysEnabled({}), true);
  assert.equal(overlaysEnabled({ NODE_ENV: "production" }), true);
  assert.equal(overlayHoldsEnabled(production), false);
  assert.equal(overlayHoldsEnabled({ NEXT_PUBLIC_VERCEL_ENV: "production" }), false);
  assert.equal(overlayHoldsEnabled({ VERCEL_ENV: "preview" }), true);
  assert.equal(overlayHoldsEnabled({}), true);
  for (const xe of ["skel", "empty", "error", "offline"]) {
    assert.equal(readOverlayHold(`?xe=${xe}`, overlayHoldsEnabled(production)), "");
    assert.equal(readOverlayHold(`?xe=${xe}`, overlaysEnabled(production) && overlayHoldsEnabled(production)), "");
  }
  assert.equal(readOverlayHold("?xe=skel", overlayHoldsEnabled({ VERCEL_ENV: "preview" })), "skel");
  assert.equal(readOverlayHold("?xe=error", false), "");
  assert.equal(readOverlayHold("?xe=nope", true), "");
});

test("a swipe dismisses at 40 percent of the width or 800px/s", () => {
  assert.equal(shouldDismissSwipe(137, 342, 0), true);
  assert.equal(shouldDismissSwipe(136, 342, 0), false);
  assert.equal(shouldDismissSwipe(10, 342, 800), true);
  assert.equal(shouldDismissSwipe(10, 342, 799), false);
  assert.equal(shouldDismissSwipe(0, 342, 2000), false);
  assert.equal(shouldDismissSwipe(-40, 342, 900), false);
  assert.equal(shouldDismissSwipe(200, 0, 900), false);
});

test("an outside click closes and a drag or control press does not", () => {
  assert.equal(shouldCloseOutside({ moved: 0, interactive: false }), true);
  assert.equal(shouldCloseOutside({ moved: 7, interactive: false }), true);
  assert.equal(shouldCloseOutside({ moved: 8, interactive: false }), false);
  assert.equal(shouldCloseOutside({ moved: 0, interactive: true }), false);
});

test("escape pops one level and focus returns to the account link", () => {
  assert.equal(overlayEscape({ confirming: true, form: true, nested: true }), "confirm");
  assert.equal(overlayEscape({ confirming: false, form: true, nested: false }), "form");
  assert.equal(overlayEscape({ confirming: false, form: false, nested: true }), "pop");
  assert.equal(overlayEscape({ confirming: false, form: false, nested: false }), "close");
  assert.equal(focusReturnSelector("acct-checking"), 'a[href*="acct-checking"]');
  assert.equal(focusReturnSelector(""), "");
  assert.equal(focusReturnSelector('acct"x'), "");
});

test("reduced motion is a 120ms fade and the slide timings stay put", () => {
  const reduced = overlayDurations(true);
  for (const key of ["phoneOpen", "phoneClose", "desktopOpen", "desktopClose", "push", "snap"]) {
    assert.equal(reduced[key], 120);
  }
  const full = overlayDurations(false);
  assert.deepEqual(full, { phoneOpen: 320, phoneClose: 280, desktopOpen: 240, desktopClose: 200, push: 280, snap: 200 });
});

test("accounts read the overlay flag from context and never the public env name", () => {
  const root = new URL("..", import.meta.url);
  const accounts = readFileSync(new URL("components/FinanceAccounts.tsx", root), "utf8");
  const bills = readFileSync(new URL("components/FinanceBills.tsx", root), "utf8");
  const tasks = readFileSync(new URL("app/tasks/page.tsx", root), "utf8");
  const grocery = readFileSync(new URL("app/grocery/page.tsx", root), "utf8");
  const categories = readFileSync(new URL("components/FinanceCategory.tsx", root), "utf8");
  const css = readFileSync(new URL("app/globals.css", root), "utf8");
  const layout = readFileSync(new URL("app/layout.tsx", root), "utf8");
  // The overlay flag is always on, so Accounts has only the overlay layout: no flag branch, no old Sheet or
  // docked aside, and its panels and confirm are the shared ones.
  assert.doesNotMatch(accounts, /overlayOn|useOverlays\(\)|<Sheet\b|<aside className="sticky top-2 w-\[420px\]/);
  assert.match(accounts, /<OverlayPanel/);
  assert.match(accounts, /<ConfirmDialog/);
  assert.match(accounts, /readOverlayHold\(search, useOverlayHolds\(\)\)/);
  assert.match(accounts, /text-left text-body text-ink/);
  assert.doesNotMatch(accounts, /overlay-flag/);
  assert.doesNotMatch(accounts, /NEXT_PUBLIC_/);
  // Bills went the same way as Accounts (FO): only the overlay layout and the shared confirm.
  assert.doesNotMatch(bills, /overlayOn|useOverlays\(\)|<Sheet\b|<aside className="sticky top-2/);
  assert.match(bills, /<OverlayPanel/);
  assert.match(bills, /readOverlayHold\(search, useOverlayHolds\(\)\)/);
  assert.match(bills, /<ConfirmDialog title="Delete this bill\?"/);
  assert.match(bills, /text-left text-body text-ink/);
  assert.doesNotMatch(bills, /overlay-flag/);
  assert.doesNotMatch(bills, /NEXT_PUBLIC_/);
  assert.match(tasks, /useOverlays\(\)/);
  assert.match(tasks, /readOverlayHold\(search, useOverlayHolds\(\)\)/);
  assert.match(tasks, /ConfirmDialog/);
  assert.match(tasks, /Mark done/);
  assert.match(tasks, /text-left text-body text-ink/);
  assert.doesNotMatch(tasks, /overlay-flag/);
  assert.doesNotMatch(tasks, /NEXT_PUBLIC_/);
  assert.match(tasks, /var\(--selected-row\)/);
  assert.match(accounts, /row-selected/);
  assert.match(bills, /row-selected/);
  assert.match(grocery, /useOverlays\(\)/);
  assert.match(grocery, /readOverlayHold\(search, useOverlayHolds\(\)\)/);
  assert.match(grocery, /ConfirmDialog/);
  assert.match(grocery, /Delete this item\?/);
  assert.match(grocery, /text-left text-body text-ink/);
  // TG2: the selected row takes the same wash as Tasks.
  assert.match(grocery, /var\(--selected-row\)/);
  assert.match(grocery, /Check off/);
  assert.doesNotMatch(grocery, /overlay-flag/);
  assert.doesNotMatch(grocery, /NEXT_PUBLIC_/);
  assert.match(categories, /useOverlays\(\)/);
  assert.match(categories, /readOverlayHold\(search, useOverlayHolds\(\)\)/);
  assert.match(categories, /row-selected/);
  assert.match(categories, /data-item-meta/);
  assert.match(categories, /Monthly budgets/);
  assert.match(categories, /text-left text-body text-ink/);
  assert.doesNotMatch(categories, /Delete this category/);
  assert.doesNotMatch(categories, /overlay-flag/);
  assert.doesNotMatch(categories, /NEXT_PUBLIC_/);
  assert.doesNotMatch(categories, /4,204/);
  assert.match(categories, /focus:border-2 focus:border-ink/);
  const listsUi = readFileSync(new URL("components/TaskLists.tsx", root), "utf8");
  assert.match(listsUi, /OverlayPanel/);
  assert.match(listsUi, /ConfirmDialog/);
  assert.match(listsUi, /Delete this list\?/);
  assert.match(listsUi, /px-5 py-4/);
  assert.doesNotMatch(listsUi, /confirmClassName/);
  assert.match(listsUi, /row-selected/);
  assert.match(listsUi, /text-left text-body text-ink/);
  assert.match(listsUi, /inset 0 0 0 1.5px var\(--subtle-border\)/);
  assert.doesNotMatch(listsUi, /1\.5px var\(--inactive\)/);
  assert.doesNotMatch(listsUi, /overlay-flag/);
  assert.doesNotMatch(listsUi, /NEXT_PUBLIC_/);
  const goalsUi = readFileSync(new URL("components/FinanceGoals.tsx", root), "utf8");
  // Goals (FO, Dec 6) follows Bills: panels are always on, Delete is a row that asks in the shared confirm dialog.
  assert.match(goalsUi, /readOverlayHold\(search, useOverlayHolds\(\)\)/);
  assert.match(goalsUi, /OverlayPanel/);
  assert.match(goalsUi, /px-5 py-4/);
  assert.match(goalsUi, /row-selected/);
  assert.match(goalsUi, /hover:text-ink focus:text-ink/);
  assert.match(goalsUi, /text-left text-body text-ink/);
  assert.match(goalsUi, /You are offline\./);
  assert.match(goalsUi, /Add a goal/);
  assert.match(goalsUi, /draft\.name\.trim\(\)/);
  assert.match(goalsUi, /h-8 items-center justify-center rounded-xl bg-brand px-3\.5 text-body font-medium text-on-brand/);
  assert.match(goalsUi, /disabled:opacity-50/);
  assert.match(goalsUi, /DeleteRow/);
  assert.match(goalsUi, /ConfirmDialog title="Delete this goal\?"/);
  assert.doesNotMatch(goalsUi, /overlay-flag/);
  assert.doesNotMatch(goalsUi, /NEXT_PUBLIC_/);
  assert.doesNotMatch(goalsUi, /4,204/);
  const jobsUi = readFileSync(new URL("components/JobsScreen.tsx", root), "utf8");
  assert.match(jobsUi, /useOverlays\(\)/);
  assert.match(jobsUi, /readOverlayHold\(search, useOverlayHolds\(\)\)/);
  assert.match(jobsUi, /You are offline\./);
  assert.doesNotMatch(jobsUi, /ConfirmDialog/);
  assert.doesNotMatch(jobsUi, /Mark offer/);
  assert.doesNotMatch(jobsUi, /Open posting/);
  assert.doesNotMatch(jobsUi, /overlay-flag/);
  assert.doesNotMatch(jobsUi, /NEXT_PUBLIC_/);
  assert.doesNotMatch(jobsUi, /4,204/);
  assert.doesNotMatch(jobsUi, /design-fixtures|jobDetail/);
  // JE: the detail page is real data, opens the listing in a new tab safely, and has no fixture or demo copy.
  const jobDetail = readFileSync(new URL("components/JobDetail.tsx", root), "utf8");
  assert.match(jobDetail, /target="_blank" rel="noopener noreferrer"/);
  assert.match(jobDetail, /JobEditor/);
  assert.doesNotMatch(jobDetail, /design-fixtures|jobDetail|Demo only|SYNTHETIC/);
  assert.doesNotMatch(jobDetail, /overlay-flag|NEXT_PUBLIC_/);
  assert.doesNotMatch(jobsUi, /Save to pipeline/);
  assert.doesNotMatch(jobsUi, /Dismiss /);
  assert.doesNotMatch(jobsUi, /Demo only/);
  const jobsViews = readFileSync(new URL("components/JobsViews.tsx", root), "utf8");
  assert.match(jobsViews, /lg:hidden">swipe →/);
  // JJ: the Jobs section tabs are gone; the Scout card opens the inbox and Board/List is a switch.
  assert.match(jobsViews, /href="\/jobs\/inbox"/);
  assert.match(jobsViews, /role="radiogroup" aria-label="View"/);
  assert.match(jobsViews, /bg-well p-2\.5 dark:bg-surface/);
  assert.doesNotMatch(jobsUi, /drag cards/);
  assert.doesNotMatch(jobsUi, /name="grip"/);
  assert.doesNotMatch(jobsUi, /See all 24/);
  const journalUi = readFileSync(new URL("components/JournalFeed.tsx", root), "utf8");
  assert.match(journalUi, /useOverlays\(\)/);
  assert.match(journalUi, /readOverlayHold\(params, useOverlayHolds\(\)\)/);
  assert.match(journalUi, /OverlayPanel/);
  assert.match(journalUi, /px-5 py-4/);
  assert.match(journalUi, /row-selected/);
  assert.match(journalUi, /hover:text-ink focus:text-ink/);
  assert.match(journalUi, /text-left text-body text-ink/);
  assert.match(journalUi, /You are offline\./);
  // Dec 17: edit and delete, with delete asking first in the shared confirm dialog.
  assert.match(journalUi, /ConfirmDialog/);
  assert.match(journalUi, /Delete this entry\?/);
  assert.match(journalUi, /DeleteRow/);
  assert.doesNotMatch(journalUi, /design-fixtures/);
  assert.doesNotMatch(journalUi, /overlay-flag/);
  assert.doesNotMatch(journalUi, /NEXT_PUBLIC_/);
  assert.doesNotMatch(journalUi, /4,204/);
  assert.doesNotMatch(journalUi, /\/journal\/compose/);
  assert.doesNotMatch(journalUi, /New entry/);
  assert.doesNotMatch(journalUi, /Demo only/);
  assert.match(css, /\.row-selected \{[^}]*color: var\(--ink\)/);
  assert.match(tasks, /group === "project" && listColor/);
  assert.match(css, /--selected-row: rgb\(var\(--brand-rgb\) \/ 0\.1\)/);
  assert.match(css, /--selected-row: rgb\(var\(--brand-rgb\) \/ 0\.16\)/);
  assert.match(css, /--selected-row-line: transparent/);
  assert.match(css, /--selected-row-line: rgb\(var\(--brand-rgb\) \/ 0\.7\)/);
  assert.match(layout, /overlays=\{overlaysEnabled\(\)\}/);
  assert.match(layout, /overlayHolds=\{overlayHoldsEnabled\(\)\}/);
  const motion = readFileSync(new URL("lib/overlay-motion.mjs", root), "utf8");
  const panel = readFileSync(new URL("components/OverlayPanel.tsx", root), "utf8");
  assert.doesNotMatch(motion, /NEXT_PUBLIC_/);
  assert.doesNotMatch(panel, /NEXT_PUBLIC_/);
  assert.match(panel, /translateX\(100%\)/);
  assert.match(panel, /data-state=\{phase\}/);
  assert.match(panel, /requestAnimationFrame/);
  assert.match(panel, /focusVisible: false/);
  assert.match(panel, /focus-visible:outline-offset-\[-2px\]/);
  assert.match(panel, /text-left text-section font-medium text-ink/);
  assert.match(panel, /data-overlay="desktop"/);
  assert.match(panel, /position:\s*"fixed"|className="fixed z-40"/);
  assert.doesNotMatch(panel, /pointer-events-none/);
  assert.doesNotMatch(panel, /transitionend/);
});
