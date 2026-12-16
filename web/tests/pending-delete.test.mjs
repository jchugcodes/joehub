import assert from "node:assert/strict";
import test from "node:test";
import { UNDO_MS, createPendingDelete } from "../lib/pending-delete.mjs";

// A clock we move by hand, so the Undo window needs no real waiting.
function harness({ ok = true } = {}) {
  let now = 0;
  const timers = new Map();
  let next = 1;
  const sent = [];
  const changes = [];
  const settled = [];
  const ctl = createPendingDelete({
    send: async (id) => {
      sent.push(id);
      if (ok === "throw") throw new Error("offline");
      return ok;
    },
    setTimer: (fn, ms) => {
      timers.set(next, { fn, at: now + ms });
      return next++;
    },
    clearTimer: (id) => timers.delete(id),
    onChange: (id) => changes.push(id),
    onSettled: (id, result) => settled.push([id, result]),
  });
  const advance = (ms) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.fn();
      }
    }
  };
  return { ctl, sent, changes, settled, advance, timers };
}

test("nothing is sent while the Undo window is open", () => {
  const { ctl, sent, advance } = harness();
  ctl.start("a");
  advance(UNDO_MS - 1);
  assert.deepEqual(sent, []);
  assert.equal(ctl.pending(), "a");
});

test("the DELETE goes out once when the window closes", async () => {
  const { ctl, sent, settled, advance } = harness();
  ctl.start("a");
  advance(UNDO_MS);
  await ctl.flush();
  advance(UNDO_MS * 3);
  assert.deepEqual(sent, ["a"]);
  assert.deepEqual(settled, [["a", true]]);
  assert.equal(ctl.pending(), null);
});

test("Undo before the window closes sends nothing, ever", () => {
  const { ctl, sent, advance, timers } = harness();
  ctl.start("a");
  assert.equal(ctl.undo(), "a");
  advance(UNDO_MS * 3);
  assert.deepEqual(sent, []);
  assert.equal(timers.size, 0);
  assert.equal(ctl.undo(), null);
  assert.equal(ctl.flush(), null);
});

test("pagehide (flush) sends the waiting delete now, and the timer cannot send it again", async () => {
  const { ctl, sent, advance } = harness();
  ctl.start("a");
  await ctl.flush();
  assert.deepEqual(sent, ["a"]);
  advance(UNDO_MS * 2);
  assert.equal(ctl.flush(), null);
  assert.deepEqual(sent, ["a"]);
});

test("pagehide then visibilitychange (two flushes in a row) is still one request", async () => {
  const { ctl, sent } = harness();
  ctl.start("a");
  void ctl.flush();
  void ctl.flush();
  void ctl.flush();
  assert.deepEqual(sent, ["a"]);
});

test("Undo after the flush has nothing to undo", async () => {
  const { ctl, sent } = harness();
  ctl.start("a");
  await ctl.flush();
  assert.equal(ctl.undo(), null);
  assert.deepEqual(sent, ["a"]);
});

test("starting another delete sends the first one now, and only the second waits", async () => {
  const { ctl, sent, advance } = harness();
  ctl.start("a");
  ctl.start("b");
  assert.deepEqual(sent, ["a"]);
  assert.equal(ctl.pending(), "b");
  advance(UNDO_MS);
  await ctl.flush();
  advance(UNDO_MS);
  assert.deepEqual(sent, ["a", "b"]);
});

test("starting the same id twice does not restart or double it", async () => {
  const { ctl, sent } = harness();
  ctl.start("a");
  ctl.start("a");
  await ctl.flush();
  assert.deepEqual(sent, ["a"]);
});

test("Undo only affects the latest delete; the earlier one was already sent", () => {
  const { ctl, sent } = harness();
  ctl.start("a");
  ctl.start("b");
  assert.equal(ctl.undo(), "b");
  assert.deepEqual(sent, ["a"]);
});

test("a failed send is reported so the row can come back", async () => {
  for (const ok of [false, "throw"]) {
    const { ctl, settled } = harness({ ok });
    ctl.start("a");
    assert.equal(await ctl.flush(), false);
    assert.deepEqual(settled, [["a", false]]);
  }
});

test("onChange follows the pending id", () => {
  const { ctl, changes } = harness();
  ctl.start("a");
  ctl.undo();
  ctl.start("b");
  void ctl.flush();
  assert.deepEqual(changes, ["a", null, "b", null]);
});
