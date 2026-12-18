import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { capField, capsDraftLine, capsPayload, capsSummary, capsView, parseCap, reloadAfterCapsSave } from "../lib/caps-view.mjs";
import { bucketsSnapshot, capsForWeek, categoriesFromCaps, categoriesSnapshot, createBucket, defaultCaps, parseCaps, SEED_CATEGORIES, SEED_TRANSACTIONS } from "../lib/finance.mjs";
import { capsPath } from "../lib/spending-href.mjs";
import { weekSplit } from "../lib/spending-week.mjs";

// Fictional figures only: the synthetic seed ledger and made-up buckets.
const NOW = Date.parse("2026-11-12T12:00:00-05:00");
// The week's capped total, as Finance Now's bucket tiles add it up.
const capTotal = (caps) => caps.reduce((sum, cap) => sum + (Number.isInteger(cap.capCents) ? cap.capCents : 0), 0);
const WEEK = "2026-11-09";

function hide(slug) {
  return SEED_CATEGORIES.map((item) => (item.slug === slug ? { ...item, hidden: true } : { ...item }));
}

test("the buckets API carries each envelope bucket's weekly cap, and null outside the envelope", () => {
  const caps = { ...defaultCaps(), "dining-out": 7000, groceries: 13000 };
  const buckets = bucketsSnapshot(SEED_CATEGORIES, SEED_TRANSACTIONS, NOW, caps).buckets;
  const cap = (slug) => buckets.find((item) => item.slug === slug)?.weeklyCapCents;
  assert.equal(cap("dining-out"), 7000);
  assert.equal(cap("groceries"), 13000);
  assert.equal(cap("utilities"), 0);
  assert.equal(cap("fun"), null);
  // A hidden bucket keeps its cap.
  assert.equal(bucketsSnapshot(hide("groceries"), SEED_TRANSACTIONS, NOW, caps).buckets.find((item) => item.slug === "groceries")?.weeklyCapCents, 13000);
  // Without a caps map, the category's own cap stands in.
  assert.equal(bucketsSnapshot(SEED_CATEGORIES, SEED_TRANSACTIONS, NOW).buckets.find((item) => item.slug === "dining-out")?.weeklyCapCents, 8000);
});

test("the caps total is the one Spending's week headline and Overview's This week row compare against", () => {
  const caps = defaultCaps();
  const view = capsView(bucketsSnapshot(SEED_CATEGORIES, SEED_TRANSACTIONS, NOW, caps).buckets);
  // The envelope buckets, then every shown bucket outside it (blank, so any of them can get a cap).
  assert.deepEqual(view.rows.map((item) => item.slug), ["dining-out", "groceries", "transport", "subscriptions", "shopping", "utilities", "health-fitness", "fun", "school", "other"]);
  assert.equal(view.totalCents, 39000);
  assert.equal(view.hiddenCents, 0);
  const spending = weekSplit(categoriesSnapshot(SEED_TRANSACTIONS, NOW, "week", caps, SEED_CATEGORIES, false, WEEK));
  assert.equal(spending.capsCents, view.totalCents);
  assert.equal(capTotal(capsForWeek(SEED_TRANSACTIONS, WEEK, caps, SEED_CATEGORIES)), view.totalCents);
  assert.equal(capsSummary(view), "10 buckets · move money between them");
});

test("with a capped bucket hidden, the line names its part, so shown plus hidden is the total", () => {
  const caps = defaultCaps();
  const categories = hide("groceries");
  const view = capsView(bucketsSnapshot(categories, SEED_TRANSACTIONS, NOW, caps).buckets);
  assert.equal(view.count, 10);
  assert.equal(view.totalCents, 39000);
  assert.equal(view.hiddenCents, 12000);
  assert.equal(view.shownCents, 27000);
  const spending = weekSplit(categoriesSnapshot(SEED_TRANSACTIONS, NOW, "week", caps, categories, false, WEEK));
  assert.equal(spending.capsCents, view.shownCents);
  assert.equal(capTotal(capsForWeek(SEED_TRANSACTIONS, WEEK, caps, categories)), view.shownCents);
  assert.equal(capsSummary(view), "10 buckets · $120 in hidden buckets");
});

