import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { skeletonHoldsEnabled, skeletonsEnabled } from "../lib/skeleton-flag.mjs";
import { createSkeletonGate, readSkeletonHold, SKELETON_DELAY_MS, SKELETON_MIN_MS } from "../lib/skeleton-gate.mjs";

test("skeletons are on in production and the preview hold stays inert there", () => {
  assert.equal(skeletonsEnabled({ VERCEL_ENV: "production" }), true);
  assert.equal(skeletonsEnabled({ NEXT_PUBLIC_VERCEL_ENV: "production" }), true);
  assert.equal(skeletonsEnabled({ VERCEL_ENV: "production", NEXT_PUBLIC_VERCEL_ENV: "preview" }), true);
  assert.equal(skeletonsEnabled({ NODE_ENV: "production" }), true);
  assert.equal(skeletonsEnabled({ VERCEL_ENV: "preview" }), true);
  assert.equal(skeletonsEnabled({}), true);
  const production = { VERCEL_ENV: "production" };
  assert.equal(skeletonHoldsEnabled(production), false);
  assert.equal(skeletonHoldsEnabled({ NEXT_PUBLIC_VERCEL_ENV: "production" }), false);
  assert.equal(skeletonHoldsEnabled({ VERCEL_ENV: "production", NEXT_PUBLIC_VERCEL_ENV: "preview" }), false);
  assert.equal(skeletonHoldsEnabled({ VERCEL_ENV: "preview" }), true);
  assert.equal(skeletonHoldsEnabled({}), true);
  for (const xd of ["skel", "refresh", "section", "error", "empty"]) {
    assert.equal(readSkeletonHold(`?xd=${xd}`, skeletonHoldsEnabled(production)), "");
    assert.equal(readSkeletonHold(`?xd=${xd}`, skeletonsEnabled(production) && skeletonHoldsEnabled(production)), "");
  }
  assert.equal(readSkeletonHold("?xd=skel", skeletonHoldsEnabled({ VERCEL_ENV: "preview" })), "skel");
  assert.equal(readSkeletonHold("?xd=error", false), "");
  assert.equal(readSkeletonHold("?xd=nope", true), "");
});

// A clock that runs each timer at its own time, so the gate reads the moment the skeleton appeared.
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    later(fn, ms) {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clear(id) {
      timers.delete(id);
    },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

test("a fast response never shows a skeleton", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = createSkeletonGate();
  let skeleton = false;
  gate.subscribe((snap) => {
    if (snap.skeleton) skeleton = true;
  });
  gate.start();
  t.mock.timers.tick(50);
  gate.resolve();
  t.mock.timers.tick(500);
  assert.equal(skeleton, false);
  assert.equal(gate.phase(), "ready");
});

test("the skeleton waits 180ms and then holds at least 400ms, so it never flashes", () => {
  assert.equal(SKELETON_DELAY_MS, 180);
  assert.equal(SKELETON_MIN_MS, 400);
});

test("a 181ms response keeps the skeleton until 580ms: 400ms from when it appeared", () => {
  const clock = fakeClock();
  const gate = createSkeletonGate(clock);
  const seen = [];
  gate.subscribe((snap) => seen.push(snap.phase));
  gate.start();
  clock.tick(179);
  assert.equal(gate.phase(), "pending");
  clock.tick(1);
  assert.equal(gate.phase(), "skeleton");
  clock.tick(1);
  gate.resolve();
  assert.equal(gate.phase(), "skeleton");
  clock.tick(398);
  assert.equal(gate.phase(), "skeleton");
  clock.tick(1);
  assert.equal(gate.phase(), "ready");
  assert.deepEqual(seen, ["pending", "skeleton", "ready"], "one skeleton, then one reveal");
});

test("a slow response that already showed the skeleton long enough hands over at once", () => {
  const clock = fakeClock();
  const gate = createSkeletonGate(clock);
  gate.start();
  clock.tick(2000);
  assert.equal(gate.phase(), "skeleton");
  gate.resolve();
  assert.equal(gate.phase(), "ready", "no extra hold after 1.8s of skeleton");
});

test("the hold is counted from when the skeleton appeared, not from the response", () => {
  const clock = fakeClock();
  const gate = createSkeletonGate(clock);
  gate.start();
  clock.tick(450);
  gate.resolve();
  assert.equal(gate.phase(), "skeleton", "up for 270ms so far");
  clock.tick(129);
  assert.equal(gate.phase(), "skeleton");
  clock.tick(1);
  assert.equal(gate.phase(), "ready", "out at 580ms, not 450 + 400");
});

test("a failure keeps the same minimum, so the error never flashes either", () => {
  const clock = fakeClock();
  const gate = createSkeletonGate(clock);
  gate.start();
  clock.tick(300);
  gate.fail();
  assert.equal(gate.phase(), "skeleton");
  clock.tick(279);
  assert.equal(gate.phase(), "skeleton");
  clock.tick(1);
  assert.equal(gate.phase(), "error");
  // A retry starts over: fast this time, so no skeleton at all.
  gate.start();
  clock.tick(100);
  gate.resolve();
  assert.equal(gate.phase(), "ready");
});

