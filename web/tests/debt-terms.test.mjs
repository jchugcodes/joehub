import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { installMemoryFinance } from "../lib/finance.mjs";
import { handleFinanceAccount, handleFinancePatchDebtTerms, handleFinancePayoff } from "../lib/api.mjs";
import { applyTermsPatch, dropTerms, mergeDebtTerms, parseTermsPatch, patchDebtTerms } from "../lib/debt-terms.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { seal } from "../lib/sessions.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Rate, minimum payment and due date entered by hand. Fictional accounts only.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const LATER = Date.parse("2026-11-21T12:00:00-05:00");

const LOAN = { id: "acct-loan", name: "Auto loan (example)", type: "loan", source: "ledger", balanceCents: 760_000 };
const LEDGER_CARD = { id: "acct-card", name: "Card (example)", type: "credit card", source: "ledger", balanceCents: 40_000, rateBps: 2_199, minimumCents: 2_500, nextDue: "2026-12-05" };
const OWED = { id: "acct-owed", name: "Friend (example)", type: "owed", source: "manual", balanceCents: 30_000, nextDue: "2026-12-20" };
const CHECKING = { id: "acct-checking", name: "Checking (example)", type: "checking", source: "ledger", balanceCents: 100_000 };
const ACCOUNTS = [LOAN, LEDGER_CARD, OWED, CHECKING];

test("validation names the field and checks every value strictly", () => {
  const bad = (body, field, account = LOAN) => {
    const result = parseTermsPatch(body, account);
    assert.equal(result.ok, false, JSON.stringify(body));
    assert.equal(result.field, field, JSON.stringify(body));
    assert.ok(result.detail);
  };
  bad(null, "terms");
  bad([], "terms");
  bad({}, "terms");
  bad({ extra: 1 }, "extra");
  bad({ rateBps: "525" }, "rateBps");
  bad({ rateBps: 5.25 }, "rateBps");
  bad({ rateBps: -1 }, "rateBps");
  bad({ rateBps: 10_001 }, "rateBps");
  bad({ rateBps: Number.NaN }, "rateBps");
  bad({ minimumCents: -1 }, "minimumCents");
  bad({ minimumCents: 12.5 }, "minimumCents");
  bad({ minimumCents: "3500" }, "minimumCents");
  bad({ minimumCents: Number.MAX_SAFE_INTEGER }, "minimumCents");
  bad({ nextDue: "2026-02-30" }, "nextDue");
  bad({ nextDue: "12/05/2026" }, "nextDue");
  bad({ nextDue: 20261205 }, "nextDue");
  bad({ nextDue: "2026-12-05" }, "nextDue", OWED);
  bad({ rateBps: 525, nextDue: "nope" }, "nextDue");

  const ok = (body, patch, account = LOAN) => assert.deepEqual(parseTermsPatch(body, account), { ok: true, patch });
  ok({ rateBps: 0 }, { rateBps: 0 });
  ok({ rateBps: 10_000 }, { rateBps: 10_000 });
  ok({ rateBps: 2_199, minimumCents: 0, nextDue: "2026-12-05" }, { rateBps: 2_199, minimumCents: 0, nextDue: "2026-12-05" });
  ok({ rateBps: null, minimumCents: null, nextDue: null }, { rateBps: null, minimumCents: null, nextDue: null });
  ok({ nextDue: "" }, { nextDue: null });
  ok({ rateBps: 800, minimumCents: 2_500 }, { rateBps: 800, minimumCents: 2_500 }, OWED);
});

