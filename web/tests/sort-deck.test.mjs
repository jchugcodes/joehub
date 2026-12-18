import assert from "node:assert/strict";
import test from "node:test";
import { patchTransaction, resetLedger, reviewQueue, SEED_TRANSACTIONS, simulateLedgerRefresh, transactionsByName } from "../lib/finance.mjs";
import {
  bucketFor,
  cardAmount,
  createDeck,
  deckSummary,
  finishLine,
  formatDuration,
  guessBuckets,
  keepCard,
  keepPatch,
  lastEntry,
  laterCard,
  nameKey,
  pickBucket,
  takesBucket,
  topCard,
  undoEntry,
  undoLast,
  undoRequests,
} from "../lib/sort-deck.mjs";

// Every name and amount here is fictional. Friday Nov 20, 2026, midday Detroit.
const NOW = Date.parse("2026-11-20T17:00:00.000Z");

const h = (id, payee, category, date, extra = {}) => ({ id, payee, category, type: "expense", date, createdAt: 0, settled: true, ...extra });
const q = (id, payee, category, extra = {}) => ({ id, payee, category, type: "expense", amountCents: -1250, date: "2026-11-18", corrected: false, source: "ledger", original: null, ...extra });

test("nameKey ignores case and extra spaces, like history by name", () => {
  assert.equal(nameKey("  Corner   CAFE "), "corner cafe");
  assert.equal(nameKey(null), "");
});

test("the guess is the bucket used last time for that name", () => {
  const history = [
    h("a", "Corner Cafe", "dining-out", "2026-11-01"),
    h("b", " corner  CAFE", "groceries", "2026-11-10"),
    h("c", "Corner Cafe", "shopping", "2026-11-05"),
    h("me", "Corner Cafe", "fun", "2026-11-18", { settled: false }),
  ];
  const guesses = guessBuckets(history, [q("me", "CORNER cafe", "fun")]);
  assert.equal(guesses.me, "groceries", "newest settled row for the same name, case and spaces ignored");
});

test("Joe's own choices beat Ledger's guesses; same day falls back to the newer row", () => {
  const history = [
    h("settled", "Fuel Stop", "transport", "2026-11-01"),
    h("ledger", "Fuel Stop", "shopping", "2026-11-15", { settled: false }),
    h("twin-old", "Book Nook", "school", "2026-11-12", { createdAt: 1 }),
    h("twin-new", "Book Nook", "fun", "2026-11-12", { createdAt: 2 }),
  ];
  const guesses = guessBuckets(history, [q("x", "Fuel Stop", null), q("y", "Book Nook", null)]);
  assert.equal(guesses.x, "transport");
  assert.equal(guesses.y, "fun");
  // With only Ledger's guesses, the newest of those.
  assert.equal(guessBuckets([h("l1", "Fuel Stop", "shopping", "2026-11-15", { settled: false }), h("l2", "Fuel Stop", "gas", "2026-11-02", { settled: false })], [q("x", "Fuel Stop", null)]).x, "shopping");
});

test("no history: the row's own bucket, or none; hidden buckets, future days and income are left out", () => {
  const allowed = new Set(["dining-out", "groceries"]);
  const history = [h("hidden", "Snack Bar", "fun", "2026-11-10"), h("later", "Snack Bar", "groceries", "2026-12-01"), { ...h("pay", "Snack Bar", "dining-out", "2026-11-11"), type: "income" }];
  const guesses = guessBuckets(history, [q("a", "Snack Bar", "dining-out"), q("b", "New Place", null), q("c", "Payroll (example)", null, { type: "income" })], { allowed, today: "2026-11-20" });
  assert.equal(guesses.a, "dining-out");
  assert.equal(guesses.b, null);
  assert.equal(guesses.c, null);
  assert.equal(takesBucket({ type: "refund" }), true);
  assert.equal(takesBucket({ type: "transfer" }), false);
});

test("a row Joe already corrected guesses its own bucket, not history's", () => {
  const history = [h("old", "Fuel Stop", "transport", "2026-11-15")];
  const guesses = guessBuckets(history, [q("fixed", "Fuel Stop", "fun", { corrected: true }), q("fresh", "Fuel Stop", "shopping")]);
  assert.equal(guesses.fixed, "fun", "Joe's correction stands");
  assert.equal(guesses.fresh, "transport", "an uncorrected row still guesses from history");
  // What this run learned for the name does not override it either; a tap still does.
  let deck = createDeck([q("a", "Fuel Stop", "shopping", { guess: "transport" }), q("fixed", "Fuel Stop", "fun", { corrected: true, guess: "fun" })]);
  deck = keepCard(deck, "a", 1, { bucket: "groceries" });
  assert.equal(bucketFor(deck, deck.rows.fixed), "fun");
  deck = pickBucket(deck, "fixed", "school");
  assert.equal(bucketFor(deck, deck.rows.fixed), "school");
});

