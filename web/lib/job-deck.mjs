/**
 * JJ: the Scout inbox as a deck, the same gesture as Finance's sort deck (SD2). One role at a time from To review.
 *
 * - Right saves: JB's "save", saved for later. It is the light keep: the role leaves To review and waits under Saved,
 *   and nothing is applied, sent or asked of Scout. "Interested" is the stronger signal and stays a deliberate tap
 *   on the card.
 * - Left passes: JB's "pass".
 * - Snooze until a later Detroit day takes the card out until then.
 * - Undo takes back the last decision of this run: the review goes back to what it was ("new" when there was none),
 *   and a snooze is woken.
 *
 * Every decision is one PATCH to /api/jobs/:id with the body `decisionPatch` returns; undo is one more. The deck
 * itself is derived from the job list each render, so a decision that did not save leaves the card where it was.
 */
import { inboxBucket } from "./jobs.mjs";

export const DECK_ACTIONS = ["save", "pass", "interested", "snooze"];

/** The cards: the inbox's To review list, in the list's order (newest first). */
export function deckQueue(jobs, today) {
  return (Array.isArray(jobs) ? jobs : []).filter((job) => job && inboxBucket(job, today) === "new");
}

export function createJobDeck(at = 0) {
  return { log: [], startedAt: at };
}

/** The PATCH body for a decision. A snooze needs its day (YYYY-MM-DD); the server checks it is after today. */
export function decisionPatch(action, until = "") {
  if (action === "snooze") return { op: "snooze", until };
  if (!DECK_ACTIONS.includes(action)) throw new Error(`unknown deck action: ${action}`);
  return { op: "review", status: action };
}

/**
 * Note a decision on the deck: the next deck and the PATCH to send. The entry remembers what the job had, so Undo
 * can put it back.
 */
export function recordDecision(deck, job, action, { until = "", at = 0 } = {}) {
  const patch = decisionPatch(action, until);
  const before = { review: job && typeof job.review === "string" && job.review ? job.review : "new" };
  const entry = { id: String(job.id), action, before, at };
  return { deck: { ...deck, log: [...deck.log, entry] }, patch, entry };
}

/** The PATCH that takes an entry back. */
export function undoPatch(entry) {
  if (entry.action === "snooze") return { op: "snooze", until: null };
  return { op: "review", status: entry.before.review };
}

/** Take back the last decision: the next deck, the entry and the PATCH to send. Null when there is nothing to undo. */
export function undoDecision(deck) {
  if (!deck || !deck.log.length) return null;
  const entry = deck.log[deck.log.length - 1];
  return { deck: { ...deck, log: deck.log.slice(0, -1) }, entry, patch: undoPatch(entry) };
}

/** Put an entry back after its undo failed to save. */
export function restoreEntry(deck, entry) {
  return { ...deck, log: [...deck.log, entry] };
}

/** Progress: decided this run, still waiting, and the run's total; with the counts per action. */
export function deckProgress(deck, left) {
  const log = deck ? deck.log : [];
  const count = (action) => log.filter((entry) => entry.action === action).length;
  const done = log.length;
  const waiting = Math.max(0, Number(left) || 0);
  return { done, left: waiting, total: done + waiting, saved: count("save"), passed: count("pass"), interested: count("interested"), snoozed: count("snooze") };
}

/** The finish line once the deck is empty: the Moment's title and body. */
export function deckFinish(progress) {
  const kept = progress.saved + progress.interested;
  const title = kept ? `${kept} saved.` : "All reviewed.";
  const parts = [];
  if (progress.interested) parts.push(`${progress.interested} interested`);
  if (progress.passed) parts.push(`${progress.passed} passed`);
  if (progress.snoozed) parts.push(`${progress.snoozed} snoozed`);
  return { title, body: parts.length ? `${parts.join(", ")}. Nothing was applied or sent.` : "Nothing was applied or sent." };
}