test("patchDebtTerms: 404 for an unknown or non-debt account, 400 for bad input", () => {
  assert.equal(patchDebtTerms(ACCOUNTS, {}, "acct-missing", { rateBps: 1 }, NOW).status, 404);
  assert.equal(patchDebtTerms(ACCOUNTS, {}, "acct-checking", { rateBps: 1 }, NOW).status, 404);
  assert.equal(patchDebtTerms(ACCOUNTS, {}, "not an id", { rateBps: 1 }, NOW).status, 404);
  const bad = patchDebtTerms(ACCOUNTS, {}, "acct-loan", { rateBps: 12_345 }, NOW);
  assert.deepEqual([bad.status, bad.body.field], [400, "rateBps"]);
  const good = patchDebtTerms(ACCOUNTS, {}, "acct-loan", { rateBps: 525 }, NOW);
  assert.equal(good.status, 200);
  assert.deepEqual(good.terms, { "acct-loan": { rateBps: 525, updatedAt: NOW } });
  assert.deepEqual([good.account.rateBps, good.account.termsManual, good.account.termsUpdatedAt], [525, ["rateBps"], NOW]);
});

test("merge: Joe's value wins over Ledger's, clearing falls back to Ledger, and accounts without terms are untouched", () => {
  let terms = applyTermsPatch({}, "acct-card", { rateBps: 1_999, minimumCents: 3_000 }, NOW);
  const merged = mergeDebtTerms(ACCOUNTS, terms);
  const card = merged.find((account) => account.id === "acct-card");
  assert.deepEqual([card.rateBps, card.minimumCents, card.nextDue], [1_999, 3_000, "2026-12-05"], "manual rate and minimum, Ledger due date");
  assert.deepEqual(card.termsManual, ["rateBps", "minimumCents"]);
  assert.equal(card.termsUpdatedAt, NOW);
  assert.equal(merged.find((account) => account.id === "acct-loan"), LOAN, "same object when nothing is entered");
  assert.equal(ACCOUNTS.find((account) => account.id === "acct-card").rateBps, 2_199, "the stored account is not changed");

  terms = applyTermsPatch(terms, "acct-card", { rateBps: null }, LATER);
  const cleared = mergeDebtTerms(ACCOUNTS, terms).find((account) => account.id === "acct-card");
  assert.deepEqual([cleared.rateBps, cleared.minimumCents], [2_199, 3_000], "cleared rate is Ledger's again");
  assert.deepEqual(cleared.termsManual, ["minimumCents"]);
  assert.equal(cleared.termsUpdatedAt, LATER);

  terms = applyTermsPatch(terms, "acct-card", { minimumCents: null }, LATER);
  assert.deepEqual(terms, {}, "an entry with nothing left is removed");
  assert.equal(mergeDebtTerms(ACCOUNTS, terms).find((account) => account.id === "acct-card"), LEDGER_CARD);

  // No Ledger value: clearing goes back to Unknown.
  terms = applyTermsPatch({}, "acct-loan", { rateBps: 600 }, NOW);
  terms = applyTermsPatch(terms, "acct-loan", { rateBps: null }, LATER);
  const unknown = mergeDebtTerms(ACCOUNTS, terms).find((account) => account.id === "acct-loan");
  assert.equal("rateBps" in unknown, false);

  // Owed keeps its own due date; only the rate and minimum merge. A stray stored due date is ignored.
  const owedTerms = { "acct-owed": { rateBps: 0, minimumCents: 5_000, nextDue: "2027-01-01", updatedAt: NOW } };
  const owed = mergeDebtTerms(ACCOUNTS, owedTerms).find((account) => account.id === "acct-owed");
  assert.deepEqual([owed.rateBps, owed.minimumCents, owed.nextDue], [0, 5_000, "2026-12-20"]);
  // Terms for an account that is not a debt, or junk in the blob, never apply.
  const junk = { "acct-checking": { rateBps: 100, updatedAt: NOW }, "acct-loan": { rateBps: "x", minimumCents: -5, nextDue: "bad", updatedAt: NOW } };
  assert.deepEqual(mergeDebtTerms(ACCOUNTS, junk), ACCOUNTS);
  assert.deepEqual(mergeDebtTerms(ACCOUNTS, null), ACCOUNTS);
  assert.deepEqual(dropTerms({ a: 1, b: 2 }, "a"), { b: 2 });
  const same = { b: 2 };
  assert.equal(dropTerms(same, "a"), same);
});