test("cached data is ready immediately and never shows a skeleton", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = createSkeletonGate();
  let skeleton = false;
  gate.subscribe((snap) => {
    if (snap.skeleton) skeleton = true;
  });
  gate.start({ cached: true });
  assert.equal(gate.phase(), "ready");
  t.mock.timers.tick(1000);
  assert.equal(skeleton, false);
});

test("new page skeletons stay behind the flag, honor xd holds, and Finance Now's matches its blocks", () => {
  const root = new URL("..", import.meta.url);
  const bones = readFileSync(new URL("components/Skeleton.tsx", root), "utf8");
  const now = bones.slice(bones.indexOf("function NowSkeleton"), bones.indexOf("function BreakdownBone"));
  // FV: the hero, the next move, the calendar strip, then four bucket tiles (2 by 2, a row of four on desktop).
  assert.match(now, /height=\{318\} radius=\{28\}/);
  assert.match(now, /grid grid-cols-2 gap-2 lg:grid-cols-4/);
  for (const name of ["now", "home", "bills", "jobs", "journal", "tasks", "grocery"]) {
    assert.match(bones, new RegExp(`data-skeleton="${name}"`));
  }
  const pages = {
    "app/page.tsx": ["readSkeletonHold", "skeletonHoldsEnabled", "HomeSkeleton"],
    "components/FinanceBills.tsx": ["useSkeletons", "useSkeletonHolds", "BillsSkeleton"],
    "components/FinanceNow.tsx": ["useSkeletons", "useSkeletonHolds", "NowSkeleton"],
    "components/FinanceSpending.tsx": ["useSkeletons", "useSkeletonHolds", "SpendingSkeleton"],
    // Accounts dropped its always-true skeleton flag along with the dead non-skeleton layout.
    "components/FinanceAccounts.tsx": ["useSkeletonPhase\\(true,", "useSkeletonHolds", "AccountsSkeleton"],
    "components/FinanceGoals.tsx": ["useSkeletons", "useSkeletonHolds", "GoalsSkeleton"],
    "components/JobsScreen.tsx": ["useSkeletons", "useSkeletonHolds", "JobsSkeleton"],
    "components/JournalFeed.tsx": ["useSkeletons", "useSkeletonHolds", "JournalSkeleton"],
    "app/tasks/page.tsx": ["useSkeletons", "useSkeletonHolds", "TasksSkeleton"],
    "app/grocery/page.tsx": ["useSkeletons", "useSkeletonHolds", "GrocerySkeleton"],
  };
  for (const [file, needles] of Object.entries(pages)) {
    const text = readFileSync(new URL(file, root), "utf8");
    for (const needle of needles) assert.match(text, new RegExp(needle), `${file} ${needle}`);
    assert.match(text, /readSkeletonHold\([^)]*holdsOn|skeletonHoldsEnabled\(\)/, `${file} hold gate`);
    assert.doesNotMatch(text, /readSkeletonHold\([^)]*skeletonOn/, `${file} must not use the skeleton flag as the hold`);
    assert.doesNotMatch(text, /NEXT_PUBLIC_/);
  }
  assert.equal(readSkeletonHold("?xd=skel", false), "");
  assert.equal(readSkeletonHold("?xd=refresh", true), "refresh");
  assert.equal(readSkeletonHold("?xd=empty", true), "empty");
});

test("every bone shares one shimmer in the theme's skeleton colors, and it rests under reduced motion", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const light = css.slice(0, css.indexOf("html.dark,"));
  const dark = css.slice(css.indexOf("html.dark,"), css.indexOf("}", css.indexOf("html.dark,")));
  assert.match(light, /--skeleton:\s*#dde1dc/);
  assert.match(dark, /--skeleton:\s*#2a332d/);
  assert.match(light, /--skeleton-shine:\s*rgb\(255 255 255 \/ 0\.55\)/);
  assert.match(dark, /--skeleton-shine:\s*rgb\(255 255 255 \/ 0\.05\)/);
  // One shimmer: a single rule and keyframes, the same speed and angle in both themes, moving only by transform.
  const after = css.match(/\.skeleton-bone::after \{([^}]*)\}/g);
  assert.equal(after.length, 2, "the shimmer rule and its reduced-motion rest");
  assert.match(after[0], /linear-gradient\(105deg, transparent 30%, var\(--skeleton-shine\) 50%, transparent 70%\)/);
  assert.match(after[0], /animation: skeleton-shimmer 1\.6s ease-in-out infinite;/);
  assert.equal((css.match(/@keyframes skeleton-shimmer/g) || []).length, 1);
  const frames = css.slice(css.indexOf("@keyframes skeleton-shimmer"), css.indexOf("}\n}", css.indexOf("@keyframes skeleton-shimmer")));
  assert.doesNotMatch(frames, /opacity|background|width|left/, "the shimmer animates transform only");
  assert.doesNotMatch(dark, /skeleton-shimmer|105deg/, "dark changes colors only");
  assert.doesNotMatch(css, /skeleton-pulse/);
  const reduced = css.slice(css.indexOf("/* Reduced motion: nothing moves."));
  assert.match(reduced, /@media \(prefers-reduced-motion: reduce\) \{\s*\.skeleton-bone::after \{\s*display: none;\s*animation: none;/);
  assert.match(css, /refresh-slide 1\.1s ease-in-out infinite/);
  assert.match(reduced, /\.refresh-bar > span \{\s*animation: none;/);
});
