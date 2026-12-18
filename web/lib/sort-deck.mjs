/**
 * SD2 Sort deck: the pure logic behind the swipe review (components/SortDeck.tsx).
 *
 * - Each card guesses a bucket: the one used last time for that same name (history by name: renames applied,
 *   spaces collapsed, case ignored). Rows Joe settled himself (reviewed, corrected or entered by hand) win over
 *   Ledger's own guesses; among them the newest day wins. With no history it is the row's own bucket, or none.
 *   A row Joe already corrected (or saved through the edit sheet this run) guesses its own bucket: history never
 *   overrides a bucket he chose.
 * - Right keeps: the card is marked reviewed with the bucket on it (a changed bucket is a Ledger correction, so it
 *   survives a Ledger refresh). Keeping a name teaches the rest of the deck: the next card with that name guesses it.
 * - Left is Later: nothing is saved, the card leaves this run and is back in the queue next time.
 * - Undo takes back the last keep or Later, including what was saved.
 * - The finish counts what was sorted and how long it took, from the first card shown to the last action.
 *
 * Money is whole cents and never changes here. Days are America/Detroit calendar days as YYYY-MM-DD strings.
 */

/** The name as history by name matches it: trimmed, spaces collapsed, case ignored. */
export function nameKey(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Only spending rows take a bucket; income and transfers are kept as they are. */
export function takesBucket(row) {
  return Boolean(row) && (row.type === "expense" || row.type === "refund");
}

function newer(a, b) {
  if (a.date !== b.date) return a.date > b.date;
  return (a.createdAt || 0) > (b.createdAt || 0);
}

/**
 * The guessed bucket for each queued row, by id. `history` is every transaction as shown (renames applied):
 * { id, payee, category, type, date, createdAt, settled }. `allowed` (a Set of slugs) leaves out buckets that
 * are hidden or removed; null allows any. `today` (YYYY-MM-DD) leaves out rows dated after it.
 */
export function guessBuckets(history, queue, { allowed = null, today = "" } = {}) {
  const best = new Map(); // name -> { settled, row }
  for (const row of Array.isArray(history) ? history : []) {
    if (!row || !takesBucket(row) || !row.category) continue;
    if (allowed && !allowed.has(row.category)) continue;
    if (today && typeof row.date === "string" && row.date > today) continue;
    const key = nameKey(row.payee);
    if (!key) continue;
    const list = best.get(key) || [];
    list.push(row);
    best.set(key, list);
  }
  const out = {};
  for (const row of Array.isArray(queue) ? queue : []) {
    if (!row) continue;
    if (!takesBucket(row)) {
      out[row.id] = null;
      continue;
    }
    if (row.corrected) {
      out[row.id] = row.category || null;
      continue;
    }
    let pick = null;
    for (const other of best.get(nameKey(row.payee)) || []) {
      if (other.id === row.id) continue;
      const rank = other.settled ? 1 : 0;
      const current = pick ? (pick.settled ? 1 : 0) : -1;
      if (rank > current || (rank === current && newer(other, pick))) pick = other;
    }
    out[row.id] = pick ? pick.category : row.category || null;
  }
  return out;
}

/** A fresh deck over the queue as loaded. `at` is when the first card showed (ms). */
export function createDeck(rows, at = 0) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && row.id);
  /** @type {Record<string, any>} */
  const byId = {};
  for (const row of list) byId[row.id] = row;
  return { order: list.map((row) => row.id), rows: byId, total: list.length, picks: {}, learned: {}, later: [], log: [], startedAt: at };
}

/** The card on top, or null when the deck is done. */
export function topCard(deck) {
  return deck && deck.order.length ? deck.rows[deck.order[0]] || null : null;
}

/**
 * The bucket a card will be kept with: Joe's tap, then a bucket he already chose for this row (a correction, or an
 * edit-sheet save this run), then what this run learned for the name, then the guess.
 */
export function bucketFor(deck, row) {
  if (!row || !takesBucket(row)) return null;
  if (deck && Object.prototype.hasOwnProperty.call(deck.picks, row.id)) return deck.picks[row.id];
  if (row.corrected || row.own) return row.category || null;
  const learned = deck ? deck.learned[nameKey(row.payee)] : undefined;
  if (learned) return learned;
  if (row.guess !== undefined) return row.guess || null;
  return row.category || null;
}

/** Tap a bucket on a card. */
export function pickBucket(deck, id, slug) {
  if (!deck || !deck.rows[id] || !takesBucket(deck.rows[id])) return deck;
  return { ...deck, picks: { ...deck.picks, [id]: slug || null } };
}

function without(deck, id) {
  return deck.order.filter((item) => item !== id);
}

/**
 * Keep a card. `bucket` is what was saved (bucketFor at the time); `edited` says it went through the edit sheet.
 * The entry remembers the row as it was, so Undo can put it back. After an edit-sheet save, pass the saved row as
 * `row`: the edit stays when the keep is undone, so Undo puts back the edited row, guessing its own bucket.
 * @param {any} deck
 * @param {string} id
 * @param {number} [at]
 * @param {{ bucket?: string | null, edited?: boolean, row?: any }} [options]
 */