async function journey(store, label) {
  const termsOf = async (id) => (await store.financeAccounts(NOW)).accounts.find((account) => account.id === id);

  // The seed loan has no terms; the seed student loan has Ledger terms.
  const before = await termsOf("acct-loan");
  assert.deepEqual([before.rateBps, before.minimumCents, before.nextDue, before.termsManual], [undefined, undefined, undefined, undefined], label);
  const student = await termsOf("acct-student-01");
  assert.ok(Number.isInteger(student.rateBps) && Number.isInteger(student.minimumCents), label);

  const saved = await store.financePatchDebtTerms("acct-loan", { rateBps: 525, minimumCents: 25_000, nextDue: "2026-12-15" }, NOW);
  assert.equal(saved.status, 200, `${label}: ${JSON.stringify(saved.body)}`);
  assert.deepEqual([saved.body.rateBps, saved.body.minimumCents, saved.body.nextDue, saved.body.termsManual, saved.body.termsUpdatedAt], [525, 25_000, "2026-12-15", ["rateBps", "minimumCents", "nextDue"], new Date(NOW).toISOString()], label);

  // Every read that returns accounts carries it: the list, one account, the debts view and a single debt.
  const listed = await termsOf("acct-loan");
  assert.deepEqual([listed.rateBps, listed.minimumCents, listed.nextDue], [525, 25_000, "2026-12-15"], `${label}: list`);
  const one = await store.financeAccount("acct-loan", NOW);
  assert.deepEqual([one.status, one.body.rateBps, one.body.minimumCents], [200, 525, 25_000], `${label}: one`);
  const debts = await store.financeDebts(NOW);
  assert.equal(debts.debts.find((debt) => debt.id === "acct-loan").rateBps, 525, `${label}: debts`);
  assert.equal((await store.financeDebt("acct-loan", NOW)).body.minimumCents, 25_000, `${label}: debt`);

  // Joe's value wins over Ledger's. Clearing it brings Ledger's back.
  const ledgerRate = student.rateBps;
  const over = await store.financePatchDebtTerms("acct-student-01", { rateBps: ledgerRate + 100 }, NOW);
  assert.equal(over.body.rateBps, ledgerRate + 100, label);
  assert.equal((await termsOf("acct-student-01")).minimumCents, student.minimumCents, `${label}: untouched fields keep Ledger's value`);
  const back = await store.financePatchDebtTerms("acct-student-01", { rateBps: null }, LATER);
  assert.deepEqual([back.status, back.body.rateBps, back.body.termsManual], [200, ledgerRate, undefined], `${label}: cleared`);
  // Clear one field at a time; the other stays.
  const partial = await store.financePatchDebtTerms("acct-loan", { minimumCents: null }, LATER);
  assert.deepEqual([partial.body.rateBps, partial.body.minimumCents, partial.body.termsUpdatedAt], [525, undefined, new Date(LATER).toISOString()], `${label}: partial clear`);

  // Errors.
  assert.equal((await store.financePatchDebtTerms("acct-checking", { rateBps: 1 }, NOW)).status, 404, `${label}: not a debt`);
  assert.equal((await store.financePatchDebtTerms("acct-nope", { rateBps: 1 }, NOW)).status, 404, `${label}: unknown`);
  const invalid = await store.financePatchDebtTerms("acct-loan", { rateBps: 100_00 + 1 }, NOW);
  assert.deepEqual([invalid.status, invalid.body.field], [400, "rateBps"], label);
  assert.equal((await termsOf("acct-loan")).rateBps, 525, `${label}: a refused write changes nothing`);

  // Other finance writes (they rewrite the stores' bundles) keep it.
  await store.financeCreateBill({ name: "Power (example)", amountCents: 1_000, dueDate: "2026-11-28", recurrence: "monthly", accountId: "acct-checking", category: "utilities" }, NOW);
  const kept = await termsOf("acct-loan");
  assert.deepEqual([kept.rateBps, kept.nextDue, kept.minimumCents], [525, "2026-12-15", undefined], `${label}: kept after another write`);

  // Owed: the existing due date path stays, and the rate and minimum are added. A due date through terms is refused.
  const owed = await store.financeCreateAccount({ name: "Friend (example)", type: "owed", balanceCents: 30_000, dueDate: "2026-12-20" }, NOW);
  assert.equal(owed.status, 201, label);
  const refused = await store.financePatchDebtTerms(owed.body.id, { nextDue: "2026-12-21" }, NOW);
  assert.deepEqual([refused.status, refused.body.field], [400, "nextDue"], label);
  const owedTerms = await store.financePatchDebtTerms(owed.body.id, { rateBps: 0, minimumCents: 5_000 }, NOW);
  assert.deepEqual([owedTerms.status, owedTerms.body.rateBps, owedTerms.body.minimumCents, owedTerms.body.nextDue], [200, 0, 5_000, "2026-12-20"], label);
  const moved = await store.financePatchAccount(owed.body.id, { dueDate: "2026-12-28" }, NOW);
  assert.deepEqual([moved.status, moved.body.nextDue], [200, "2026-12-28"], `${label}: the due date still edits on the item`);
  const owedNow = await termsOf(owed.body.id);
  assert.deepEqual([owedNow.rateBps, owedNow.minimumCents, owedNow.nextDue], [0, 5_000, "2026-12-28"], `${label}: and the terms stay`);

  // Deleting the debt drops its terms.
  assert.equal((await store.financeDeleteAccount(owed.body.id)).status, 200, label);
  assert.equal((await store.financePatchDebtTerms(owed.body.id, { rateBps: 100 }, NOW)).status, 404, label);
  return owed.body.id;
}