test("an edit-sheet keep stores the saved row; Undo puts back the edited row with its own bucket", () => {
  const before = q("e", "Fuel Stop", "shopping", { guess: "transport" });
  let deck = createDeck([before, q("n", "Next Place", null, { guess: null })], 0);
  deck = pickBucket(deck, "e", "fun");
  const saved = { ...before, payee: "Fuel Stop", category: "groceries", amountCents: -999, corrected: true, guess: undefined };
  deck = keepCard(deck, "e", 5, { bucket: "groceries", edited: true, row: saved });
  assert.equal(deck.rows.e.category, "groceries");
  assert.equal(lastEntry(deck).row.amountCents, -999, "the log entry holds the saved row");
  assert.deepEqual(undoRequests(lastEntry(deck)), [{ method: "PATCH", path: "/api/finance/transactions/e", body: { reviewed: false } }]);
  deck = undoLast(deck);
  assert.equal(topCard(deck).id, "e");
  assert.equal(topCard(deck).amountCents, -999, "the edit stays on the card");
  assert.equal(bucketFor(deck, topCard(deck)), "groceries", "the old tap and the stale guess are gone");
  assert.deepEqual(keepPatch(topCard(deck), bucketFor(deck, topCard(deck))), { reviewed: true }, "keeping again sends no stale bucket");
  // Even a plain edit (no correction) guesses its own bucket after Undo.
  let plain = createDeck([q("p", "Fuel Stop", "shopping", { guess: "transport" })], 0);
  plain = keepCard(plain, "p", 1, { bucket: "shopping", edited: true, row: { ...q("p", "Fuel Stop", "shopping"), note: "x" } });
  plain = undoLast(plain);
  assert.equal(bucketFor(plain, topCard(plain)), "shopping");
});

test("undoEntry takes back the entry it was given, not whatever is last", () => {
  let deck = createDeck([q("1", "Alpha", "fun", { guess: "fun" }), q("2", "Beta", "fun", { guess: "fun" })], 0);
  deck = keepCard(deck, "1", 1);
  const first = lastEntry(deck);
  deck = laterCard(deck, "2", 2);
  deck = undoEntry(deck, first);
  assert.deepEqual(deck.log.map((entry) => entry.id), ["2"], "the Later stays in the log");
  assert.deepEqual(deck.later, ["2"]);
  assert.equal(topCard(deck).id, "1");
  assert.equal(undoEntry(deck, first), deck, "an entry already taken back changes nothing");
});

test("the review queue carries the guess from history by name", () => {
  // A fictional Ledger row for a name Joe has bucketed before (Sweetgreen is dining-out in the seed).
  const extra = { id: "fin-test-ledger", payee: "  sweetgreen ", amountCents: -1999, date: "2026-11-19", category: "shopping", type: "expense", source: "ledger", createdAt: 1 };
  const queue = reviewQueue([...SEED_TRANSACTIONS, extra], NOW);
  const row = queue.body.rows.find((item) => item.id === "fin-test-ledger");
  assert.equal(row.guess, "dining-out");
  assert.equal(row.category, "shopping", "the row itself is unchanged until it is kept");
  assert.equal(queue.body.rows.find((item) => item.id === "fin-payroll").guess, null);
  assert.equal(queue.body.rows.find((item) => item.id === "fin-shell").guess, "transport");
});

