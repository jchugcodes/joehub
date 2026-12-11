import test from "node:test";
import assert from "node:assert/strict";
import { BLOCKING_SELECTOR, PULL_THRESHOLD, createPull } from "../lib/pull-refresh.mjs";

function make(overrides = {}) {
  const state = { top: true, busy: false, refreshes: 0 };
  const pull = createPull({ onRefresh: () => { state.refreshes += 1; }, isBusy: () => state.busy, atTop: () => state.top, ...overrides });
  return { pull, state };
}

// A finger drags down by `dy` screen pixels (the pull travels half as far).
function drag(pull, dy, dx = 0) {
  pull.start(100, 200);
  let last = { pulling: false, distance: 0 };
  for (let step = 1; step <= 10; step += 1) last = pull.move(100 + (dx * step) / 10, 200 + (dy * step) / 10);
  return last;
}

test("a pull past the threshold refreshes once when let go", () => {
  const { pull, state } = make();
  const last = drag(pull, PULL_THRESHOLD * 2 + 10);
  assert.equal(last.pulling, true);
  assert.equal(state.refreshes, 0, "nothing happens until the finger lifts");
  assert.equal(pull.end(), true);
  assert.equal(state.refreshes, 1);
  assert.equal(pull.end(), false, "one pull is one refresh");
  assert.equal(state.refreshes, 1);
});

test("a short pull does nothing", () => {
  const { pull, state } = make();
  drag(pull, PULL_THRESHOLD * 2 - 20);
  assert.equal(pull.end(), false);
  assert.equal(state.refreshes, 0);
});

test("only a touch that starts at the top counts, and scrolling away cancels it", () => {
  const { pull, state } = make();
  state.top = false;
  drag(pull, 300);
  assert.equal(pull.end(), false);
  state.top = true;
  pull.start(100, 200);
  pull.move(100, 260);
  state.top = false;
  assert.deepEqual(pull.move(100, 400), { pulling: false, distance: 0 });
  assert.equal(pull.end(), false);
  assert.equal(state.refreshes, 0);
});

test("no refresh while a load is already running", () => {
  const { pull, state } = make();
  state.busy = true;
  drag(pull, 300);
  assert.equal(pull.end(), false);
  assert.equal(state.refreshes, 0);
});

test("sideways swipes, upward drags and blocked touches are left alone", () => {
  const { pull, state } = make();
  assert.equal(drag(pull, 40, 120).pulling, false, "a carousel swipe is not a pull");
  assert.equal(pull.end(), false);
  assert.equal(drag(pull, -200).pulling, false, "scrolling down the page is not a pull");
  assert.equal(pull.end(), false);
  pull.start(100, 200, { blocked: true });
  assert.equal(pull.move(100, 500).pulling, false, "an open sheet keeps its touch");
  assert.equal(pull.end(), false);
  assert.equal(state.refreshes, 0);
});

test("a pull that is dragged back above the threshold before lifting does not refresh", () => {
  const { pull, state } = make();
  drag(pull, 300);
  pull.move(100, 210);
  assert.equal(pull.end(), false);
  assert.equal(state.refreshes, 0);
});

test("the pull distance is capped so the spinner stays small", () => {
  const { pull } = make();
  assert.ok(drag(pull, 2000).distance <= 96);
});

test("the blocking selector covers sheets and confirms, and a blocked touch never pulls", () => {
  assert.match(BLOCKING_SELECTOR, /role="dialog"/);
  assert.match(BLOCKING_SELECTOR, /role="alertdialog"/);
  const { pull, state } = make();
  pull.start(100, 200, { blocked: true });
  assert.equal(pull.move(100, 600).pulling, false);
  assert.equal(pull.end(), false);
  assert.equal(state.refreshes, 0);
});

test("the threshold is about 96px of finger travel", () => {
  assert.equal(PULL_THRESHOLD * 2, 96);
  const { pull, state } = make();
  drag(pull, 100);
  assert.equal(pull.end(), true);
  assert.equal(state.refreshes, 1);
});
