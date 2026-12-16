import assert from "node:assert/strict";
import test from "node:test";
import { createSwipe, swipeThreshold } from "../lib/swipe-row.mjs";

function drag(swipe, points, opts = { width: 350 }) {
  swipe.start(points[0][0], points[0][1], opts);
  let last = { swiping: false, offset: 0 };
  for (const [x, y] of points.slice(1)) last = swipe.move(x, y);
  return last;
}

test("the threshold is a third of the row, between 72 and 120px", () => {
  assert.equal(swipeThreshold(100), 72);
  assert.equal(swipeThreshold(300), 99);
  assert.equal(swipeThreshold(350), 116);
  assert.equal(swipeThreshold(1000), 120);
});

test("a left swipe past the threshold deletes, and the row follows the finger", () => {
  const swipe = createSwipe();
  const last = drag(swipe, [[300, 100], [280, 102], [200, 104], [150, 104]]);
  assert.equal(last.swiping, true);
  assert.equal(last.offset, -150);
  assert.deepEqual(swipe.end(), { swiped: true, commit: true });
});

test("a short swipe snaps back and does nothing", () => {
  const swipe = createSwipe();
  const last = drag(swipe, [[300, 100], [270, 101], [250, 101]]);
  assert.equal(last.swiping, true);
  assert.equal(last.offset, -50);
  assert.deepEqual(swipe.end(), { swiped: true, commit: false });
});

test("dragging back under the threshold before letting go does not delete", () => {
  const swipe = createSwipe();
  drag(swipe, [[300, 100], [200, 100], [150, 100], [260, 100]]);
  assert.deepEqual(swipe.end(), { swiped: true, commit: false });
});

test("a vertical start is never a swipe, even if it later goes sideways", () => {
  const swipe = createSwipe();
  const last = drag(swipe, [[300, 100], [298, 120], [150, 125], [20, 126]]);
  assert.equal(last.swiping, false);
  assert.deepEqual(swipe.end(), { swiped: false, commit: false });
});

test("a swipe to the right does nothing", () => {
  const swipe = createSwipe();
  const last = drag(swipe, [[100, 100], [160, 101], [250, 101]]);
  assert.equal(last.swiping, false);
  assert.deepEqual(swipe.end(), { swiped: false, commit: false });
});

test("a tap or a wobble inside the slop is not a swipe", () => {
  const swipe = createSwipe();
  const last = drag(swipe, [[300, 100], [297, 103], [295, 101]]);
  assert.equal(last.swiping, false);
  assert.deepEqual(swipe.end(), { swiped: false, commit: false });
});

test("a diagonal that is more down than across is scrolling", () => {
  const swipe = createSwipe();
  assert.equal(drag(swipe, [[300, 100], [280, 140]]).swiping, false);
});

test("the row never goes past its own width or to the right of rest", () => {
  const swipe = createSwipe();
  assert.equal(drag(swipe, [[300, 100], [100, 100], [-400, 100]], { width: 350 }).offset, -350);
  assert.equal(swipe.move(900, 100).offset, 0);
});

test("a blocked row (offline, loading) ignores the touch", () => {
  const swipe = createSwipe();
  const last = drag(swipe, [[300, 100], [100, 100]], { width: 350, blocked: true });
  assert.equal(last.swiping, false);
  assert.deepEqual(swipe.end(), { swiped: false, commit: false });
});

test("cancel (a second finger, a system gesture) drops the swipe", () => {
  const swipe = createSwipe();
  drag(swipe, [[300, 100], [100, 100]]);
  swipe.cancel();
  assert.deepEqual(swipe.end(), { swiped: false, commit: false });
});

test("each touch starts fresh", () => {
  const swipe = createSwipe();
  drag(swipe, [[300, 100], [298, 140]]);
  swipe.end();
  assert.equal(drag(swipe, [[300, 100], [150, 100]]).swiping, true);
});
