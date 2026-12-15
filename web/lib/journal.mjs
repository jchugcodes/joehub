/**
 * LB: free-form journal entries Joe writes by hand. One small document per entry, the same on every store:
 * { id, text, createdAt, day, author }. day is the America/Detroit calendar date it was written; author is
 * "Joe", or the bot's display name for a check-in a bot saved through the connector (ME). Nothing is invented. The sample nightly check-ins never count toward a streak; Joe's
 * streak (LC, journal-streaks.mjs) is consecutive Detroit days with at least one of these saved entries.
 *
 * The functions take the saved list and return the next one, like jobs.mjs, so memory, Upstash and libSQL
 * share one set of rules. A refused write returns the list unchanged. Editing and deleting are not built.
 */

import { detroitCalendarDate } from "./detroit-date.mjs";

export const MAX_ENTRY_CHARS = 5000;
export const MAX_ENTRIES = 5000;

const NO_TEXT = { detail: "Write something first.", field: "text" };
const TOO_LONG = { detail: "That entry is too long.", field: "text" };

/** Newest first, by when it was saved, then by id so equal times keep a stable order. */
export function newestFirst(entries) {
  return entries.slice().sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
}

export function journalSnapshot(entries) {
  return { entries: newestFirst(Array.isArray(entries) ? entries : []) };
}

export function createEntry(entries, body, now = Date.now(), author = "Joe") {
  const list = Array.isArray(entries) ? entries : [];
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (typeof source.text !== "string") return { status: 400, body: NO_TEXT, entries: list };
  const text = source.text.trim();
  if (!text) return { status: 400, body: NO_TEXT, entries: list };
  if (text.length > MAX_ENTRY_CHARS) return { status: 400, body: TOO_LONG, entries: list };
  if (list.length >= MAX_ENTRIES) return { status: 400, body: { detail: "The journal is full.", field: "text" }, entries: list };
  const entry = {
    id: `jn-${now}-${globalThis.crypto.randomUUID().slice(0, 6)}`,
    text,
    createdAt: now,
    day: detroitCalendarDate(now),
    author: typeof author === "string" && author.trim() ? author.trim().slice(0, 80) : "Joe",
  };
  return { status: 201, body: entry, entry, entries: [...list, entry] };
}

/** The memory store used by dev, preview without Upstash, and unit tests. Starts empty. */
export function installMemoryJournal(store) {
  let entries = [];
  store.listJournalEntries = async () => journalSnapshot(entries);
  store.createJournalEntry = async (body, now = Date.now()) => {
    const result = createEntry(entries, body, now);
    entries = result.entries;
    return { status: result.status, body: result.body };
  };
  return store;
}
