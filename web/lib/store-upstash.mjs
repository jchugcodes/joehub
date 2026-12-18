import { applyKeyPrefix } from "./keys.mjs";
import { syntheticSeedEnabled } from "./seed.mjs";
import { investmentsSnapshot } from "./investments.mjs";
import { withHeadline } from "./headline.mjs";
import { groupedAccounts, parseGroups } from "./account-groups.mjs";
import { dropTerms, mergeDebtTerms, patchDebtTerms } from "./debt-terms.mjs";
import { createIncome, deleteIncome, incomeSnapshot, patchIncome } from "./income.mjs";
import { addFoundRoles, createJob, deleteJob, jobsSnapshot, patchJob } from "./jobs.mjs";
import { createEntry, deleteEntry, journalSnapshot, patchEntry } from "./journal.mjs";
import { createSetAside, deleteSetAside, freezeForIncome, patchSetAside, rebaseForIncomeEdit } from "./set-asides.mjs";
import { accountsSnapshot, addDays, applyMonthlyBudgets, applyPlanSave, bucketsSnapshot, categoriesFromCaps, categoriesSnapshot, categoryView, comparePeriods, createAccount, createBucket, createGoal, deleteGoal, patchBucket, patchGoal, createTransaction, debtById, debtsSnapshot, defaultCaps, envelopeTotal, normalizeCategories, overview, parseCaps, parseMonthlyBudgets, patchAccount, patchTransaction, presentAccount, presentTransaction, publicCategories, removeAccount, removeBucket, moveAccountRefs, forgetAccount, skipGoneBalances, routeGoneTransactions, resetLedger, rollUpAccounts, saveLedgerAccounts, saveLedgerTransactions, seedSnapshots, simulateLedgerRefresh, spendingMonth, transactionsForWeek, SEED_ACCOUNT_LINKS, SEED_ACCOUNTS, SEED_TRANSACTIONS, ACCOUNTS, GOALS, PLAN_CENTS } from "./finance.mjs";
import { SEED_BILLS, billsSnapshot, createBill, deleteBill, importLedgerTransaction, patchBill, projectBills, setBillPaid, unlinkOwed } from "./bills.mjs";
import { readOptionalSourceId } from "./source-id.mjs";
import { performCheck as performGroceryCheck, performClear as performGroceryClear, performCreate as performGroceryCreate, performDelete as performGroceryDelete, performPatch as performGroceryPatch, SAMPLE_GROCERY } from "./grocery.mjs";
import { validateListCreate, validateListPatch } from "./list-store.mjs";
import { buildSampleTasks, combineSearch, DONE_WINDOW_MS, performComplete, performCreate, performDelete, performPatch, performReopen, recentCompletedNewestFirst, unfinishedNewestFirst } from "./tasks.mjs";

export class StoreError extends Error {
  constructor() {
    super("store unavailable");
    this.name = "StoreError";
  }
}

function ttlSeconds(expiresAt, now) {
  return Math.max(1, Math.ceil((expiresAt - now) / 1000));
}

const PREFIX_PATTERN = /^[a-z0-9-]+:$/;

