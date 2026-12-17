/**
 * XL: a screen's last good data, kept in memory for this page load only, so a tab switch back to Tasks, Grocery,
 * Spending, Bills, or Accounts shows the list at once and refreshes it in the background (stale-while-revalidate).
 * It is plain module memory on purpose: nothing is written to disk, and a reload or sign-in clears it. On the server
 * it holds nothing, so one person's data can never reach another request.
 */
export function createTabMemory({ enabled = () => true } = {}) {
  const store = new Map();
  return {
    recall(key) {
      return enabled() ? store.get(key) : undefined;
    },
    remember(key, value) {
      if (!enabled()) return;
      if (value === undefined) store.delete(key);
      else store.set(key, value);
    },
    // Change a kept entry in place (after a delete that lands once the screen is gone, say). No entry, no change.
    revise(key, change) {
      if (!enabled() || !store.has(key)) return;
      const next = change(store.get(key));
      if (next === undefined) store.delete(key);
      else store.set(key, next);
    },
    clear() {
      store.clear();
    },
  };
}

/**
 * Decides when a screen writes its data to memory. Only a change in the data itself counts: when only the key
 * changes (a new week or account picked, its data not here yet), the data on screen still belongs to the old key,
 * so it is not filed under the new one.
 */
export function createTabMirror(memory, initial) {
  let last = initial;
  return function mirror(key, value, ready) {
    if (!ready || value === last) return false;
    last = value;
    memory.remember(key, value);
    return true;
  };
}

export const tabMemory = createTabMemory({ enabled: () => typeof window !== "undefined" });