test("the draft line says what is placed and what is left or over; only over is warn", () => {
  const view = capsView([
    { slug: "a", name: "Sample A", hidden: false, weeklyCapCents: 5000 },
    { slug: "b", name: "Sample B", hidden: false, weeklyCapCents: 2500 },
    { slug: "c", name: "Sample C", hidden: false, weeklyCapCents: null },
  ]);
  assert.equal(view.count, 3);
  assert.equal(view.totalCents, 7500);
  assert.deepEqual(capsDraftLine(view, { a: "40", b: "35" }), { draftCents: 7500, tone: "plain", text: "3 buckets · move money between them" });
  assert.deepEqual(capsDraftLine(view, { a: "40", b: "25", c: "10" }), { draftCents: 7500, tone: "plain", text: "3 buckets · move money between them" });
  assert.deepEqual(capsDraftLine(view, { a: "40", b: "25" }), { draftCents: 6500, tone: "plain", text: "$65 placed · $10 left to place" });
  assert.deepEqual(capsDraftLine(view, { a: "50.50", b: "25" }), { draftCents: 7550, tone: "over", text: "$75.50 placed · $0.50 over" });
  // An unreadable field counts as $0 in the line; Save names it.
  assert.equal(capsDraftLine(view, { a: "nope", b: "25" }).draftCents, 2500);
  assert.equal(capsSummary(capsView([{ slug: "a", name: "A", weeklyCapCents: 100 }])), "1 bucket · move money between them");
});

test("fields: $0 shows blank, blank saves $0, and bad input is named", () => {
  assert.equal(capField(8000), "80");
  assert.equal(capField(1250), "12.50");
  assert.equal(capField(0), "");
  assert.deepEqual(parseCap(""), { ok: true, cents: 0 });
  assert.deepEqual(parseCap(" 12.5 "), { ok: true, cents: 1250 });
  assert.equal(parseCap("-5").detail, "Can’t be negative.");
  assert.equal(parseCap("−5").detail, "Can’t be negative.");
  assert.equal(parseCap("1.234").detail, "Enter an amount.");
  assert.equal(parseCap("abc").detail, "Enter an amount.");
});

test("Save sends every envelope cap, hidden buckets included, and the server accepts a balanced move", () => {
  const caps = defaultCaps();
  const view = capsView(bucketsSnapshot(hide("groceries"), SEED_TRANSACTIONS, NOW, caps).buckets);
  const fields = Object.fromEntries(view.rows.map((item) => [item.slug, capField(item.weeklyCapCents)]));
  fields["dining-out"] = "70";
  fields.shopping = "85";
  const payload = capsPayload(view, fields);
  assert.equal(payload.ok, true);
  // Every envelope cap goes, plus a blank ($0) for each shown bucket outside it, which the server leaves out.
  assert.deepEqual(Object.keys(payload.caps).sort(), [...Object.keys(caps), "health-fitness", "fun", "school", "other"].sort());
  assert.equal(payload.caps.fun, 0);
  assert.equal(payload.caps.groceries, 12000);
  assert.equal(payload.caps.utilities, 0);
  assert.deepEqual(parseCaps(payload.caps, caps, SEED_CATEGORIES), { ok: true, caps: { ...caps, "dining-out": 7000, shopping: 8500 } });
  // An unbalanced move is refused by the server with the total named.
  fields.shopping = "95";
  assert.equal(parseCaps(capsPayload(view, fields).caps, caps, SEED_CATEGORIES).detail, "That total has to stay $390.");
  // A field that can't be read stops Save before anything is sent.
  fields.transport = "-1";
  assert.deepEqual(capsPayload(view, fields), { ok: false, field: "transport", detail: "Can’t be negative." });
});

test("no envelope buckets and nothing shown is an empty view", () => {
  const view = capsView([{ slug: "x", name: "X", hidden: true, weeklyCapCents: null }]);
  assert.equal(view.count, 0);
  assert.equal(view.totalCents, 0);
  assert.deepEqual(capsView(null).rows, []);
});