export function keepCard(deck, id, at = 0, { bucket = undefined, edited = false, row: saved = undefined } = {}) {
  const before = deck && deck.rows[id];
  if (!before || !deck.order.includes(id)) return deck;
  const row = saved && saved.id === id ? { ...saved, guess: saved.category || null, own: true } : before;
  const kept = bucket === undefined ? bucketFor(deck, row) : bucket;
  const key = nameKey(row.payee);
  const learned = { ...deck.learned };
  if (takesBucket(row) && kept && key) learned[key] = kept;
  const entry = { kind: "keep", id, row, bucket: kept, edited, at, learnedBefore: Object.prototype.hasOwnProperty.call(deck.learned, key) ? deck.learned[key] : undefined };
  const picks = { ...deck.picks };
  if (row !== before) delete picks[id];
  return { ...deck, order: without(deck, id), rows: { ...deck.rows, [id]: row }, picks, learned, log: [...deck.log, entry] };
}

/** Later: nothing is saved; the card leaves this run and is back in the queue next time. */
export function laterCard(deck, id, at = 0) {
  const row = deck && deck.rows[id];
  if (!row || !deck.order.includes(id)) return deck;
  return { ...deck, order: without(deck, id), later: [...deck.later, id], log: [...deck.log, { kind: "later", id, row, at }] };
}

/** The last action, or null. */
export function lastEntry(deck) {
  return deck && deck.log.length ? deck.log[deck.log.length - 1] : null;
}

/**
 * Take back one action (the entry Undo sent its requests for): the card goes back on top as it was. An entry no
 * longer in the log changes nothing.
 */
export function undoEntry(deck, entry) {
  const index = deck && entry ? deck.log.indexOf(entry) : -1;
  if (index < 0) return deck;
  const rows = { ...deck.rows, [entry.id]: entry.row };
  const log = [...deck.log.slice(0, index), ...deck.log.slice(index + 1)];
  const base = { ...deck, rows, order: [entry.id, ...without(deck, entry.id)], log };
  if (entry.kind === "later") return { ...base, later: deck.later.filter((id) => id !== entry.id) };
  const key = nameKey(entry.row.payee);
  // A later keep of the same name taught the deck since; leave what it taught.
  if (deck.log.slice(index + 1).some((other) => other.kind === "keep" && nameKey(other.row.payee) === key)) return base;
  const learned = { ...deck.learned };
  if (entry.learnedBefore === undefined) delete learned[key];
  else learned[key] = entry.learnedBefore;
  return { ...base, learned };
}

/** Take back the last action: the card goes back on top as it was. */
export function undoLast(deck) {
  return undoEntry(deck, lastEntry(deck));
}

/** What a keep saves: reviewed, plus the bucket when it changed. Amounts, dates and names are never sent. */
export function keepPatch(row, bucket) {
  const body = { reviewed: true };
  if (takesBucket(row) && bucket && bucket !== (row.category || null)) body.category = bucket;
  return body;
}

/**
 * The requests that take back a saved keep, in order. A Later saved nothing, so it needs none. A changed bucket on
 * a Ledger row that had no correction is reset to Ledger; one that had a correction gets its old bucket back.
 */
export function undoRequests(entry) {
  if (!entry || entry.kind !== "keep") return [];
  const path = `/api/finance/transactions/${encodeURIComponent(entry.id)}`;
  const changed = !entry.edited && Object.prototype.hasOwnProperty.call(keepPatch(entry.row, entry.bucket), "category");
  if (!changed) return [{ method: "PATCH", path, body: { reviewed: false } }];
  if (entry.row.source === "ledger" && !entry.row.corrected) {
    return [
      { method: "PATCH", path, body: { reviewed: false } },
      { method: "POST", path: `${path}/reset-ledger` },
    ];
  }
  return [{ method: "PATCH", path, body: { category: entry.row.category || null, reviewed: false } }];
}

/** Counts for the header and the finish. `ms` runs from the first card shown to the last action. */
export function deckSummary(deck) {
  if (!deck) return { total: 0, sorted: 0, later: 0, left: 0, done: false, ms: 0 };
  const sorted = deck.log.filter((entry) => entry.kind === "keep").length;
  const last = lastEntry(deck);
  return {
    total: deck.total,
    sorted,
    later: deck.later.length,
    left: deck.order.length,
    done: deck.total > 0 && deck.order.length === 0,
    ms: last ? Math.max(0, last.at - (deck.startedAt || 0)) : 0,
  };
}

function unit(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** "9 seconds", "1 minute 5 seconds", "2 hours 3 minutes". Under a second counts as one. */
export function formatDuration(ms) {
  const total = Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 1;
  if (total < 60) return unit(total, "second");
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds ? `${unit(minutes, "minute")} ${unit(seconds, "second")}` : unit(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${unit(hours, "hour")} ${unit(rest, "minute")}` : unit(hours, "hour");
}

/** The finish: a Moment when everything was sorted, a plainer word when some were left for later. */
export function finishLine(summary) {
  const later = summary.later ? `${summary.later} left for later` : "";
  if (!summary.sorted) return { title: "Nothing sorted", body: later };
  return {
    title: summary.later ? "Nice run." : "All sorted.",
    body: `Done in ${formatDuration(summary.ms)}${later ? `, ${later}` : ""}`,
  };
}

/** The card's amount, split so the dollars lead: { sign: "+" for money in, dollars: "1,234", cents: "05" or "" }. */
export function cardAmount(cents) {
  const n = Number.isInteger(cents) ? cents : 0;
  const abs = Math.abs(n);
  const rest = abs % 100;
  return { sign: n > 0 ? "+" : "", dollars: Math.floor(abs / 100).toLocaleString("en-US"), cents: rest ? String(rest).padStart(2, "0") : "" };
}
