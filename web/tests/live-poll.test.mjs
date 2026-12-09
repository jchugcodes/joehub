import assert from "node:assert/strict";
import test from "node:test";
import { createPoller, LIVE_POLL_MS, pollInterval } from "../lib/live-poll.mjs";
import { changedFields, resolveEdit } from "../lib/live-conflict.mjs";

function clock() {
  const timers = new Map();
  let next = 1;
  return {
    setTimer: (fn, ms) => {
      timers.set(next, { fn, ms });
      return next++;
    },
    clearTimer: (id) => timers.delete(id),
    count: () => timers.size,
    async fire() {
      const [id, timer] = [...timers.entries()][0];
      timers.delete(id);
      await timer.fn();
    },
    delay: () => [...timers.values()][0]?.ms,
  };
}

test("the poll runs on its interval and schedules the next one after each run", async () => {
  const c = clock();
  let runs = 0;
  const poller = createPoller({ run: async () => void runs++, intervalMs: 20000, ...c });
  poller.start();
  assert.equal(c.delay(), 20000);
  assert.equal(runs, 0);
  await c.fire();
  assert.equal(runs, 1);
  assert.equal(c.count(), 1);
  await c.fire();
  assert.equal(runs, 2);
  poller.stop();
  assert.equal(c.count(), 0);
});

test("the poll pauses while the tab is hidden and resumes when it is visible", async () => {
  const c = clock();
  let visible = true;
  let runs = 0;
  const poller = createPoller({ run: async () => void runs++, isVisible: () => visible, ...c });
  poller.start();
  visible = false;
  poller.visibility();
  assert.equal(c.count(), 0);
  visible = true;
  poller.visibility();
  assert.equal(c.count(), 1);
  // A timer that fires just as the tab hides does nothing and does not reschedule.
  visible = false;
  await c.fire();
  assert.equal(runs, 0);
  assert.equal(c.count(), 0);
});

test("a slow request is never overlapped, and a failed one does not stop the poll", async () => {
  const c = clock();
  let release = () => {};
  let runs = 0;
  const poller = createPoller({
    run: () => {
      runs += 1;
      if (runs === 1) return new Promise((resolve) => (release = resolve));
      throw new Error("offline");
    },
    ...c,
  });
  poller.start();
  const first = c.fire();
  assert.equal(poller.state().inflight, true);
  poller.visibility();
  assert.equal(c.count(), 0, "no timer while a request is running");
  release();
  await first;
  assert.equal(c.count(), 1);
  await c.fire();
  assert.equal(runs, 2);
  assert.equal(c.count(), 1, "still polling after a failure");
});

test("the interval defaults to 20 seconds and can be shortened for tests", () => {
  assert.equal(LIVE_POLL_MS, 20000);
  assert.equal(pollInterval(undefined), 20000);
  assert.equal(pollInterval("nope"), 20000);
  assert.equal(pollInterval("100"), 20000);
  assert.equal(pollInterval("1500"), 1500);
});

test("an open edit: quiet when nothing is unsaved, asks when there are unsaved edits", () => {
  const base = { title: "Water the sample plants", notes: "", status: "To do" };
  const edited = { ...base, notes: "Use the blue can." };
  const theirs = { ...base, title: "Water the plants twice" };
  assert.equal(resolveEdit({ base, baseUpdatedAt: 1, draft: base, server: base, serverUpdatedAt: 1 }), "same");
  assert.equal(resolveEdit({ base, baseUpdatedAt: 5, draft: edited, server: theirs, serverUpdatedAt: 3 }), "same", "an older copy never counts");
  assert.equal(resolveEdit({ base, baseUpdatedAt: 1, draft: base, server: theirs, serverUpdatedAt: 2 }), "refresh");
  assert.equal(resolveEdit({ base, baseUpdatedAt: 1, draft: edited, server: base, serverUpdatedAt: 2 }), "rebase", "only a bot's progress changed");
  assert.equal(resolveEdit({ base, baseUpdatedAt: 1, draft: theirs, server: theirs, serverUpdatedAt: 2 }), "rebase");
  assert.equal(resolveEdit({ base, baseUpdatedAt: 1, draft: edited, server: theirs, serverUpdatedAt: 2 }), "conflict");
  assert.equal(resolveEdit({ base, baseUpdatedAt: 1, draft: edited, server: null, serverUpdatedAt: 0 }), "gone");
});

test("Tasks, Grocery and the Jobs inbox poll; the other Jobs screens do not", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  assert.match(await read("../app/tasks/page.tsx"), /useLivePoll\(/);
  assert.match(await read("../app/grocery/page.tsx"), /useLivePoll\(/);
  for (const page of ["../app/tasks/page.tsx", "../app/grocery/page.tsx"]) {
    assert.match(await read(page), /<EditConflictNotice/);
    assert.match(await read(page), /resolveEdit\(/);
  }
  assert.match(await read("../components/JobsInbox.tsx"), /useJobs\(\{ live: true \}\)/);
  assert.match(await read("../components/JobsScreen.tsx"), /useJobs\(\)/);
  assert.match(await read("../components/JobDetail.tsx"), /useJobs\(\)/);
});

test("only the fields the person changed are listed", () => {
  const base = { title: "A", notes: "", status: "To do" };
  assert.deepEqual(changedFields(base, { ...base, notes: "x" }), ["notes"]);
  assert.deepEqual(changedFields(base, base), []);
});