test("memory store: terms round-trip", async () => {
  await journey(installMemoryFinance({}), "memory");
});

test("upstash store: terms round-trip, persist across instances, use one key, and drop with the account", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { VERCEL_ENV: "preview" };
    const store = createUpstashStore({ url: fake.url, token: fake.token, env });
    const goneId = await journey(store, "upstash");
    const reopened = createUpstashStore({ url: fake.url, token: fake.token, env });
    const loan = (await reopened.financeAccounts(NOW)).accounts.find((account) => account.id === "acct-loan");
    assert.deepEqual([loan.rateBps, loan.nextDue], [525, "2026-12-15"]);
    const writes = fake.commands.filter((args) => args[0] === "SET" && String(args[1]).includes("debt-terms"));
    assert.ok(writes.length > 0);
    assert.ok(writes.every((args) => String(args[1]).endsWith("joehub:finance:debt-terms")), "one key");
    const stored = JSON.parse(String(writes.at(-1)[2]));
    assert.equal(goneId in stored, false, "the deleted account's terms are gone");
    assert.ok("acct-loan" in stored);
  } finally {
    await fake.stop();
  }
});

test("libsql store: terms round-trip and survive every bundle rewrite", async () => {
  const fake = await startFakeUpstash();
  const client = createClient({ url: ":memory:" });
  try {
    await migrateLibsql({ client, url: ":memory:", test: true });
    const sqlite = createRuntime(
      { NODE_ENV: "production", UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token, JOEHUB_BACKEND_FINANCE: "sqlite", JOEHUB_LIBSQL_URL: "libsql://example.turso.io" },
      { financeClient: client },
    ).store;
    await sqlite.financeOverview(NOW);
    const goneId = await journey(sqlite, "libsql");
    const row = await client.execute({ sql: "SELECT body FROM finance_blobs WHERE key = 'debt-terms'", args: [] });
    assert.equal(row.rows.length, 1, "one row");
    const blob = JSON.parse(String(row.rows[0].body));
    assert.deepEqual(Object.keys(blob).sort(), ["acct-loan"]);
    assert.equal(goneId in blob, false);
    // More writes rewrite the whole bundle; the row comes back each time, unchanged.
    await sqlite.financeCreateGoal({ name: "Trip (example)", targetCents: 100_000 }, NOW);
    await sqlite.financeCreateAccount({ name: "Cash (example)", type: "savings", balanceCents: 1_000 }, NOW);
    const again = await client.execute({ sql: "SELECT body FROM finance_blobs WHERE key = 'debt-terms'", args: [] });
    assert.equal(again.rows.length, 1);
    assert.deepEqual(JSON.parse(String(again.rows[0].body)), blob);
    const loan = (await sqlite.financeAccounts(NOW)).accounts.find((account) => account.id === "acct-loan");
    assert.equal(loan.rateBps, 525);
  } finally {
    client.close();
    await fake.stop();
  }
});