test("keep, Later, pick and undo move through the deck", () => {
  const rows = [q("1", "Fuel Stop", "shopping", { guess: "transport" }), q("2", "fuel stop", null, { guess: null }), q("3", "Payroll (example)", null, { type: "income", amountCents: 150000, guess: null })];
  let deck = createDeck(rows, 1000);
  assert.equal(topCard(deck).id, "1");
  assert.equal(bucketFor(deck, rows[0]), "transport");
  assert.equal(bucketFor(deck, rows[2]), null, "income takes no bucket");

  deck = pickBucket(deck, "1", "groceries");
  assert.equal(bucketFor(deck, rows[0]), "groceries");
  deck = keepCard(deck, "1", 4000);
  assert.equal(topCard(deck).id, "2");
  assert.equal(bucketFor(deck, rows[1]), "groceries", "keeping a name teaches the next card with that name");

  deck = laterCard(deck, "2", 6000);
  assert.equal(topCard(deck).id, "3");
  assert.deepEqual(deck.later, ["2"]);
  assert.deepEqual(deckSummary(deck), { total: 3, sorted: 1, later: 1, left: 1, done: false, ms: 5000 });

  // Undo the Later: the card is back on top and out of the later list.
  deck = undoLast(deck);
  assert.equal(topCard(deck).id, "2");
  assert.deepEqual(deck.later, []);
  // Undo the keep: card 1 is back on top, and what it taught is forgotten (its tap stays).
  deck = undoLast(deck);
  assert.equal(topCard(deck).id, "1");
  assert.deepEqual(deck.order, ["1", "2", "3"]);
  assert.equal(bucketFor(deck, rows[1]), null);
  assert.equal(bucketFor(deck, rows[0]), "groceries");
  assert.equal(lastEntry(deck), null);
  assert.equal(undoLast(deck), deck, "nothing to undo changes nothing");

  // Keeping or deferring a card that is not in the deck changes nothing.
  assert.equal(keepCard(deck, "nope", 1), deck);
  assert.equal(laterCard(deck, "nope", 1), deck);
  assert.equal(pickBucket(deck, "3", "fun"), deck, "income takes no bucket");
});

test("finishing: counts, time and the words", () => {
  let deck = createDeck([q("1", "A", "fun"), q("2", "B", "fun")], 10_000);
  deck = keepCard(deck, "1", 13_000);
  deck = keepCard(deck, "2", 19_000);
  const done = deckSummary(deck);
  assert.equal(done.done, true);
  assert.equal(done.sorted, 2);
  assert.equal(done.ms, 9000);
  assert.deepEqual(finishLine(done), { title: "All sorted.", body: "Done in 9 seconds" });

  let mixed = createDeck([q("1", "A", "fun"), q("2", "B", "fun")], 0);
  mixed = keepCard(mixed, "1", 1200);
  mixed = laterCard(mixed, "2", 1400);
  assert.deepEqual(finishLine(deckSummary(mixed)), { title: "Nice run.", body: "Done in 1 second, 1 left for later" });

  let none = createDeck([q("1", "A", "fun")], 0);
  none = laterCard(none, "1", 500);
  assert.deepEqual(finishLine(deckSummary(none)), { title: "Nothing sorted", body: "1 left for later" });

  const empty = deckSummary(createDeck([], 0));
  assert.equal(empty.done, false, "an empty queue is the empty state, not a finish");
  assert.equal(deckSummary(null).total, 0);
});

test("formatDuration says it in plain words", () => {
  assert.equal(formatDuration(0), "1 second");
  assert.equal(formatDuration(-5), "1 second");
  assert.equal(formatDuration(Number.NaN), "1 second");
  assert.equal(formatDuration(400), "1 second");
  assert.equal(formatDuration(1499), "1 second");
  assert.equal(formatDuration(9000), "9 seconds");
  assert.equal(formatDuration(59_400), "59 seconds");
  assert.equal(formatDuration(59_600), "1 minute");
  assert.equal(formatDuration(65_000), "1 minute 5 seconds");
  assert.equal(formatDuration(125_000), "2 minutes 5 seconds");
  assert.equal(formatDuration(3_600_000), "1 hour");
  assert.equal(formatDuration(3_720_000), "1 hour 2 minutes");
  assert.equal(formatDuration(7_260_000), "2 hours 1 minute");
});

test("a keep sends reviewed and a changed bucket only, never money, names or dates", () => {
  const row = q("1", "Fuel Stop", "shopping", { amountCents: -2218 });
  assert.deepEqual(keepPatch(row, "shopping"), { reviewed: true });
  assert.deepEqual(keepPatch(row, "transport"), { reviewed: true, category: "transport" });
  assert.deepEqual(keepPatch(row, null), { reviewed: true }, "no guess keeps the row as it is");
  assert.deepEqual(keepPatch({ ...row, type: "income", category: null }, "transport"), { reviewed: true });
  assert.deepEqual(keepPatch({ ...row, type: "refund", amountCents: 1450 }, "fun"), { reviewed: true, category: "fun" });
});

