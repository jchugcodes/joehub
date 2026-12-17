/**
 * LB: free-form journal entries Joe writes by hand. One small document per entry, the same on every store:
 * { id, text, createdAt, day, author }. day is the America/Detroit calendar date it was written; author is
 * "Joe", or the bot's display name for a check-in a bot saved through the connector (ME). Nothing is invented. The sample nightly check-ins never count toward a streak; Joe's
 * streak (LC, journal-streaks.mjs) is consecutive Detroit days with at least one of these saved entries.
 *
 * The functions take the saved list and return the next one, like jobs.mjs, so memory, Upstash and libSQL
 * share one set of rules. A refused write returns the list unchanged.
 *
 * Edit and delete (Dec 17): Joe can change the text of any entry, his own or a bot's, and delete it. An edit
 * keeps every other field as saved (author, day, and whatever an imported entry carried, such as its source or
 * habit fields) and stamps updatedAt. Deleting removes the entry, so the streak, which is computed from the
 * list, drops it too.
 */

import { detroitCalendarDate } from "./detroit-date.mjs";

export const MAX_ENTRY_CHARS = 5000;
export const MAX_ENTRIES = 5000;

const NO_TEXT = { detail: "Write something first.", field: "text" };
const TOO_LONG = { detail: "That entry is too long.", field: "text" };
const NOT_HERE = { detail: "That entry is not here." };
const MAX_ID_CHARS = 200;

/** Entry ids are whatever the entry was saved with (jn-… here, other shapes from the import). */
export function validEntryId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= MAX_ID_CHARS;
}

function readText(body) {
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (typeof source.text !== "string") return { error: NO_TEXT };
  const text = source.text.trim();
  if (!text) return { error: NO_TEXT };
  if (text.length > MAX_ENTRY_CHARS) return { error: TOO_LONG };
  return { text };
}

/** Newest first, by when it was saved, then by id so equal times keep a stable order. */
export function newestFirst(entries) {
  return entries.slice().sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
}

export function journalSnapshot(entries) {
  return { entries: newestFirst(Array.isArray(entries) ? entries : []) };
}

export function createEntry(entries, body, now = Date.now(), author = "Joe") {
  const list = Array.isArray(entries) ? entries : [];
  const read = readText(body);
  if (read.error) return { status: 400, body: read.error, entries: list };
  const text = read.text;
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

/**
 * Change an entry's text. Only text is read from the body; every other saved field is kept. An unknown id is
 * 404 and refused text is 400, both with the list unchanged.
 */
export function patchEntry(entries, id, body, now = Date.now()) {
  const list = Array.isArray(entries) ? entries : [];
  const index = validEntryId(id) ? list.findIndex((entry) => entry && entry.id === id) : -1;
  if (index < 0) return { status: 404, body: NOT_HERE, entries: list };
  const read = readText(body);
  if (read.error) return { status: 400, body: read.error, entries: list };
  const entry = { ...list[index], text: read.text, updatedAt: now };
  const next = list.slice();
  next[index] = entry;
  return { status: 200, body: entry, entry, entries: next };
}

export function deleteEntry(entries, id) {
  const list = Array.isArray(entries) ? entries : [];
  if (!validEntryId(id) || !list.some((entry) => entry && entry.id === id)) return { status: 404, body: NOT_HERE, entries: list };
  return { status: 200, body: { deleted: true, id }, entries: list.filter((entry) => !entry || entry.id !== id) };
}

/** The memory store used by dev, preview without Upstash, and unit tests. Starts empty. */
export function installMemoryJournal(store, initial = []) {
  let entries = Array.isArray(initial) ? initial.slice() : [];
  store.listJournalEntries = async () => journalSnapshot(entries);
  store.createJournalEntry = async (body, now = Date.now(), author = "Joe") => {
    const result = createEntry(entries, body, now, author);
    entries = result.entries;
    return { status: result.status, body: result.body };
  };
  store.patchJournalEntry = async (id, body, now = Date.now()) => {
    const result = patchEntry(entries, id, body, now);
    entries = result.entries;
    return { status: result.status, body: result.body };
  };
  store.deleteJournalEntry = async (id) => {
    const result = deleteEntry(entries, id);
    entries = result.entries;
    return { status: result.status, body: result.body };
  };
  return store;
}