// ---- Routes ----

const SECRET = "debt-terms-route-secret";
const IP = "203.0.113.47";

function headersFor(cookie) {
  return { get: (name) => (String(name || "").toLowerCase() === "cookie" && cookie ? `joehub_session=${cookie}` : "") };
}

function request(body, url = "https://joehub.test/api/finance/accounts/acct-loan/terms") {
  return { url, json: async () => body };
}

test("terms route needs a session, validates, and the payoff plans pick the debt up", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = { NODE_ENV: "production", JOEHUB_SESSION_SECRET: SECRET };
    const runtime = createRuntime({ ...env, UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: fake.token });
    const store = runtime.store;
    const session = { id: "session-terms", deviceId: "device-terms", createdAt: NOW, expiresAt: NOW + 14 * 24 * 60 * 60 * 1000, revoked: false, owner: "owner-subject", label: "browser" };
    await store.putSession(session, NOW);
    const cookie = seal(SECRET, session.id);
    const limiter = createLimiter(200);
    const patch = (id, body, who = cookie) => handleFinancePatchDebtTerms(id, headersFor(who), env, store, limiter, NOW, IP, request(body));
    const payoff = () => handleFinancePayoff(headersFor(cookie), env, store, limiter, NOW, IP, "https://joehub.test/api/finance/payoff?asOf=2026-11-20T12:00:00-05:00");

    assert.equal((await patch("acct-loan", { rateBps: 525 }, "")).status, 401);
    assert.equal((await handleFinancePatchDebtTerms("acct-loan", headersFor(cookie), env, store, limiter, NOW, IP, { url: "x", json: async () => { throw new Error("bad json"); } })).status, 400);
    const bad = await patch("acct-loan", { rateBps: 99_999 });
    assert.deepEqual([bad.status, bad.body.field], [400, "rateBps"]);
    assert.equal((await patch("acct-checking", { rateBps: 1 })).status, 404);
    assert.equal((await patch("acct-missing", { rateBps: 1 })).status, 404);

    const unknownBefore = (await payoff()).body.unknown.find((item) => item.id === "acct-loan");
    assert.equal(unknownBefore.reason, "No rate or minimum payment");
    assert.equal((await patch("acct-loan", { rateBps: 525 })).status, 200);
    assert.equal((await payoff()).body.unknown.find((item) => item.id === "acct-loan").reason, "No minimum payment");
    const done = await patch("acct-loan", { minimumCents: 25_000, nextDue: "2026-12-15" });
    assert.deepEqual([done.status, done.body.rateBps, done.body.minimumCents, done.body.nextDue], [200, 525, 25_000, "2026-12-15"]);
    const plans = await payoff();
    assert.equal(plans.body.unknown.some((item) => item.id === "acct-loan"), false);
    const counted = plans.body.debts.find((debt) => debt.id === "acct-loan");
    assert.deepEqual([counted.rateBps, counted.minimumCents], [525, 25_000]);

    const read = await handleFinanceAccount("acct-loan", headersFor(cookie), env, store, limiter, NOW, IP, "https://joehub.test/api/finance/accounts/acct-loan");
    assert.deepEqual([read.status, read.body.rateBps, read.body.termsManual], [200, 525, ["rateBps", "minimumCents", "nextDue"]]);
  } finally {
    await fake.stop();
  }
});