test("undo takes back exactly what the keep saved", () => {
  const plain = q("fin-a", "Fuel Stop", "shopping");
  const corrected = q("fin-b", "Fuel Stop", "fun", { corrected: true });
  const manual = q("fin-c", "Fuel Stop", "fun", { source: "manual" });
  const at = (row, bucket, extra = {}) => ({ kind: "keep", id: row.id, row, bucket, at: 0, ...extra });
  assert.deepEqual(undoRequests(at(plain, "shopping")), [{ method: "PATCH", path: "/api/finance/transactions/fin-a", body: { reviewed: false } }]);
  assert.deepEqual(undoRequests(at(plain, "transport")), [
    { method: "PATCH", path: "/api/finance/transactions/fin-a", body: { reviewed: false } },
    { method: "POST", path: "/api/finance/transactions/fin-a/reset-ledger" },
  ]);
  assert.deepEqual(undoRequests(at(corrected, "transport")), [{ method: "PATCH", path: "/api/finance/transactions/fin-b", body: { category: "fun", reviewed: false } }]);
  assert.deepEqual(undoRequests(at(manual, "transport")), [{ method: "PATCH", path: "/api/finance/transactions/fin-c", body: { category: "fun", reviewed: false } }]);
  assert.deepEqual(undoRequests(at(plain, "transport", { edited: true })), [{ method: "PATCH", path: "/api/finance/transactions/fin-a", body: { reviewed: false } }], "an edit through the sheet stays");
  assert.deepEqual(undoRequests({ kind: "later", id: "fin-a", row: plain, at: 0 }), [], "Later saved nothing");
  assert.deepEqual(undoRequests(null), []);
});

test("a kept bucket is a Ledger correction: it survives a Ledger refresh, and undo puts Ledger's back", () => {
  // Start from fin-shell with Joe's correction reset, so it shows Ledger's own bucket (Gas & Transport).
  const plain = resetLedger(SEED_TRANSACTIONS, "fin-shell").rows;
  const before = reviewQueue(plain, NOW).body.rows.find((row) => row.id === "fin-shell");
  assert.equal(before.category, "transport");
  assert.equal(before.corrected, false);
  assert.equal(before.amountCents, -2218);

  const kept = patchTransaction(plain, "fin-shell", keepPatch(before, "fun"), NOW);
  assert.equal(kept.status, 200);
  assert.equal(kept.body.category, "fun");
  assert.equal(kept.body.reviewed, true);
  assert.equal(kept.body.corrected, true);
  assert.equal(kept.body.amountCents, -2218, "the amount is untouched");
  assert.equal(kept.body.date, "2026-11-09", "the day is untouched");

  // The fake refresh brings a new Ledger value (Shopping, $24.18); Joe's bucket and the amount he saw hold.
  const refreshed = simulateLedgerRefresh(kept.rows, NOW);
  const after = transactionsByName(refreshed, NOW, "Shell (example)").body.rows[0];
  assert.equal(after.category, "fun", "the correction holds through a Ledger refresh");
  assert.equal(after.amountCents, -2218);

  // Undo: unmark, then reset to Ledger.
  let rows = kept.rows;
  for (const step of undoRequests({ kind: "keep", id: "fin-shell", row: before, bucket: "fun", at: 0 })) {
    rows = step.method === "POST" ? resetLedger(rows, "fin-shell").rows : patchTransaction(rows, "fin-shell", step.body, NOW).rows;
  }
  const back = reviewQueue(rows, NOW).body.rows.find((row) => row.id === "fin-shell");
  assert.equal(back.category, "transport");
  assert.equal(back.corrected, false);
  assert.equal(back.reviewed, false);
  assert.equal(back.amountCents, -2218);
});

test("the card's amount leads with dollars and shows cents only when there are some", () => {
  assert.deepEqual(cardAmount(-2218), { sign: "", dollars: "22", cents: "18" });
  assert.deepEqual(cardAmount(150000), { sign: "+", dollars: "1,500", cents: "" });
  assert.deepEqual(cardAmount(-5), { sign: "", dollars: "0", cents: "05" });
  assert.deepEqual(cardAmount(-100_000_000), { sign: "", dollars: "1,000,000", cents: "" });
  assert.deepEqual(cardAmount(0), { sign: "", dollars: "0", cents: "" });
  assert.deepEqual(cardAmount(12.5), { sign: "", dollars: "0", cents: "" }, "not whole cents: nothing invented");
});
