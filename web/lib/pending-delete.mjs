/**
 * TJ + GH: delete with Undo, without a second API. The row hides at once and the real DELETE waits for the Undo window.
 * It is sent when the window closes, when another delete starts, or when the page is leaving. One delete is one request:
 * the pending id is cleared before anything is sent, so a flush, a timer and a second start can never send it twice.
 */

export const UNDO_MS = 5000;

/**
 * @param {{ send: (id: string) => any, windowMs?: number, setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (timer: any) => void, onChange?: (id: string | null) => void, onSettled?: (id: string, ok: boolean) => void }} options
 */
export function createPendingDelete({ send, windowMs = UNDO_MS, setTimer = setTimeout, clearTimer = clearTimeout, onChange = () => {}, onSettled = () => {} }) {
  let current = null; // { id, timer }

  async function ship(id) {
    let ok = false;
    try {
      ok = (await send(id)) !== false;
    } catch {
      ok = false;
    }
    onSettled(id, ok);
    return ok;
  }

  function flush() {
    if (!current) return null;
    const { id, timer } = current;
    clearTimer(timer);
    current = null;
    onChange(null);
    return ship(id);
  }

  return {
    /** Hide-and-wait for this id. A delete already waiting is sent first. */
    start(id) {
      if (current && current.id === id) return;
      void flush();
      current = { id, timer: setTimer(() => void flush(), windowMs) };
      onChange(id);
    },
    /** Undo: the waiting delete is dropped and never sent. Returns its id, or null when there was none. */
    undo() {
      if (!current) return null;
      const { id, timer } = current;
      clearTimer(timer);
      current = null;
      onChange(null);
      return id;
    },
    /** Send the waiting delete now (page leaving, another delete, a bulk action). Resolves with whether it was deleted, or null when nothing waited. */
    flush,
    pending: () => (current ? current.id : null),
  };
}
