import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTabMemory, createTabMirror, tabMemory } from "../lib/tab-memory.mjs";

// XL: a tab switch back to a list screen shows its last data at once and refreshes behind it.
// Fictional rows only.

test("memory keeps the last value per key, revises it in place, and clears", () => {
  const memory = createTabMemory();
  assert.equal(memory.recall("tasks"), undefined);
  memory.remember("tasks", { tasks: [{ id: "t1" }, { id: "t2" }] });
  memory.remember("grocery", { items: [{ id: "g1" }] });
  assert.deepEqual(memory.recall("tasks"), { tasks: [{ id: "t1" }, { id: "t2" }] });
  // A delete that lands after the screen is gone still reaches the kept copy.
  memory.revise("tasks", (kept) => ({ ...kept, tasks: kept.tasks.filter((task) => task.id !== "t1") }));
  assert.deepEqual(memory.recall("tasks"), { tasks: [{ id: "t2" }] });
  // Revising a key that was never kept does not invent one.
  memory.revise("bills|", () => ({ bills: [] }));
  assert.equal(memory.recall("bills|"), undefined);
  memory.remember("grocery", undefined);
  assert.equal(memory.recall("grocery"), undefined);
  memory.clear();
  assert.equal(memory.recall("tasks"), undefined);
});

test("on the server nothing is kept, so one request never sees another's data", () => {
  assert.equal(typeof window, "undefined");
  tabMemory.remember("tasks", { tasks: [{ id: "t1" }] });
  assert.equal(tabMemory.recall("tasks"), undefined);
  const off = createTabMemory({ enabled: () => false });
  off.remember("bills|", { bills: [] });
  off.revise("bills|", () => ({ bills: [1] }));
  assert.equal(off.recall("bills|"), undefined);
});

test("the mirror writes new data, never old data under a new key, and waits until it is ready", () => {
  const memory = createTabMemory();
  const mirror = createTabMirror(memory, undefined);
  const weekA = { week: "2026-11-02" };
  assert.equal(mirror("spending|week|2026-11-02", weekA, false), false, "not ready: a first load still running");
  assert.equal(memory.recall("spending|week|2026-11-02"), undefined);
  assert.equal(mirror("spending|week|2026-11-02", weekA, true), true);
  assert.equal(memory.recall("spending|week|2026-11-02"), weekA);
  // A step to the next week: the old week stays on screen until the new one lands, and is not filed under it.
  assert.equal(mirror("spending|week|2026-11-09", weekA, true), false);
  assert.equal(memory.recall("spending|week|2026-11-09"), undefined);
  const weekB = { week: "2026-11-09" };
  assert.equal(mirror("spending|week|2026-11-09", weekB, true), true);
  assert.equal(memory.recall("spending|week|2026-11-09"), weekB);
  assert.equal(memory.recall("spending|week|2026-11-02"), weekA);
});

test("a local edit replaces the kept list, so a tab switch never shows the list from before it", () => {
  const memory = createTabMemory();
  const recalled = undefined;
  const mirror = createTabMirror(memory, recalled);
  const loaded = { items: [{ id: "g1", name: "Oat milk" }, { id: "g2", name: "Lemons" }] };
  mirror("grocery", loaded, true);
  const edited = { items: [{ id: "g1", name: "Oat milk", checked: true }, { id: "g2", name: "Lemons" }] };
  mirror("grocery", edited, true);
  assert.equal(memory.recall("grocery"), edited);
  // The screen comes back: it starts from the edited list, and its mirror does not need to write it again.
  const again = createTabMirror(memory, memory.recall("grocery"));
  assert.equal(again("grocery", memory.recall("grocery"), true), false);
  const refreshed = { items: [{ id: "g2", name: "Lemons" }] };
  assert.equal(again("grocery", refreshed, true), true);
  assert.equal(memory.recall("grocery"), refreshed);
});

test("the five list screens seed from memory and write back; nothing goes to disk", () => {
  const screens = {
    "app/tasks/page.tsx": "MEMORY_KEY",
    "app/grocery/page.tsx": "MEMORY_KEY",
    "components/FinanceSpending.tsx": "memoryKey",
    "components/FinanceBills.tsx": "memoryKey",
    "components/FinanceAccounts.tsx": "memoryKey",
  };
  for (const [file, key] of Object.entries(screens)) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(text, new RegExp(`useTabRecall<[^>]+>\\(${key}\\)`), `${file} recalls its last data`);
    assert.match(text, new RegExp(`useTabRemember\\(${key},`), `${file} writes its data back`);
  }
  const lib = readFileSync(new URL("../lib/tab-memory.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(lib, /localStorage|sessionStorage|indexedDB/);
});