export function createUpstashStore({ url, token, fetchImpl = fetch, prefix = "joehub:", env = process.env }) {
  if (typeof prefix !== "string" || !PREFIX_PATTERN.test(prefix)) throw new StoreError();
  const allowSeed = syntheticSeedEnabled(env);

  function k(logical) {
    try {
      return applyKeyPrefix(prefix, logical);
    } catch {
      throw new StoreError();
    }
  }

  function txnStorageKey(state, binding) {
    if (!state || !binding) return "";
    return k(`joehub:txn:${state}:${binding}`);
  }

  async function command(args) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(args),
      });
    } catch {
      throw new StoreError();
    }
    if (!response.ok) throw new StoreError();
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new StoreError();
    }
    if (!payload || Object.prototype.hasOwnProperty.call(payload, "error")) throw new StoreError();
    return payload.result;
  }

  async function syncSource(prefix, previous, next) {
    const before = previous && previous.sourceId;
    const after = next && next.sourceId;
    if (before && before !== after) {
      const key = k(`${prefix}${before}`);
      if ((await command(["GET", key])) === previous.id) await command(["DEL", key]);
    }
    if (after && next && next.id) await command(["SET", k(`${prefix}${after}`), next.id]);
  }

  async function idForSource(prefix, sourceId) {
    if (!sourceId) return "";
    const id = await command(["GET", k(`${prefix}${sourceId}`)]);
    return typeof id === "string" ? id : "";
  }

  function parseStored(raw) {
    if (raw == null) return null;
    try {
      return JSON.parse(raw);
    } catch {
      throw new StoreError();
    }
  }

  async function readJson(key) {
    return parseStored(await command(["GET", key]));
  }

  async function readMany(keys) {
    if (!keys.length) return [];
    const raws = await command(["MGET", ...keys]);
    if (!Array.isArray(raws)) throw new StoreError();
    return raws.map(parseStored);
  }

  async function placeSample(sample) {
    const created = await command(["SET", k(`joehub:task:${sample.id}`), JSON.stringify(sample), "NX"]);
    if (created !== "OK") return;
    const done = sample.status === "Done";
    const index = done ? "joehub:tasks:done" : "joehub:tasks:active";
    const score = done ? sample.completedAt : sample.createdAt;
    await command(["ZADD", k(index), String(score), sample.id]);
  }

  async function addMissingSamples(samples, version) {
    const flagKey = k(`joehub:tasks:seeded:${version}`);
    if ((await command(["GET", flagKey])) != null) return;
    for (const sample of samples) await placeSample(sample);
    await command(["SET", flagKey, "1", "NX"]);
  }

  async function ensureBotSamples(samples) {
    const flagKey = k("joehub:tasks:seeded:v2");
    if ((await command(["GET", flagKey])) != null) return;
    for (const sample of samples) {
      if (!sample.bot) continue;
      const key = k(`joehub:task:${sample.id}`);
      const existing = await readJson(key);
      if (!existing) {
        const created = await command(["SET", key, JSON.stringify(sample), "NX"]);
        if (created === "OK") {
          await command(["ZADD", k("joehub:tasks:active"), String(sample.createdAt), sample.id]);
        }
        continue;
      }
      if (existing.bot) continue;
      await command(["SET", key, JSON.stringify({ ...existing, bot: sample.bot })]);
    }
    await command(["SET", flagKey, "1", "NX"]);
  }

  async function ensureSeeded(now = Date.now()) {
    if (!allowSeed) return;
    const flagKey = k("joehub:tasks:seeded");
    const samples = buildSampleTasks(now);
    if ((await command(["GET", flagKey])) == null) {
      for (const sample of samples) await placeSample(sample);
      await command(["SET", flagKey, "1", "NX"]);
    }
    await ensureBotSamples(samples);
    await addMissingSamples(samples.filter((sample) => sample.status !== "Done"), "v3");
    await addMissingSamples(samples.filter((sample) => sample.status === "Done"), "v4");
  }

  const tasks = {
    async putTask(task) {
      const result = await command(["SET", k(`joehub:task:${task.id}`), JSON.stringify(task), "NX"]);
      if (result !== "OK") return false;
      await command(["ZADD", k("joehub:tasks:active"), String(task.createdAt), task.id]);
      await syncSource("joehub:task:bysource:", null, task);
      return true;
    },
    async replaceTask(task) {
      const previous = await readJson(k(`joehub:task:${task.id}`));
      await command(["SET", k(`joehub:task:${task.id}`), JSON.stringify(task)]);
      await syncSource("joehub:task:bysource:", previous, task);
      if (task.status === "Done") {
        await command(["ZREM", k("joehub:tasks:active"), task.id]);
        await command(["ZADD", k("joehub:tasks:done"), String(task.completedAt), task.id]);
        return;
      }
      await command(["ZREM", k("joehub:tasks:done"), task.id]);
      await command(["ZADD", k("joehub:tasks:active"), String(task.createdAt), task.id]);
    },
    async removeTask(id) {
      const previous = await readJson(k(`joehub:task:${id}`));
      await command(["DEL", k(`joehub:task:${id}`)]);
      await syncSource("joehub:task:bysource:", previous, null);
      await command(["ZREM", k("joehub:tasks:active"), id]);
      await command(["ZREM", k("joehub:tasks:done"), id]);
    },
    async purgeDone(now) {
      const cutoff = now - DONE_WINDOW_MS;
      const ids = (await command(["ZRANGEBYSCORE", k("joehub:tasks:done"), "0", String(cutoff - 1)])) || [];
      for (const id of ids) await this.removeTask(id);
    },
    async getTask(id) {
      if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,80}$/.test(id)) return null;
      return readJson(k(`joehub:task:${id}`));
    },
    async readIdem(key) {
      const parsed = await readJson(k(`joehub:task:idem:${key}`));
      if (!parsed) return null;
      if (parsed.status && parsed.body) return { status: parsed.status, body: parsed.body };
      if (parsed.pending && parsed.taskId) {
        const task = await readJson(k(`joehub:task:${parsed.taskId}`));
        if (task) return { status: 201, body: task };
      }
      if (parsed.pending) return null;
      throw new StoreError();
    },
    async writeIdem(key, response) {
      await command(["SET", k(`joehub:task:idem:${key}`), JSON.stringify(response), "EX", "86400"]);
    },
    async noteCreated(key, response) {
      const taskId = response && response.body ? response.body.id : "";
      await command([
        "SET",
        k(`joehub:task:idem:${key}`),
        JSON.stringify({ pending: true, taskId }),
        "EX",
        "86400",
      ]);
    },
    async claimIdem(key) {
      const result = await command(["SET", k(`joehub:task:idem:${key}`), JSON.stringify({ pending: true }), "NX", "EX", "30"]);
      return result === "OK";
    },
    async releasePending(key) {
      const parsed = await readJson(k(`joehub:task:idem:${key}`));
      if (parsed && parsed.pending && !parsed.taskId) await command(["DEL", k(`joehub:task:idem:${key}`)]);
    },
  };

  function financeScore(row) {
    const day = Number(String(row.date || "").replaceAll("-", ""));
    const created = Number(row.createdAt) || 0;
    return String(day * 1_000_000 + (created % 1_000_000));
  }

  function legacyFinance(raw) {
    if (raw == null || raw === "1") return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.transactions)) return parsed;
    } catch {
      return null;
    }
    return null;
  }

  async function ensureAccountSeed() {
    if (!allowSeed) return;
    const flagKey = k("joehub:finance:seeded:v2");
    if ((await command(["GET", flagKey])) != null) return;
    for (const account of SEED_ACCOUNTS) {
      const key = k(`joehub:finance:account:${account.id}`);
      const created = await command(["SET", key, JSON.stringify(account), "NX"]);
      if (created === "OK" || (await command(["GET", key])) != null) {
        await command(["ZADD", k("joehub:finance:accounts:index"), String(account.createdAt), account.id]);
      }
    }
    for (const link of SEED_ACCOUNT_LINKS) {
      const key = k(`joehub:finance:txn:${link.id}`);
      const existing = await readJson(key);
      if (!existing || existing.accountId) continue;
      await command(["SET", key, JSON.stringify({ ...existing, accountId: link.accountId })]);
    }
    await command(["SET", flagKey, "1", "NX"]);
  }

  async function ensureDebtSeed() {
    if (!allowSeed) return;
    const flagKey = k("joehub:finance:seeded:v4");
    if ((await command(["GET", flagKey])) != null) return;
    for (const account of SEED_ACCOUNTS) {
      if (account.type !== "student" && account.type !== "installment") continue;
      const key = k(`joehub:finance:account:${account.id}`);
      const created = await command(["SET", key, JSON.stringify(account), "NX"]);
      if (created === "OK" || (await command(["GET", key])) != null) {
        await command(["ZADD", k("joehub:finance:accounts:index"), String(account.createdAt), account.id]);
      }
    }
    await command(["SET", flagKey, "1", "NX"]);
  }

  /** The live bucket list (removed buckets marked), without the rest of the finance bundle. */
  async function liveCategories() {
    const [storedCaps, storedCategories] = await readMany([k("joehub:finance:caps"), k("joehub:finance:categories")]);
    return normalizeCategories(storedCategories, storedCategories ? null : storedCaps);
  }

  async function listBills() {
    const ids = (await command(["ZRANGEBYSCORE", k("joehub:finance:bills:index"), "0", "9007199254740991"])) || [];
    const bills = [];
    for (const id of ids) {
      const bill = await readJson(k(`joehub:finance:bill:${id}`));
      if (bill) bills.push(bill);
    }
    return bills;
  }

  async function writeRows(before, after) {
    const afterIds = new Set(after.map((row) => row.id));
    for (const row of before) {
      if (afterIds.has(row.id)) continue;
      await command(["DEL", k(`joehub:finance:txn:${row.id}`)]);
      await command(["ZREM", k("joehub:finance:txns"), row.id]);
    }
    const previous = new Map(before.map((row) => [row.id, JSON.stringify(row)]));
    for (const row of after) {
      if (previous.get(row.id) === JSON.stringify(row)) continue;
      await command(["SET", k(`joehub:finance:txn:${row.id}`), JSON.stringify(row)]);
      await command(["ZADD", k("joehub:finance:txns"), financeScore(row), row.id]);
    }
  }

  async function writeBills(before, after) {
    const afterIds = new Set(after.map((bill) => bill.id));
    for (const bill of before) {
      if (afterIds.has(bill.id)) continue;
      await command(["DEL", k(`joehub:finance:bill:${bill.id}`)]);
      await command(["ZREM", k("joehub:finance:bills:index"), bill.id]);
    }
    const previous = new Map(before.map((bill) => [bill.id, JSON.stringify(bill)]));
    for (const bill of after) {
      if (previous.get(bill.id) === JSON.stringify(bill)) continue;
      await command(["SET", k(`joehub:finance:bill:${bill.id}`), JSON.stringify(bill)]);
      await command(["ZADD", k("joehub:finance:bills:index"), String(bill.createdAt || bill.updatedAt || 0), bill.id]);
    }
  }

  async function ensureBillSeed() {
    if (!allowSeed) return;
    const flagKey = k("joehub:finance:seeded:v3");
    if ((await command(["GET", flagKey])) != null) return;
    for (const bill of SEED_BILLS) {
      const key = k(`joehub:finance:bill:${bill.id}`);
      const created = await command(["SET", key, JSON.stringify(bill), "NX"]);
      if (created === "OK" || (await command(["GET", key])) != null) {
        await command(["ZADD", k("joehub:finance:bills:index"), String(bill.createdAt), bill.id]);
      }
    }
    const streamKey = k("joehub:finance:txn:fin-stream");
    const stream = await readJson(streamKey);
    if (stream && !stream.billId) {
      await command(["SET", streamKey, JSON.stringify({
        ...stream,
        source: "bill",
        billId: "bill-stream",
        periodDue: "2026-11-12",
        accountId: stream.accountId || "acct-checking",
        accountMask: stream.accountMask || "3816",
      })]);
    }
    const water = SEED_TRANSACTIONS.find((row) => row.id === "fin-water");
    if (water) {
      const waterKey = k("joehub:finance:txn:fin-water");
      if ((await command(["SET", waterKey, JSON.stringify(water), "NX"])) === "OK") {
        await command(["ZADD", k("joehub:finance:txns"), financeScore(water), water.id]);
      }
    }
    await command(["SET", flagKey, "1", "NX"]);
  }

  async function listTransactions() {
    const ids = (await command(["ZREVRANGE", k("joehub:finance:txns"), "0", "-1"])) || [];
    if (!ids.length) return [];
    const rows = await readMany(ids.map((id) => k(`joehub:finance:txn:${id}`)));
    return rows.filter(Boolean);
  }

  async function ensureFinance() {
    if (!allowSeed) return;
    const flagKey = k("joehub:finance:seeded");
    const raw = await command(["GET", flagKey]);
    if (raw === "1") {
      await ensureAccountSeed();
      await ensureDebtSeed();
      await ensureBillSeed();
      return;
    }
    const legacy = legacyFinance(raw);
    const transactions = legacy ? legacy.transactions : SEED_TRANSACTIONS;
    const caps = legacy && legacy.caps && typeof legacy.caps === "object" ? legacy.caps : defaultCaps();
    const planCents = legacy && Number.isInteger(legacy.planCents) ? legacy.planCents : PLAN_CENTS;
    await command(["SET", k("joehub:finance:caps"), JSON.stringify(caps), "NX"]);
    await command(["SET", k("joehub:finance:categories"), JSON.stringify(publicCategories(categoriesFromCaps(caps))), "NX"]);
    await command(["SET", k("joehub:finance:plan"), JSON.stringify({ cents: planCents }), "NX"]);
    await command(["SET", k("joehub:finance:accounts"), JSON.stringify(legacy && legacy.accounts ? legacy.accounts : ACCOUNTS), "NX"]);
    await command(["SET", k("joehub:finance:goals"), JSON.stringify(legacy && legacy.goals ? legacy.goals : GOALS), "NX"]);
    await command(["SET", k("joehub:finance:snapshots"), JSON.stringify(legacy && legacy.snapshots ? legacy.snapshots : seedSnapshots()), "NX"]);
    for (const row of transactions) {
      await command(["SET", k(`joehub:finance:txn:${row.id}`), JSON.stringify(row), "NX"]);
      await command(["ZADD", k("joehub:finance:txns"), financeScore(row), row.id]);
    }
    if (legacy && legacy.idem && typeof legacy.idem === "object") {
      for (const [idemKey, value] of Object.entries(legacy.idem)) {
        await command(["SET", k(`joehub:finance:txn:idem:${idemKey}`), JSON.stringify(value), "NX", "EX", "86400"]);
      }
    }
    if (legacy) await command(["SET", flagKey, "1"]);
    else await command(["SET", flagKey, "1", "NX"]);
    await ensureAccountSeed();
    await ensureDebtSeed();
    await ensureBillSeed();
  }

  async function listManualAccounts() {
    const ids = (await command(["ZRANGEBYSCORE", k("joehub:finance:accounts:index"), "0", "9007199254740991"])) || [];
    if (!ids.length) return [];
    const accounts = await readMany(ids.map((id) => k(`joehub:finance:account:${id}`)));
    return accounts.filter(Boolean);
  }

  function accountIdOk(id) {
    return /^acct-[A-Za-z0-9._:-]{1,70}$/.test(String(id || ""));
  }

  async function ensureGrocerySeeded() {
    if (!allowSeed) return;
    const flagKey = k("joehub:grocery:seeded");
    const flag = await command(["GET", flagKey]);
    if (flag != null) return;
    for (const sample of SAMPLE_GROCERY) {
      await command(["SET", k(`joehub:grocery:item:${sample.id}`), JSON.stringify(sample), "NX"]);
      await command(["ZADD", k("joehub:grocery:items:unchecked"), String(sample.createdAt), sample.id]);
    }
    await command(["SET", flagKey, "1", "NX"]);
  }

  const grocery = {
    async putItem(item) {
      const result = await command(["SET", k(`joehub:grocery:item:${item.id}`), JSON.stringify(item), "NX"]);
      if (result !== "OK") return false;
      await syncSource("joehub:grocery:item:bysource:", null, item);
      const score = item.checked ? item.checkedAt || item.updatedAt : item.createdAt;
      const index = item.checked ? "joehub:grocery:items:checked" : "joehub:grocery:items:unchecked";
      await command(["ZADD", k(index), String(score), item.id]);
      return true;
    },
    async replaceItem(item) {
      const key = k(`joehub:grocery:item:${item.id}`);
      const previous = await readJson(key);
      if (!previous) return false;
      await command(["SET", key, JSON.stringify(item)]);
      await syncSource("joehub:grocery:item:bysource:", previous, item);
      return true;
    },
    async moveItem(item) {
      const key = k(`joehub:grocery:item:${item.id}`);
      if (!(await readJson(key))) return false;
      await command(["SET", key, JSON.stringify(item)]);
      const unchecked = k("joehub:grocery:items:unchecked");
      const checked = k("joehub:grocery:items:checked");
      if (item.checked) {
        await command(["ZREM", unchecked, item.id]);
        await command(["ZADD", checked, String(item.checkedAt || item.updatedAt), item.id]);
      } else {
        await command(["ZREM", checked, item.id]);
        await command(["ZADD", unchecked, String(item.createdAt), item.id]);
      }
      return true;
    },
    async deleteItem(id) {
      if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,80}$/.test(id)) return false;
      const key = k(`joehub:grocery:item:${id}`);
      const previous = await readJson(key);
      if (!previous) return false;
      await command(["DEL", key]);
      await syncSource("joehub:grocery:item:bysource:", previous, null);
      await command(["ZREM", k("joehub:grocery:items:unchecked"), id]);
      await command(["ZREM", k("joehub:grocery:items:checked"), id]);
      return true;
    },
    async getItem(id) {
      if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,80}$/.test(id)) return null;
      return readJson(k(`joehub:grocery:item:${id}`));
    },
    async list() {
      const unchecked = (await command(["ZRANGEBYSCORE", k("joehub:grocery:items:unchecked"), "0", "9007199254740991"])) || [];
      const checked = (await command(["ZRANGEBYSCORE", k("joehub:grocery:items:checked"), "0", "9007199254740991"])) || [];
      const rows = [];
      for (const id of [...unchecked, ...checked]) {
        const item = await readJson(k(`joehub:grocery:item:${id}`));
        if (item) rows.push(item);
      }
      return rows;
    },
    async readIdem(key) {
      const parsed = await readJson(k(`joehub:grocery:item:idem:${key}`));
      if (!parsed) return null;
      if (parsed.status && parsed.body) return { status: parsed.status, body: parsed.body };
      if (parsed.pending && parsed.itemId) {
        const item = await readJson(k(`joehub:grocery:item:${parsed.itemId}`));
        if (item) return { status: 201, body: item };
      }
      if (parsed.pending) return null;
      throw new StoreError();
    },
    async writeIdem(key, response) {
      await command(["SET", k(`joehub:grocery:item:idem:${key}`), JSON.stringify(response), "EX", "86400"]);
    },
    async noteCreated(key, response) {
      const itemId = response && response.body ? response.body.id : "";
      await command([
        "SET",
        k(`joehub:grocery:item:idem:${key}`),
        JSON.stringify({ pending: true, itemId }),
        "EX",
        "86400",
      ]);
    },
    async claimIdem(key) {
      const result = await command(["SET", k(`joehub:grocery:item:idem:${key}`), JSON.stringify({ pending: true }), "NX", "EX", "30"]);
      return result === "OK";
    },
    async releasePending(key) {
      const parsed = await readJson(k(`joehub:grocery:item:idem:${key}`));
      if (parsed && parsed.pending && !parsed.itemId) await command(["DEL", k(`joehub:grocery:item:idem:${key}`)]);
    },
  };

  return {
    async getSession(id, now) {
      const session = await readJson(k(`joehub:sess:${id}`));
      if (!session) return null;
      if (session.revoked || now >= session.expiresAt) return null;
      const cut = await command(["GET", k(`joehub:cut:${session.owner}`)]);
      if (cut != null && session.createdAt <= Number(cut)) return null;
      return session;
    },
    async putSession(session, now) {
      const life = ttlSeconds(session.expiresAt, now);
      const device = {
        id: session.deviceId,
        label: session.label || "device",
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        sessionId: session.id,
        revoked: !!session.revoked,
        owner: session.owner,
      };
      await command(["SET", k(`joehub:sess:${session.id}`), JSON.stringify(session), "EX", String(life)]);
      await command(["SET", k(`joehub:device:${device.id}`), JSON.stringify(device), "EX", String(life)]);
      await command(["SADD", k(`joehub:devices:${session.owner}`), device.id]);
    },
    async revokeSession(id, now) {
      const session = await readJson(k(`joehub:sess:${id}`));
      if (!session) return;
      session.revoked = true;
      const life = ttlSeconds(session.expiresAt, now);
      await command(["SET", k(`joehub:sess:${id}`), JSON.stringify(session), "EX", String(life)]);
      const device = await readJson(k(`joehub:device:${session.deviceId}`));
      if (device) {
        device.revoked = true;
        await command(["SET", k(`joehub:device:${device.id}`), JSON.stringify(device), "EX", String(life)]);
      }
    },
    async revokeAll(owner, now) {
      await command(["SET", k(`joehub:cut:${owner}`), String(now), "EX", String(14 * 24 * 60 * 60)]);
    },
    async listDevices(owner, now) {
      const ids = (await command(["SMEMBERS", k(`joehub:devices:${owner}`)])) || [];
      const cut = await command(["GET", k(`joehub:cut:${owner}`)]);
      const rows = [];
      for (const id of ids) {
        const device = await readJson(k(`joehub:device:${id}`));
        if (!device) continue;
        if (cut != null && device.createdAt <= Number(cut)) device.revoked = true;
        if (now >= device.expiresAt) device.revoked = true;
        rows.push(device);
      }
      return rows;
    },
    async revokeDevice(deviceId, now) {
      const device = await readJson(k(`joehub:device:${deviceId}`));
      if (!device) return false;
      await this.revokeSession(device.sessionId, now);
      return true;
    },
    async putTxn(txn, now) {
      const key = txnStorageKey(txn.state, txn.binding);
      if (!key) return;
      const life = ttlSeconds(txn.createdAt + 10 * 60 * 1000, now);
      await command(["SET", key, JSON.stringify(txn), "EX", String(life)]);
    },
    async getTxn(state, binding) {
      const key = txnStorageKey(state, binding);
      if (!key) return null;
      return readJson(key);
    },
    async takeTxn(state, binding) {
      const key = txnStorageKey(state, binding);
      if (!key) return null;
      const raw = await command(["GETDEL", key]);
      if (raw == null) return null;
      try {
        const txn = JSON.parse(raw);
        if (!txn || txn.binding !== binding) return null;
        return txn;
      } catch {
        throw new StoreError();
      }
    },
    async hit(bucket, key, limit, windowMs, now) {
      const windowId = Math.floor(now / windowMs);
      const name = k(`joehub:rl:${bucket}:${key}:${windowId}`);
      const count = Number(await command(["INCR", name]));
      if (count === 1) await command(["EXPIRE", name, String(Math.ceil(windowMs / 1000) + 1)]);
      return count <= limit;
    },
    async listUnfinishedTasks(now) {
      await ensureSeeded(now);
      const ids = (await command(["ZREVRANGE", k("joehub:tasks:active"), "0", "-1"])) || [];
      const doneIds = (await command(["ZREVRANGE", k("joehub:tasks:done"), "0", "-1"])) || [];
      const open = [];
      for (const id of ids) {
        const task = await readJson(k(`joehub:task:${id}`));
        if (task && task.status !== "Done") open.push(task);
      }
      const done = [];
      for (const id of doneIds) {
        const task = await readJson(k(`joehub:task:${id}`));
        if (task && task.status === "Done") done.push(task);
      }
      return [...unfinishedNewestFirst(open), ...recentCompletedNewestFirst(done, now)];
    },
    async searchTasks(query, now) {
      await ensureSeeded(now);
      const activeIds = (await command(["ZREVRANGE", k("joehub:tasks:active"), "0", "-1"])) || [];
      const doneIds = (await command(["ZREVRANGE", k("joehub:tasks:done"), "0", "-1"])) || [];
      const unfinished = [];
      for (const id of activeIds) {
        const task = await readJson(k(`joehub:task:${id}`));
        if (task && task.status !== "Done") unfinished.push(task);
      }
      const done = [];
      for (const id of doneIds) {
        const task = await readJson(k(`joehub:task:${id}`));
        if (task && task.status === "Done") done.push(task);
      }
      done.sort((left, right) => (right.completedAt || 0) - (left.completedAt || 0));
      return combineSearch(unfinished, done, query);
    },
    async createTask(raw, idemKey, now, scope) {
      await ensureSeeded();
      const source = readOptionalSourceId(raw || {});
      if (source.ok && source.sourceId) {
        const existingId = await idForSource("joehub:task:bysource:", source.sourceId);
        if (existingId) {
          const existing = await tasks.getTask(existingId);
          if (existing) return performPatch(tasks, existingId, raw, now);
        }
      }
      return performCreate(tasks, raw, idemKey, now, undefined, scope || "");
    },
    async getTask(id) {
      await ensureSeeded();
      return tasks.getTask(id);
    },
    async patchTask(id, raw, now) {
      await ensureSeeded();
      return performPatch(tasks, id, raw, now);
    },
    async completeTask(id, now) {
      return performComplete(tasks, id, now);
    },
    async reopenTask(id, now) {
      return performReopen(tasks, id, now);
    },
    async deleteTask(id) {
      await ensureSeeded();
      return performDelete(tasks, id);
    },
    async listLists() {
      await ensureSeeded();
      const ids = (await command(["ZRANGE", k("joehub:lists"), "0", "-1"])) || [];
      const active = (await command(["ZRANGE", k("joehub:tasks:active"), "0", "-1"])) || [];
      const done = (await command(["ZRANGE", k("joehub:tasks:done"), "0", "-1"])) || [];
      const tally = new Map();
      for (const taskId of [...active, ...done]) {
        const task = await readJson(k(`joehub:task:${taskId}`));
        if (task && task.project) tally.set(task.project, (tally.get(task.project) || 0) + 1);
      }
      const rows = [];
      for (const id of ids) {
        const list = await readJson(k(`joehub:list:${id}`));
        if (list) rows.push({ ...list, count: tally.get(id) || 0 });
      }
      return rows;
    },
    async createList(raw, now) {
      const parsed = validateListCreate(raw);
      if (!parsed.ok) return { status: 400, body: { detail: parsed.detail } };
      const existing = await this.listLists();
      if (existing.some((list) => list.name.trim().toLowerCase() === parsed.name.toLowerCase())) {
        return { status: 409, body: { detail: "That list already exists." } };
      }
      const id = crypto.randomUUID();
      const list = { id, name: parsed.name, color: parsed.color, createdAt: now, updatedAt: now };
      await command(["SET", k(`joehub:list:${id}`), JSON.stringify(list)]);
      await command(["ZADD", k("joehub:lists"), String(list.createdAt), id]);
      return { status: 201, body: { ...list, count: 0 } };
    },
    async patchList(id, raw, now) {
      if (!/^[A-Za-z0-9-]{1,80}$/.test(String(id || ""))) return { status: 404, body: { detail: "That list is no longer here." } };
      const existing = await readJson(k(`joehub:list:${id}`));
      if (!existing) return { status: 404, body: { detail: "That list is no longer here." } };
      const parsed = validateListPatch(raw);
      if (!parsed.ok) return { status: 400, body: { detail: parsed.detail } };
      if (parsed.patch.name) {
        const all = await this.listLists();
        if (all.some((list) => list.id !== id && list.name.trim().toLowerCase() === parsed.patch.name.toLowerCase())) {
          return { status: 409, body: { detail: "That list already exists." } };
        }
      }
      const next = { ...existing, ...parsed.patch, createdAt: existing.createdAt, updatedAt: now };
      await command(["SET", k(`joehub:list:${id}`), JSON.stringify(next)]);
      const tally = (await this.listLists()).find((list) => list.id === id);
      return { status: 200, body: { ...next, count: tally ? tally.count : 0 } };
    },
    async deleteList(id) {
      if (!/^[A-Za-z0-9-]{1,80}$/.test(String(id || ""))) return { status: 404, body: { detail: "That list is no longer here." } };
      const existing = await readJson(k(`joehub:list:${id}`));
      if (!existing) return { status: 404, body: { detail: "That list is no longer here." } };
      const active = (await command(["ZRANGE", k("joehub:tasks:active"), "0", "-1"])) || [];
      const done = (await command(["ZRANGE", k("joehub:tasks:done"), "0", "-1"])) || [];
      let moved = 0;
      for (const taskId of [...active, ...done]) {
        const task = await readJson(k(`joehub:task:${taskId}`));
        if (!task || task.project !== id) continue;
        const next = { ...task, project: null };
        next.createdAt = task.createdAt;
        next.updatedAt = task.updatedAt;
        await command(["SET", k(`joehub:task:${taskId}`), JSON.stringify(next)]);
        moved += 1;
      }
      await command(["DEL", k(`joehub:list:${id}`)]);
      await command(["ZREM", k("joehub:lists"), id]);
      return { status: 200, body: { deleted: true, id, moved } };
    },
    async listGrocery() {
      await ensureGrocerySeeded();
      return grocery.list();
    },
    async createGrocery(raw, idemKey, now, scope) {
      await ensureGrocerySeeded();
      const source = readOptionalSourceId(raw || {});
      if (source.ok && source.sourceId) {
        const existingId = await idForSource("joehub:grocery:item:bysource:", source.sourceId);
        if (existingId) {
          const existing = await grocery.getItem(existingId);
          if (existing) return performGroceryPatch(grocery, existingId, raw, now);
        }
      }
      return performGroceryCreate(grocery, raw, idemKey, now, undefined, scope || "");
    },
    async getGrocery(id) {
      await ensureGrocerySeeded();
      return grocery.getItem(id);
    },
    async patchGrocery(id, raw, now) {
      await ensureGrocerySeeded();
      return performGroceryPatch(grocery, id, raw, now);
    },
    async deleteGrocery(id) {
      await ensureGrocerySeeded();
      return performGroceryDelete(grocery, id);
    },
    async checkGrocery(id, now) {
      await ensureGrocerySeeded();
      return performGroceryCheck(grocery, id, now, true);
    },
    async uncheckGrocery(id, now) {
      await ensureGrocerySeeded();
      return performGroceryCheck(grocery, id, now, false);
    },
    async clearGrocery() {
      await ensureGrocerySeeded();
      return performGroceryClear(grocery);
    },
    async financeRows() {
      return (await this.financeBundle()).transactions;
    },
    async financeBundle() {
      await ensureFinance();
      const [storedCaps, storedCategories, plan, snapshot, accounts, goals, balanceFirst, accountGroups] = await readMany([
        k("joehub:finance:caps"),
        k("joehub:finance:categories"),
        k("joehub:finance:plan"),
        k("joehub:finance:snapshots"),
        k("joehub:finance:accounts"),
        k("joehub:finance:goals"),
        k("joehub:finance:balance-first"),
        k("joehub:finance:account-groups"),
      ]);
      const manualAccounts = await listManualAccounts();
      const categories = normalizeCategories(storedCategories, storedCategories ? null : storedCaps);
      const caps = storedCaps && typeof storedCaps === "object" && !Array.isArray(storedCaps) ? storedCaps : defaultCaps(categories);
      if ((!storedCaps && !storedCategories) || !plan || !Number.isInteger(plan.cents) || !snapshot || !accounts || !Array.isArray(goals)) throw new StoreError();
      const transactions = await listTransactions();
      return { transactions, caps, categories, planCents: plan.cents, budgetsSaved: plan.budgetsSaved === true, snapshot, accounts, goals, manualAccounts, accountGroups, ...(balanceFirst ? { balanceFirst } : {}) };
    },
    async financeOverview(now, week, range, clock = Date.now()) {
      const state = await this.financeBundle();
      const counted = groupedAccounts(state.manualAccounts, state.accountGroups).accounts;
      const rolled = counted.length ? rollUpAccounts(counted) : null;
      const netWorthCents = rolled ? rolled.netWorthCents : state.snapshot.netWorthCents;
      const result = overview(state.transactions, now, week, range, state.caps, {
        planCents: state.planCents,
        snapshot: state.snapshot,
        categories: state.categories,
        budgetsSaved: state.budgetsSaved,
        netWorthCents,
      });
      // Daily balance snapshot (FM): one key per America/Detroit day, and the first day's date, which rides along
      // in the bundle's MGET. A read is then one MGET of only the days the range needs. Only today's key is written.
      const first = typeof state.balanceFirst === "string" && /^\d{4}-\d{2}-\d{2}$/.test(state.balanceFirst) ? state.balanceFirst : "";
      return withHeadline(result, {
        txns: state.transactions,
        now,
        range,
        categories: state.categories,
        accounts: counted,
        netWorthCents,
        clock,
        readHistory: async ({ start, end }) => {
          if (!first || first > end) return [];
          const from = start && start > first ? start : first;
          const days = [];
          if (from !== first) days.push(first);
          for (let day = from; day <= end; day = addDays(day, 1)) days.push(day);
          return (await readMany(days.map((day) => k(`joehub:finance:balance:${day}`)))).filter(Boolean);
        },
        writeOnce: async (row) => {
          await command(["SET", k(`joehub:finance:balance:${row.date}`), JSON.stringify(row)]);
          if (!first || row.date < first) await command(["SET", k("joehub:finance:balance-first"), JSON.stringify(row.date)]);
        },
      });
    },
    async financeCategory(now, week, category, period) {
      const state = await this.financeBundle();
      return categoryView(state.transactions, now, week, category, state.caps, state.categories, period);
    },
    async financeCategories(now, period, week = "") {
      const state = await this.financeBundle();
      return categoriesSnapshot(state.transactions, now, period, state.caps, state.categories, state.budgetsSaved, week);
    },
    async financeCompare(now, period, anchor = "") {
      const state = await this.financeBundle();
      return comparePeriods(state.transactions, now, period, anchor, state.caps, state.categories, state.budgetsSaved);
    },
    async financeSpendingMonth(now, month = "") {
      const state = await this.financeBundle();
      return spendingMonth(state.transactions, now, state.caps, state.categories, state.budgetsSaved, state.planCents, month);
    },
    async financeSaveCaps(body, idemKey) {
      const state = await this.financeBundle();
      if (idemKey) {
        const prior = await readJson(k(`joehub:finance:txn:idem:${idemKey}`));
        if (prior) return prior;
      }
      const parsed = parseCaps(body && body.caps, state.caps, state.categories);
      if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
      const categories = categoriesFromCaps(parsed.caps, state.categories);
      const result = { status: 200, body: { caps: parsed.caps, envelopeCents: envelopeTotal(categories), categories: publicCategories(categories) } };
      await command(["SET", k("joehub:finance:caps"), JSON.stringify(parsed.caps)]);
      await command(["SET", k("joehub:finance:categories"), JSON.stringify(publicCategories(categories))]);
      if (idemKey) await command(["SET", k(`joehub:finance:txn:idem:${idemKey}`), JSON.stringify(result), "EX", "86400"]);
      return result;
    },
    async financeSaveBudgets(body, idemKey) {
      const state = await this.financeBundle();
      if (idemKey) {
        const prior = await readJson(k(`joehub:finance:budget:idem:${idemKey}`));
        if (prior) return prior;
      }
      const parsed = parseMonthlyBudgets(body && body.budgets, state.categories);
      if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
      const categories = applyMonthlyBudgets(state.categories, parsed.budgets);
      const plan = await readJson(k("joehub:finance:plan"));
      const result = { status: 200, body: { saved: true, categories: publicCategories(categories) } };
      await command(["SET", k("joehub:finance:categories"), JSON.stringify(publicCategories(categories))]);
      await command(["SET", k("joehub:finance:plan"), JSON.stringify({ ...(plan || {}), cents: state.planCents, budgetsSaved: true })]);
      if (idemKey) await command(["SET", k(`joehub:finance:budget:idem:${idemKey}`), JSON.stringify(result), "EX", "86400"]);
      return result;
    },
    // FW Edit plan: every value is checked before anything is written, so a bad save changes nothing.
    async financeSavePlan(body, idemKey) {
      const state = await this.financeBundle();
      if (idemKey) {
        const prior = await readJson(k(`joehub:finance:plan:idem:${idemKey}`));
        if (prior) return prior;
      }
      const result = applyPlanSave(state.categories, state.goals, body);
      if (result.status !== 200) return { status: result.status, body: result.body };
      const plan = await readJson(k("joehub:finance:plan"));
      const stored = { status: 200, body: result.body };
      // One MSET, so budgets, goal amounts and the saved flag land together or not at all.
      await command([
        "MSET",
        k("joehub:finance:categories"),
        JSON.stringify(publicCategories(result.categories)),
        k("joehub:finance:goals"),
        JSON.stringify(result.goals),
        k("joehub:finance:plan"),
        JSON.stringify({ ...(plan || {}), cents: state.planCents, budgetsSaved: true }),
      ]);
      if (idemKey) await command(["SET", k(`joehub:finance:plan:idem:${idemKey}`), JSON.stringify(stored), "EX", "86400"]);
      return stored;
    },
    async financeBuckets(now = Date.now()) {
      const state = await this.financeBundle();
      return bucketsSnapshot(state.categories, state.transactions, now, state.caps);
    },
    async financeCreateCategory(body, key = "") {
      const state = await this.financeBundle();
      if (key) {
        const prior = await readJson(k(`joehub:finance:category:idem:${key}`));
        if (prior) return prior;
      }
      const result = createBucket(state.categories, body);
      const stored = { status: result.status, body: result.body };
      if (result.status === 201) {
        await command(["SET", k("joehub:finance:categories"), JSON.stringify(publicCategories(result.categories))]);
        if (key) await command(["SET", k(`joehub:finance:category:idem:${key}`), JSON.stringify(stored), "EX", "86400"]);
      }
      return stored;
    },
    async financePatchCategory(slug, body) {
      const state = await this.financeBundle();
      const result = patchBucket(state.categories, slug, body);
      if (result.status === 200) {
        await command(["SET", k("joehub:finance:categories"), JSON.stringify(publicCategories(result.categories))]);
      }
      return { status: result.status, body: result.body };
    },
    async financeDeleteCategory(slug) {
      const state = await this.financeBundle();
      const result = removeBucket(state.categories, slug, state.transactions, state.caps);
      if (result.status !== 200) return { status: result.status, body: result.body };
      // Upstash writes are not grouped. Move the transactions first and mark the bucket
      // removed last, so a failure partway leaves the bucket live and a retry finishes it.
      const prior = new Map(state.transactions.map((row) => [row.id, row]));
      for (const row of result.transactions) {
        if (prior.get(row.id) !== row) await command(["SET", k(`joehub:finance:txn:${row.id}`), JSON.stringify(row)]);
      }
      await command(["SET", k("joehub:finance:categories"), JSON.stringify(publicCategories(result.categories))]);
      await command(["SET", k("joehub:finance:caps"), JSON.stringify(result.caps)]);
      return { status: result.status, body: result.body };
    },
    async financeAccounts(now = Date.now(), options = {}) {
      await ensureFinance();
      const manualAccounts = mergeDebtTerms(await listManualAccounts(), await readJson(k("joehub:finance:debt-terms")));
      const legacy = (await readJson(k("joehub:finance:accounts"))) || ACCOUNTS;
      const view = groupedAccounts(manualAccounts, await readJson(k("joehub:finance:account-groups")));
      return accountsSnapshot(view.accounts, legacy, now, { ...options, accountGroups: view.groups });
    },
    async financeSaveAccountGroups(body, now = Date.now()) {
      await ensureFinance();
      const parsed = parseGroups(body, await listManualAccounts(), now, await readJson(k("joehub:finance:account-groups")));
      if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
      await command(["SET", k("joehub:finance:account-groups"), JSON.stringify(parsed.groups)]);
      return { status: 200, body: { accountGroups: parsed.groups } };
    },
    async financeAccount(id, now = Date.now()) {
      await ensureFinance();
      if (!accountIdOk(id)) return { status: 404, body: { detail: "That account is not here." } };
      const stored = await readJson(k(`joehub:finance:account:${id}`));
      const account = stored ? mergeDebtTerms([stored], await readJson(k("joehub:finance:debt-terms")))[0] : null;
      return account ? { status: 200, body: presentAccount(account, now) } : { status: 404, body: { detail: "That account is not here." } };
    },
    async financeCreateAccount(body, now = Date.now(), key = "") {
      await ensureFinance();
      if (key) {
        const prior = await readJson(k(`joehub:finance:account:idem:${key}`));
        if (prior) return prior;
      }
      const existing = await listManualAccounts();
      const seq = existing.filter((account) => String(account.id).startsWith("acct-") && String(account.id).includes("-")).length + 1;
      const result = createAccount(existing, body, now, seq);
      if (result.status === 201) {
        await command(["SET", k(`joehub:finance:account:${result.account.id}`), JSON.stringify(result.account)]);
        await command(["ZADD", k("joehub:finance:accounts:index"), String(result.account.createdAt), result.account.id]);
      }
      const stored = { status: result.status, body: result.body };
      if (key && result.status === 201) await command(["SET", k(`joehub:finance:account:idem:${key}`), JSON.stringify(stored), "EX", "86400"]);
      return stored;
    },
    async financePatchAccount(id, body, now = Date.now()) {
      await ensureFinance();
      const existing = await listManualAccounts();
      const result = patchAccount(existing, id, body, now);
      if (result.status === 200) await command(["SET", k(`joehub:finance:account:${id}`), JSON.stringify(result.account)]);
      return { status: result.status, body: result.body };
    },
    async financeDebts(now = Date.now()) {
      await ensureFinance();
      const accounts = mergeDebtTerms(await listManualAccounts(), await readJson(k("joehub:finance:debt-terms")));
      return debtsSnapshot(groupedAccounts(accounts, await readJson(k("joehub:finance:account-groups"))).accounts, now);
    },
    async financeDebt(id, now = Date.now()) {
      await ensureFinance();
      const debt = debtById(mergeDebtTerms(await listManualAccounts(), await readJson(k("joehub:finance:debt-terms"))), id, now);
      return debt ? { status: 200, body: debt } : { status: 404, body: { detail: "That debt is not here." } };
    },
    async financePatchDebtTerms(id, body, now = Date.now()) {
      await ensureFinance();
      const stored = accountIdOk(id) ? await readJson(k(`joehub:finance:account:${id}`)) : null;
      const saved = await readJson(k("joehub:finance:debt-terms"));
      const result = patchDebtTerms(stored ? [stored] : [], saved, id, body, now);
      if (result.status !== 200) return result;
      await command(["SET", k("joehub:finance:debt-terms"), JSON.stringify(result.terms)]);
      return { status: 200, body: presentAccount(result.account, now) };
    },
    async financeDeleteAccount(id, moveTo = "", now = Date.now()) {
      await ensureFinance();
      const account = accountIdOk(id) ? await readJson(k(`joehub:finance:account:${id}`)) : null;
      const target = moveTo && moveTo !== id && accountIdOk(moveTo) ? await readJson(k(`joehub:finance:account:${moveTo}`)) : null;
      const rows = await this.financeRows();
      const result = removeAccount([account, target].filter(Boolean), id, rows, moveTo);
      if (result.status !== 200) return { status: result.status, body: result.body };
      const bills = await listBills();
      const income = (await readJson(k("joehub:finance:income"))) || null;
      const moved = moveAccountRefs({ rows, bills, income: income || [] }, id, result.target, now);
      if (moved.rows !== rows) await writeRows(rows, moved.rows);
      if (income && moved.income !== income) await command(["SET", k("joehub:finance:income"), JSON.stringify(moved.income)]);
      await command(["DEL", k(`joehub:finance:account:${id}`)]);
      await command(["ZREM", k("joehub:finance:accounts:index"), id]);
      const savedTerms = await readJson(k("joehub:finance:debt-terms"));
      const droppedTerms = dropTerms(savedTerms, id);
      if (droppedTerms !== savedTerms) await command(["SET", k("joehub:finance:debt-terms"), JSON.stringify(droppedTerms)]);
      const unlinked = unlinkOwed(moved.bills, id);
      if (unlinked !== bills) await writeBills(bills, unlinked);
      const savedGone = await readJson(k("joehub:finance:accounts:gone"));
      const gone = forgetAccount(savedGone, id, result.target, result.ledger);
      if (gone !== savedGone) await command(["SET", k("joehub:finance:accounts:gone"), JSON.stringify(gone)]);
      return { status: result.status, body: result.body };
    },
    async financeBills(now = Date.now()) {
      await ensureFinance();
      const accounts = await listManualAccounts();
      let bills = await listBills();
      const projected = projectBills(bills, now);
      if (projected.changed) {
        await writeBills(bills, projected.bills);
        bills = projected.bills;
      }
      return billsSnapshot(bills, await listTransactions(), accounts, now);
    },
    async financeBill(id, now = Date.now()) {
      const view = await this.financeBills(now);
      const bill = view.bills.find((item) => item.id === id);
      return bill ? { status: 200, body: bill } : { status: 404, body: { detail: "That bill is not here." } };
    },
    async financeCreateBill(body, now = Date.now(), key = "") {
      await ensureFinance();
      if (key) {
        const prior = await readJson(k(`joehub:finance:bill:idem:${key}`));
        if (prior) return prior;
      }
      const accounts = await listManualAccounts();
      const existing = await listBills();
      const categories = await liveCategories();
      const seq = existing.filter((bill) => String(bill.id).startsWith("bill-") && String(bill.id).includes("-")).length + 1;
      const result = createBill(existing, accounts, body, now, seq, categories);
      if (result.status === 201) await writeBills(existing, result.bills);
      const stored = { status: result.status, body: result.body };
      if (key && result.status === 201) await command(["SET", k(`joehub:finance:bill:idem:${key}`), JSON.stringify(stored), "EX", "86400"]);
      return stored;
    },
    async financePatchBill(id, body, now = Date.now()) {
      await ensureFinance();
      const accounts = await listManualAccounts();
      const existing = await listBills();
      const rows = await this.financeRows();
      const toggling = body && typeof body.paid === "boolean" && body.name == null && body.amountCents == null && body.dueDate == null;
      const categories = toggling ? null : await liveCategories();
      const result = toggling ? setBillPaid(existing, rows, accounts, id, body.paid, now) : patchBill(existing, rows, accounts, id, body, now, categories);
      if (result.bills) await writeBills(existing, result.bills);
      if (result.rows) await writeRows(rows, result.rows);
      if (result.owed) await command(["SET", k(`joehub:finance:account:${result.owed.id}`), JSON.stringify(result.owed)]);
      return { status: result.status, body: result.body };
    },
    async financeDeleteBill(id) {
      await ensureFinance();
      const existing = await listBills();
      const result = deleteBill(existing, id);
      if (result.status === 200) await writeBills(existing, result.bills);
      return { status: result.status, body: result.body };
    },
    // FG-2: recurring income is one JSON list at joehub:finance:income (no index, no seed).
    async financeIncome(now = Date.now()) {
      await ensureFinance();
      return incomeSnapshot(await readJson(k("joehub:finance:income")), await listManualAccounts(), now);
    },
    // Investments (VA-VD): one JSON blob at joehub:finance:investments. Archer's ingest replaces it whole.
    async financeInvestments(now = Date.now()) {
      await ensureFinance();
      return investmentsSnapshot(await readJson(k("joehub:finance:investments")), await listManualAccounts(), now, { seed: allowSeed });
    },
    async financeSaveInvestments(snapshot) {
      await command(["SET", k("joehub:finance:investments"), JSON.stringify(snapshot)]);
      return { status: 200, body: { saved: true } };
    },
    // JC/JD: jobs are one JSON list at joehub:jobs:list (no index, no seed), like recurring income.
    async listJobs() {
      return jobsSnapshot(await readJson(k("joehub:jobs:list")));
    },
    async createJob(body, now = Date.now()) {
      const existing = (await readJson(k("joehub:jobs:list"))) || [];
      const result = createJob(existing, body, now);
      if (result.status === 201) await command(["SET", k("joehub:jobs:list"), JSON.stringify(result.jobs)]);
      return { status: result.status, body: result.body };
    },
    async patchJob(id, body, now = Date.now()) {
      const existing = (await readJson(k("joehub:jobs:list"))) || [];
      const result = patchJob(existing, id, body, now);
      if (result.status === 200 && !result.unchanged) await command(["SET", k("joehub:jobs:list"), JSON.stringify(result.jobs)]);
      return { status: result.status, body: result.body };
    },
    async ingestRoles(drafts, source, now = Date.now()) {
      const existing = (await readJson(k("joehub:jobs:list"))) || [];
      const result = addFoundRoles(existing, drafts, source, now);
      if (result.added.length) await command(["SET", k("joehub:jobs:list"), JSON.stringify(result.jobs)]);
      return { status: 200, body: { added: result.added.length, duplicates: result.duplicates } };
    },
    async deleteJob(id) {
      const existing = (await readJson(k("joehub:jobs:list"))) || [];
      const result = deleteJob(existing, id);
      if (result.status === 200) await command(["SET", k("joehub:jobs:list"), JSON.stringify(result.jobs)]);
      return { status: result.status, body: result.body };
    },
    // LB: journal entries are one JSON list at joehub:journal:entries (no index, no seed), like jobs.
    async listJournalEntries() {
      return journalSnapshot(await readJson(k("joehub:journal:entries")));
    },
    async createJournalEntry(body, now = Date.now(), author = "Joe") {
      const existing = (await readJson(k("joehub:journal:entries"))) || [];
      const result = createEntry(existing, body, now, author);
      if (result.status === 201) await command(["SET", k("joehub:journal:entries"), JSON.stringify(result.entries)]);
      return { status: result.status, body: result.body };
    },
    async patchJournalEntry(id, body, now = Date.now()) {
      const existing = (await readJson(k("joehub:journal:entries"))) || [];
      const result = patchEntry(existing, id, body, now);
      if (result.status === 200) await command(["SET", k("joehub:journal:entries"), JSON.stringify(result.entries)]);
      return { status: result.status, body: result.body };
    },
    async deleteJournalEntry(id) {
      const existing = (await readJson(k("joehub:journal:entries"))) || [];
      const result = deleteEntry(existing, id);
      if (result.status === 200) await command(["SET", k("joehub:journal:entries"), JSON.stringify(result.entries)]);
      return { status: result.status, body: result.body };
    },
    async financeCreateIncome(body, now = Date.now()) {
      await ensureFinance();
      const existing = (await readJson(k("joehub:finance:income"))) || [];
      const result = createIncome(existing, await listManualAccounts(), body, now, existing.length + 1);
      if (result.status === 201) await command(["SET", k("joehub:finance:income"), JSON.stringify(result.income)]);
      return { status: result.status, body: result.body };
    },
    async financePatchIncome(id, body, now = Date.now()) {
      await ensureFinance();
      const existing = (await readJson(k("joehub:finance:income"))) || [];
      const result = patchIncome(existing, await listManualAccounts(), id, body, now);
      if (result.status === 200) {
        // AC/SD: rebase the set-asides that follow it first, like a delete.
        const saved = (await readJson(k("joehub:finance:set-asides"))) || [];
        const rebased = rebaseForIncomeEdit(saved, existing.find((item) => item.id === id), result.income.find((item) => item.id === id), now);
        if (rebased !== saved) await command(["SET", k("joehub:finance:set-asides"), JSON.stringify(rebased)]);
        await command(["SET", k("joehub:finance:income"), JSON.stringify(result.income)]);
      }
      return { status: result.status, body: result.body };
    },
    async financeDeleteIncome(id, now = Date.now()) {
      await ensureFinance();
      const existing = (await readJson(k("joehub:finance:income"))) || [];
      const result = deleteIncome(existing, id);
      if (result.status === 200) {
        // AC/SD: freeze the set-asides that followed it first, so a failure in between never leaves them growing on nothing.
        const saved = (await readJson(k("joehub:finance:set-asides"))) || [];
        const frozen = freezeForIncome(saved, existing.find((item) => item.id === id), now);
        if (frozen !== saved) await command(["SET", k("joehub:finance:set-asides"), JSON.stringify(frozen)]);
        await command(["SET", k("joehub:finance:income"), JSON.stringify(result.income)]);
      }
      return { status: result.status, body: result.body };
    },
    // AC/SD: set-asides are one JSON list at joehub:finance:set-asides (no index, no seed).
    async financeSetAsideRows() {
      await ensureFinance();
      return { setAsides: (await readJson(k("joehub:finance:set-asides"))) || [], income: (await readJson(k("joehub:finance:income"))) || [] };
    },
    async financeCreateSetAside(body, now = Date.now()) {
      await ensureFinance();
      const existing = (await readJson(k("joehub:finance:set-asides"))) || [];
      const result = createSetAside(existing, (await readJson(k("joehub:finance:income"))) || [], body, now, existing.length + 1);
      if (result.status === 201) await command(["SET", k("joehub:finance:set-asides"), JSON.stringify(result.setAsides)]);
      return { status: result.status, body: result.body };
    },
    async financePatchSetAside(id, body, now = Date.now()) {
      await ensureFinance();
      const result = patchSetAside((await readJson(k("joehub:finance:set-asides"))) || [], (await readJson(k("joehub:finance:income"))) || [], id, body, now);
      if (result.status === 200) await command(["SET", k("joehub:finance:set-asides"), JSON.stringify(result.setAsides)]);
      return { status: result.status, body: result.body };
    },
    async financeDeleteSetAside(id) {
      await ensureFinance();
      const result = deleteSetAside((await readJson(k("joehub:finance:set-asides"))) || [], id);
      if (result.status === 200) await command(["SET", k("joehub:finance:set-asides"), JSON.stringify(result.setAsides)]);
      return { status: result.status, body: result.body };
    },
    async financeLedgerTransactions(items, now = Date.now()) {
      const state = await this.financeBundle();
      const routed = routeGoneTransactions(items, await readJson(k("joehub:finance:accounts:gone")));
      const result = saveLedgerTransactions(state.transactions, routed, state.manualAccounts, state.categories, now);
      if (!result.ok) return { status: 400, body: { fields: result.fields } };
      await writeRows(state.transactions, result.rows);
      const before = new Map(state.transactions.map((row) => [row.id, row]));
      for (const row of result.rows) {
        const prior = before.get(row.id) || null;
        if (row.sourceId && (!prior || prior.sourceId !== row.sourceId)) await syncSource("joehub:finance:txn:bysource:", prior, row);
      }
      return { status: 200, body: result.counts };
    },
    async financeLedgerBalances(items, now = Date.now()) {
      await ensureFinance();
      const existing = await listManualAccounts();
      const result = saveLedgerAccounts(existing, skipGoneBalances(items, await readJson(k("joehub:finance:accounts:gone"))), now);
      const previous = new Map(existing.map((account) => [account.id, JSON.stringify(account)]));
      for (const account of result.accounts) {
        if (previous.get(account.id) === JSON.stringify(account)) continue;
        await command(["SET", k(`joehub:finance:account:${account.id}`), JSON.stringify(account)]);
        if (!previous.has(account.id)) await command(["ZADD", k("joehub:finance:accounts:index"), String(account.createdAt), account.id]);
      }
      return { status: 200, body: result.counts };
    },
    async financeImportTransaction(body) {
      await ensureFinance();
      const rows = await this.financeRows();
      const result = importLedgerTransaction(rows, body);
      await writeRows(rows, result.rows);
      const transaction = result.transaction;
      return {
        status: 200,
        body: {
          linked: result.linked,
          id: transaction.id,
          sourceId: transaction.sourceId || null,
          billId: transaction.billId || null,
          transaction: presentTransaction(transaction),
        },
      };
    },
    async financeGoals() {
      return (await this.financeBundle()).goals;
    },
    async financeCreateGoal(body, key = "") {
      await ensureFinance();
      if (key) {
        const prior = await readJson(k(`joehub:finance:goal:idem:${key}`));
        if (prior) return prior;
      }
      const existing = (await this.financeBundle()).goals;
      const result = createGoal(existing, body);
      if (result.status === 201) await command(["SET", k("joehub:finance:goals"), JSON.stringify(result.goals)]);
      const stored = { status: result.status, body: result.body };
      if (key && result.status === 201) await command(["SET", k(`joehub:finance:goal:idem:${key}`), JSON.stringify(stored), "EX", "86400"]);
      return stored;
    },
    async financePatchGoal(slug, body) {
      await ensureFinance();
      const existing = (await this.financeBundle()).goals;
      const result = patchGoal(existing, slug, body);
      if (result.status === 200) await command(["SET", k("joehub:finance:goals"), JSON.stringify(result.goals)]);
      return { status: result.status, body: result.body };
    },
    async financeDeleteGoal(slug) {
      await ensureFinance();
      const existing = (await this.financeBundle()).goals;
      const result = deleteGoal(existing, slug);
      if (result.status === 200) await command(["SET", k("joehub:finance:goals"), JSON.stringify(result.goals)]);
      return { status: result.status, body: result.body };
    },
    async financeTransactions(now = Date.now(), week = "", accountId = "", name = "", filters = null) {
      await ensureFinance();
      if (accountId && !accountIdOk(accountId)) return { status: 400, body: { detail: "Choose an account.", field: "accountId" } };
      if (accountId && !(await readJson(k(`joehub:finance:account:${accountId}`)))) {
        return { status: 400, body: { detail: "Choose an account.", field: "accountId" } };
      }
      const state = await this.financeBundle();
      return transactionsForWeek(state.transactions, now, week, accountId, state.categories, name, filters);
    },
    async financeTransaction(id) {
      await ensureFinance();
      if (!/^[A-Za-z0-9._:-]{1,80}$/.test(String(id || ""))) return { status: 404, body: { detail: "That transaction is not here." } };
      const state = await this.financeBundle();
      const row = state.transactions.find((item) => item.id === id);
      return row ? { status: 200, body: presentTransaction(row, state.categories) } : { status: 404, body: { detail: "That transaction is not here." } };
    },
    async financeCreateTransaction(body, now = Date.now(), key = "") {
      await ensureFinance();
      if (key) {
        const prior = await readJson(k(`joehub:finance:txn:idem:create:${key}`));
        if (prior) return prior;
      }
      const existing = await this.financeRows();
      const state = await this.financeBundle();
      const known = new Set((await listManualAccounts()).map((account) => account.id));
      const source = readOptionalSourceId(body || {});
      if (source.ok && source.sourceId) {
        const existingId = await idForSource("joehub:finance:txn:bysource:", source.sourceId);
        if (existingId) {
          const prior = existing.find((row) => row.id === existingId);
          const updated = patchTransaction(existing, existingId, body, now, state.categories, known);
          if (updated.status === 200) {
            const next = updated.rows.find((row) => row.id === existingId);
            await command(["SET", k(`joehub:finance:txn:${existingId}`), JSON.stringify(next)]);
            await command(["ZADD", k("joehub:finance:txns"), financeScore(next), existingId]);
            await syncSource("joehub:finance:txn:bysource:", prior, next);
          }
          return { status: updated.status, body: updated.body };
        }
      }
      const seq = existing.filter((row) => String(row.id).startsWith("fin-manual-")).length + 1;
      const result = createTransaction(existing, body, now, seq, state.categories, known);
      if (result.status === 201) {
        const created = result.rows[0];
        await command(["SET", k(`joehub:finance:txn:${created.id}`), JSON.stringify(created)]);
        await command(["ZADD", k("joehub:finance:txns"), financeScore(created), created.id]);
        await syncSource("joehub:finance:txn:bysource:", null, created);
      }
      const stored = { status: result.status, body: result.body };
      if (key && result.status === 201) await command(["SET", k(`joehub:finance:txn:idem:create:${key}`), JSON.stringify(stored), "EX", "86400"]);
      return stored;
    },
    async financePatchTransaction(id, body, now = Date.now()) {
      await ensureFinance();
      if (!/^[A-Za-z0-9._:-]{1,80}$/.test(String(id || ""))) return { status: 404, body: { detail: "That transaction is not here." } };
      const existing = await this.financeRows();
      const state = await this.financeBundle();
      const known = new Set(state.manualAccounts.map((account) => account.id));
      const prior = existing.find((row) => row.id === id);
      const result = patchTransaction(existing, id, body, now, state.categories, known);
      if (result.status === 200) {
        const next = result.rows.find((row) => row.id === id);
        await command(["SET", k(`joehub:finance:txn:${id}`), JSON.stringify(next)]);
        await command(["ZADD", k("joehub:finance:txns"), financeScore(next), id]);
        await syncSource("joehub:finance:txn:bysource:", prior, next);
      }
      return { status: result.status, body: result.body };
    },
    async financeSimulateRefresh(now = Date.now()) {
      const existing = await this.financeRows();
      const next = simulateLedgerRefresh(existing, now);
      const shell = next.find((row) => row.id === "fin-shell");
      if (shell) await command(["SET", k("joehub:finance:txn:fin-shell"), JSON.stringify(shell)]);
      return { status: 200, body: shell ? presentTransaction(shell) : { ok: true } };
    },
    async financeResetLedger(id) {
      if (!/^[A-Za-z0-9._:-]{1,80}$/.test(String(id || ""))) return { status: 404, body: { detail: "That transaction is not here." } };
      const existing = await this.financeRows();
      const result = resetLedger(existing, id);
      if (result.status === 200) {
        const next = result.rows.find((row) => row.id === id);
        await command(["SET", k(`joehub:finance:txn:${id}`), JSON.stringify(next)]);
      }
      return { status: result.status, body: result.body };
    },
  };
}

export function createUpstashLimiter(store, bucket, limit, windowMs) {
  return {
    allow(key, now) {
      return store.hit(bucket, key, limit, windowMs, now);
    },
  };
}
