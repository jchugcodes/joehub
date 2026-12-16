/**
 * Caps (FO, Dec 6): "how is my week's money split?"
 *
 * The weekly caps are one envelope. Moving money between buckets keeps the total (parseCaps in
 * finance.mjs refuses any other total), so the sheet leads with that total and its one line reconciles:
 * Spending's week headline ("$311.93 of $390 caps") and Overview's This week row count the caps of the
 * buckets that are shown; a hidden bucket keeps its cap, so the line names the part held by hidden buckets.
 *
 * The rows are every bucket in the envelope (the buckets API's weeklyCapCents is a number), hidden ones
 * included, so a save always sends every cap the server expects, plus every shown bucket outside it (such as
 * one added later), whose field starts blank and joins the envelope once it holds money moved from the others.
 * The buckets API lists only live buckets, so a stale slug in the stored caps never counts here or on the server.
 */
import { money } from "./finance.mjs";

function capOf(bucket) {
  return bucket && Number.isInteger(bucket.weeklyCapCents) ? bucket.weeklyCapCents : null;
}

export function capsView(buckets) {
  const rows = (Array.isArray(buckets) ? buckets : []).filter(
    (bucket) => bucket && typeof bucket.slug === "string" && (capOf(bucket) != null || bucket.hidden !== true),
  );
  const totalCents = rows.reduce((sum, bucket) => sum + (capOf(bucket) ?? 0), 0);
  const hiddenCents = rows.reduce((sum, bucket) => sum + (bucket.hidden ? capOf(bucket) ?? 0 : 0), 0);
  return { rows, totalCents, hiddenCents, shownCents: totalCents - hiddenCents, count: rows.length };
}

/** What a field shows when the sheet opens: dollars, with a $0 cap left blank. */
export function capField(cents) {
  if (!Number.isInteger(cents) || cents === 0) return "";
  return (cents / 100).toFixed(2).replace(/\.00$/, "");
}

/** A field as cents. Blank is $0, as on the server. */
export function parseCap(value) {
  const text = String(value ?? "").trim();
  if (text === "") return { ok: true, cents: 0 };
  if (text.startsWith("-") || text.startsWith("−")) return { ok: false, cents: 0, detail: "Can’t be negative." };
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { ok: false, cents: 0, detail: "Enter an amount." };
  return { ok: true, cents: Math.round(Number(text) * 100) };
}

/** The muted line under the total while nothing has moved: how many buckets, and any part held by hidden ones. */
export function capsSummary(view) {
  const count = `${view.count} ${view.count === 1 ? "bucket" : "buckets"}`;
  if (!view.hiddenCents) return `${count} · move money between them`;
  return `${count} · ${money(view.hiddenCents)} in hidden buckets`;
}

/**
 * The same line once a field changes: what is placed of the total, and what is left or over.
 * Returns the tone too, so only "over" is warn. Unreadable fields count as $0 here; Save names them.
 */
export function capsDraftLine(view, fields) {
  const draftCents = view.rows.reduce((sum, bucket) => {
    const parsed = parseCap(fields ? fields[bucket.slug] : "");
    return sum + (parsed.ok ? parsed.cents : 0);
  }, 0);
  const gap = view.totalCents - draftCents;
  if (gap === 0) return { draftCents, tone: "plain", text: capsSummary(view) };
  if (gap > 0) return { draftCents, tone: "plain", text: `${money(draftCents)} placed · ${money(gap)} left to place` };
  return { draftCents, tone: "over", text: `${money(draftCents)} placed · ${money(-gap)} over` };
}

/** Every envelope bucket's cap in cents for PATCH /api/finance/caps, or the first field that can't be read. */
export function capsPayload(view, fields) {
  const caps = {};
  for (const bucket of view.rows) {
    const parsed = parseCap(fields ? fields[bucket.slug] : "");
    if (!parsed.ok) return { ok: false, field: bucket.slug, detail: parsed.detail };
    caps[bucket.slug] = parsed.cents;
  }
  return { ok: true, caps };
}

/**
 * After the server accepted a save, a reload that fails is not a failed save: the sheet closes as saved and the
 * week shows its own load error with Retry, never "Couldn’t save."
 */
export async function reloadAfterCapsSave(reload) {
  try {
    await reload();
    return { saved: true, reloaded: true };
  } catch {
    return { saved: true, reloaded: false };
  }
}