test("the old caps page opens Spending's week with the caps sheet, keeping the week and asOf", () => {
  const url = new URL(capsPath({ asOf: "2026-11-10T15:00:00-05:00", week: "2026-11-02", from: "spending" }), "http://local");
  assert.equal(url.pathname, "/finance/spending");
  assert.equal(url.searchParams.get("period"), "week");
  assert.equal(url.searchParams.get("edit"), "caps");
  assert.equal(url.searchParams.get("week"), "2026-11-02");
  assert.equal(url.searchParams.get("asOf"), "2026-11-10T15:00:00-05:00");
  assert.equal(url.searchParams.get("from"), null);
  assert.equal(capsPath({}), "/finance/spending?period=week&edit=caps");
  const page = readFileSync(new URL("../app/finance/caps/page.tsx", import.meta.url), "utf8");
  assert.match(page, /redirect\(capsPath/);
});

test("a bucket added later gets a cap moved from the others, and it counts on Spending and Overview", () => {
  const created = createBucket(SEED_CATEGORIES, { name: "Sample Pets" });
  assert.equal(created.status, 201);
  const slug = created.body.bucket.slug;
  const categories = created.categories;
  const caps = defaultCaps();
  const view = capsView(bucketsSnapshot(categories, SEED_TRANSACTIONS, NOW, caps).buckets);
  const row = view.rows.find((item) => item.slug === slug);
  assert.ok(row, "the new bucket has a row in the sheet");
  assert.equal(capField(row.weeklyCapCents ?? 0), "");
  const fields = Object.fromEntries(view.rows.map((item) => [item.slug, capField(item.weeklyCapCents ?? 0)]));
  fields.shopping = "50";
  fields[slug] = "25";
  assert.equal(capsDraftLine(view, fields).tone, "plain");
  const payload = capsPayload(view, fields);
  assert.equal(payload.ok, true);
  const saved = parseCaps(payload.caps, caps, categories);
  assert.deepEqual(saved, { ok: true, caps: { ...caps, shopping: 5000, [slug]: 2500 } });
  // After the save (as a reload reads it), the sheet keeps the new cap and the same total.
  const next = categoriesFromCaps(saved.caps, categories);
  const reopened = capsView(bucketsSnapshot(next, SEED_TRANSACTIONS, NOW, saved.caps).buckets);
  assert.equal(reopened.rows.find((item) => item.slug === slug)?.weeklyCapCents, 2500);
  assert.equal(reopened.totalCents, 39000);
  // Spending's week and Overview's This week count it like any other cap.
  const week = categoriesSnapshot(SEED_TRANSACTIONS, NOW, "week", saved.caps, next, false, WEEK);
  assert.equal(week.categories.find((item) => item.slug === slug)?.capCents, 2500);
  assert.equal(weekSplit(week).capsCents, 39000);
  const overview = capsForWeek(SEED_TRANSACTIONS, WEEK, saved.caps, next);
  assert.equal(overview.find((item) => item.slug === slug)?.capCents, 2500);
  assert.equal(capTotal(overview), 39000);
  // A blank new bucket stays out of the envelope, and an unbalanced one is refused with the total named.
  assert.equal(Object.hasOwn(parseCaps({ ...caps, [slug]: 0 }, caps, categories).caps, slug), false);
  assert.equal(parseCaps({ ...caps, [slug]: 2500 }, caps, categories).detail, "That total has to stay $390.");
  assert.equal(parseCaps({ ...caps, [slug]: 2500 }, caps, categories).field, slug);
  // A hidden bucket outside the envelope can't join it.
  const hidden = categories.map((item) => (item.slug === slug ? { ...item, hidden: true } : item));
  assert.equal(Object.hasOwn(parseCaps({ ...caps, shopping: 5000, [slug]: 2500 }, caps, hidden).caps || {}, slug), false);
});

test("a stored cap for a bucket that isn't listed counts on neither side, so the sheet and server agree", () => {
  const caps = { ...defaultCaps(), "gone-bucket": 4000 };
  const view = capsView(bucketsSnapshot(SEED_CATEGORIES, SEED_TRANSACTIONS, NOW, caps).buckets);
  assert.equal(view.totalCents, 39000);
  assert.equal(view.rows.some((item) => item.slug === "gone-bucket"), false);
  const fields = Object.fromEntries(view.rows.map((item) => [item.slug, capField(item.weeklyCapCents ?? 0)]));
  fields["dining-out"] = "70";
  fields.shopping = "85";
  const saved = parseCaps(capsPayload(view, fields).caps, caps, SEED_CATEGORIES);
  assert.equal(saved.ok, true);
  assert.equal(Object.hasOwn(saved.caps, "gone-bucket"), false);
  assert.equal(Object.values(saved.caps).reduce((sum, cents) => sum + cents, 0), view.totalCents);
  // A removed bucket is not listed either.
  const removed = SEED_CATEGORIES.map((item) => (item.slug === "utilities" ? { ...item, removed: true } : item));
  const after = parseCaps({ ...defaultCaps(), utilities: 0 }, { ...defaultCaps(), utilities: 3000 }, removed);
  assert.equal(after.ok, true);
  assert.equal(Object.hasOwn(after.caps, "utilities"), false);
});

test("after a good save, a failed reload is not a save failure", async () => {
  assert.deepEqual(await reloadAfterCapsSave(async () => {}), { saved: true, reloaded: true });
  assert.deepEqual(await reloadAfterCapsSave(async () => { throw new Error("categories"); }), { saved: true, reloaded: false });
  const source = readFileSync(new URL("../components/FinanceSpending.tsx", import.meta.url), "utf8");
  const save = source.slice(source.indexOf("async function saveCaps"), source.indexOf("async function saveBudgets"));
  assert.match(save, /reloadAfterCapsSave\(\(\) => load\(\)\)/);
  assert.match(save, /if \(!after\.reloaded\) setFailed\(true\)/);
  // The only "Couldn’t save." left is for a request that never got an answer.
  assert.equal(save.split("Couldn’t save.").length - 1, 2);
});
