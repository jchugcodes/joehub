import { loadFixtures } from "./fixtures.mjs";
import { exportRange, transactionsCsv } from "./csv-export.mjs";
import { accountInRollup, detroitYmd, isLiabilityType } from "./finance.mjs";
import { StoreError } from "./store-upstash.mjs";
import { buyLine } from "./can-buy.mjs";
import { setAsideSnapshot } from "./set-asides.mjs";
import { nowSnapshot } from "./now.mjs";
import { doneTodayCount, groceryCount, journalStreak, moneyTile, nextInterview, openTasksInOrder } from "./today.mjs";
import { wealthSnapshot } from "./wealth.mjs";
import { planSnapshot } from "./plan.mjs";
import { payoffPlans, STRATEGIES } from "./payoff.mjs";
import { investmentsVisible } from "./investments-flag.mjs";
import {
  COOKIE_NAME,
  listDevices,
  login,
  logout,
  openCookie,
  resolveSession,
  revokeAll,
  revokeDevice,
} from "./sessions.mjs";

export function readCookie(headers) {
  const raw = typeof headers.get === "function" ? headers.get("cookie") : headers.cookie;
  if (!raw) return "";
  for (const part of String(raw).split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === COOKIE_NAME) return part.slice(eq + 1).trim();
  }
  return "";
}

async function limited(limiter, ip, now) {
  if (!limiter) return null;
  try {
    const allowed = await limiter.allow(ip || "direct", now);
    if (!allowed) return { status: 429, body: { detail: "rate limit" } };
    return null;
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

function presentDevice(device) {
  return {
    id: device.id,
    label: device.label,
    created_at: new Date(device.createdAt).toISOString(),
    expires_at: new Date(device.expiresAt).toISOString(),
    revoked: device.revoked,
  };
}

async function resolveStored(cookie, env, store, now) {
  if (store && typeof store.getSession === "function" && !store.sessions) {
    const secret = env.JOEHUB_SESSION_SECRET || "";
    const sessionId = openCookie(secret, cookie);
    if (!sessionId) return null;
    const session = await store.getSession(sessionId, now);
    if (!session || session.revoked || now >= session.expiresAt) return null;
    return session;
  }
  return resolveSession(cookie, env, store, now);
}

export async function handleGet(kind, headers, env, store, limiter, now, ip) {
  const blocked = await limited(limiter, ip, now);
  if (blocked) return blocked;
  try {
    if (!(await resolveStored(readCookie(headers), env, store, now))) {
      return { status: 401, body: { detail: "authentication required" } };
    }
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
  }
  return { status: 200, body: loadFixtures()[kind] };
}

export async function handleLogin(body, env, store, limiter, now, ip) {
  const blocked = await limited(limiter, ip, now);
  if (blocked) return blocked;
  const result = login(body || {}, env, store, now);
  if (result.cookie) {
    return { status: 200, body: { device_id: result.deviceId }, cookie: result.cookie };
  }
  return { status: result.status, body: { detail: result.error } };
}

export async function handleLogout(headers, env, store, limiter, now, ip) {
  const blocked = await limited(limiter, ip, now);
  if (blocked) return blocked;
  try {
    if (store && typeof store.revokeSession === "function" && !store.sessions) {
      const secret = env.JOEHUB_SESSION_SECRET || "";
      const sessionId = openCookie(secret, readCookie(headers));
      if (sessionId) await store.revokeSession(sessionId, now);
    } else {
      logout(readCookie(headers), env, store, now);
    }
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
  }
  return { status: 200, body: { ok: true }, clearCookie: true };
}

export async function handleDevices(headers, env, store, limiter, now, ip) {
  const blocked = await limited(limiter, ip, now);
  if (blocked) return blocked;
  try {
    const session = await resolveStored(readCookie(headers), env, store, now);
    if (!session) return { status: 401, body: { detail: "authentication required" } };
    if (store && typeof store.listDevices === "function" && !store.sessions) {
      const rows = await store.listDevices(session.owner, now);
      return { status: 200, body: rows.map(presentDevice) };
    }
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
  }
  const result = listDevices(readCookie(headers), env, store, now);
  if (result.status !== 200) return { status: result.status, body: { detail: result.error } };
  return { status: 200, body: result.devices };
}

export async function handleRevoke(deviceId, headers, env, store, limiter, now, ip) {
  const blocked = await limited(limiter, ip, now);
  if (blocked) return blocked;
  try {
    if (store && typeof store.revokeDevice === "function" && !store.sessions) {
      const session = await resolveStored(readCookie(headers), env, store, now);
      if (!session) return { status: 401, body: { detail: "authentication required" } };
      const found = await store.revokeDevice(deviceId, now);
      if (!found) return { status: 404, body: { detail: "unknown device" } };
      return { status: 200, body: { device_id: deviceId } };
    }
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
  }
  const result = revokeDevice(readCookie(headers), env, store, now, deviceId);
  if (result.status !== 200) return { status: result.status, body: { detail: result.error } };
  return { status: 200, body: { device_id: result.device_id } };
}

export async function handleRevokeAll(headers, env, store, limiter, now, ip) {
  const blocked = await limited(limiter, ip, now);
  if (blocked) return blocked;
  try {
    const session = await resolveStored(readCookie(headers), env, store, now);
    if (!session) return { status: 401, body: { detail: "authentication required" } };
    if (store && typeof store.revokeAll === "function" && !store.sessions) {
      await store.revokeAll(session.owner, now);
      return { status: 200, body: { ok: true } };
    }
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
  }
  const result = revokeAll(readCookie(headers), env, store, now);
  if (result.status !== 200) return { status: result.status, body: { detail: result.error } };
  return { status: 200, body: { ok: true } };
}

function idempotencyKey(headers) {
  const raw = typeof headers.get === "function" ? headers.get("idempotency-key") : headers["idempotency-key"];
  if (raw == null || String(raw).trim() === "") return { ok: true, key: "" };
  const key = String(raw).trim();
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(key)) return { ok: false };
  return { ok: true, key };
}

export async function requireTasks(headers, env, store, limiter, now, ip) {
  const blocked = await limited(limiter, ip, now);
  if (blocked) return { blocked };
  try {
    const session = await resolveStored(readCookie(headers), env, store, now);
    if (!session) return { result: { status: 401, body: { detail: "authentication required" } } };
    return { session };
  } catch (error) {
    if (error instanceof StoreError || error) return { result: { status: 503, body: { detail: "unavailable" } } };
    return { result: { status: 503, body: { detail: "unavailable" } } };
  }
}

export async function handleTasksGet(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    const params = url ? new URL(url).searchParams : new URLSearchParams();
    const parsed = Date.parse(params.get("asOf") || "");
    const clock = Number.isFinite(parsed) ? parsed : now;
    const query = params.get("q") || "";
    if (query.trim()) {
      if (!store || typeof store.searchTasks !== "function") return { status: 503, body: { detail: "unavailable" } };
      return { status: 200, body: await store.searchTasks(query, clock) };
    }
    if (!store || typeof store.listUnfinishedTasks !== "function") {
      return { status: 503, body: { detail: "unavailable" } };
    }
    return { status: 200, body: await store.listUnfinishedTasks(clock) };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleTaskComplete(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.completeTask !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.completeTask(id, now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleTaskReopen(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.reopenTask !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.reopenTask(id, now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleTaskGet(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.getTask !== "function") {
      return { status: 503, body: { detail: "unavailable" } };
    }
    const task = await store.getTask(id);
    if (!task) return { status: 404, body: { detail: "This task is no longer here." } };
    return { status: 200, body: task };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleTaskDelete(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.deleteTask !== "function") {
      return { status: 503, body: { detail: "unavailable" } };
    }
    return await store.deleteTask(id);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleTaskPatch(id, body, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.patchTask !== "function") {
      return { status: 503, body: { detail: "unavailable" } };
    }
    return await store.patchTask(id, body, now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleTasksPost(body, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  try {
    if (!store || typeof store.createTask !== "function") {
      return { status: 503, body: { detail: "unavailable" } };
    }
    const scope = gate.session && (gate.session.id || gate.session.owner) || "";
    return await store.createTask(body, idem.key, now, scope);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleGroceryGet(headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.listGrocery !== "function") return { status: 503, body: { detail: "unavailable" } };
    return { status: 200, body: await store.listGrocery(now) };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleGroceryPost(body, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  try {
    if (!store || typeof store.createGrocery !== "function") return { status: 503, body: { detail: "unavailable" } };
    const scope = gate.session && (gate.session.id || gate.session.owner) || "";
    return await store.createGrocery(body, idem.key, now, scope);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleGroceryItemPatch(id, body, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.patchGrocery !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.patchGrocery(id, body, now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleGroceryItemDelete(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.deleteGrocery !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.deleteGrocery(id);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

async function handleGroceryCheck(id, headers, env, store, limiter, now, ip, method) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store[method] !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store[method](id, now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleGroceryClear(headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.clearGrocery !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.clearGrocery();
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export function handleGroceryItemCheck(id, headers, env, store, limiter, now, ip) {
  return handleGroceryCheck(id, headers, env, store, limiter, now, ip, "checkGrocery");
}

export function handleGroceryItemUncheck(id, headers, env, store, limiter, now, ip) {
  return handleGroceryCheck(id, headers, env, store, limiter, now, ip, "uncheckGrocery");
}

function financeWhen(now, url) {
  const params = url ? new URL(url).searchParams : new URLSearchParams();
  const raw = params.get("asOf");
  const parsed = raw ? Date.parse(raw) : NaN;
  return {
    now: Number.isFinite(parsed) ? parsed : now,
    week: params.get("week") || "",
    range: params.get("range") || "",
    accountId: params.get("accountId") || "",
    name: params.get("name") || "",
    filters: { q: params.get("q") || "", bucket: params.get("bucket") || "", kind: params.get("kind") || "", review: params.get("review") === "1" },
  };
}

/**
 * FV: what Finance Now needs beyond the overview, carried on the same answer (`?now=1`) so the screen makes one
 * request: accounts, bills, income and the set-asides feed Safe to spend, the calendar strip, the runway and the
 * next move (lib/now.mjs); the swipe-review queue's count feeds the Sort card. The review count is optional (null
 * when its read fails); any other failed read fails the answer, so a figure is never shown short of a part.
 */
async function overviewNow(store, at, caps) {
  const [accounts, bills, income, rows, queue] = await Promise.all([
    store.financeAccounts(at),
    store.financeBills(at),
    typeof store.financeIncome === "function" ? store.financeIncome(at) : { income: [] },
    typeof store.financeSetAsideRows === "function" ? store.financeSetAsideRows() : { setAsides: [], income: [] },
    typeof store.financeTransactions === "function" ? store.financeTransactions(at, "", "", "", { q: "", bucket: "", kind: "", review: true }).catch(() => null) : null,
  ]);
  const count = queue && queue.status === 200 && queue.body && Number.isInteger(queue.body.count) ? queue.body.count : null;
  const setAsideCents = setAsideSnapshot(rows.setAsides, rows.income, accounts.accounts, at).totals.setAsideCents;
  return nowSnapshot({ accounts: accounts.accounts, bills: bills.bills, income: income.income, setAsideCents, caps, reviewCount: count, now: at });
}

/**
 * FY: what Wealth needs beyond the overview, carried on the same answer (`?wealth=1`, asked with `range=All` so the
 * net worth card holds the whole history): accounts with their debt terms and groups, and the goals (lib/wealth.mjs).
 */
async function overviewWealth(store, at, metrics) {
  const [accounts, goals] = await Promise.all([store.financeAccounts(at), store.financeGoals()]);
  const card = metrics && Array.isArray(metrics.cards) ? metrics.cards.find((item) => item.key === "netWorth") : null;
  return wealthSnapshot({ accounts: accounts.accounts, groups: accounts.accountGroups, goals, card, today: detroitYmd(at) });
}

export async function handleFinanceOverview(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeOverview !== "function") return { status: 503, body: { detail: "unavailable" } };
    const query = financeWhen(now, url);
    // The daily balance snapshot is dated by the real clock, never by an asOf.
    const result = await store.financeOverview(query.now, query.week, query.range, now);
    const params = url ? new URL(url).searchParams : new URLSearchParams();
    const wantsNow = params.get("now") === "1";
    if (wantsNow && result && result.status === 200 && result.body) {
      if (typeof store.financeAccounts !== "function" || typeof store.financeBills !== "function") return { status: 503, body: { detail: "unavailable" } };
      return { ...result, body: { ...result.body, now: await overviewNow(store, query.now, result.body.caps) } };
    }
    if (params.get("wealth") === "1" && result && result.status === 200 && result.body) {
      if (typeof store.financeAccounts !== "function" || typeof store.financeGoals !== "function") return { status: 503, body: { detail: "unavailable" } };
      return { ...result, body: { ...result.body, wealth: await overviewWealth(store, query.now, result.body.metrics) } };
    }
    return result;
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceCategory(headers, env, store, limiter, now, ip, url, week, category) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeCategory !== "function") return { status: 503, body: { detail: "unavailable" } };
    const query = financeWhen(now, url);
    const period = url ? new URL(url, "http://localhost").searchParams.get("period") : "";
    return await store.financeCategory(query.now, week || query.week, category, period === "month" ? "month" : "week");
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceAccounts(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeAccounts !== "function") return { status: 503, body: { detail: "unavailable" } };
    const query = financeWhen(now, url);
    const includeClosed = url ? new URL(url).searchParams.get("includeClosed") === "1" : false;
    return { status: 200, body: await store.financeAccounts(query.now, { includeClosed }) };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

async function readAccountBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

export async function handleFinanceCreateAccount(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  try {
    if (!store || typeof store.financeCreateAccount !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeCreateAccount(body, now, idem.key);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceAccount(id, headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeAccount !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeAccount(id, financeWhen(now, url).now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinancePatchAccount(id, headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  try {
    if (!store || typeof store.financePatchAccount !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financePatchAccount(id, body, now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/** Rate, minimum payment and due date entered by hand on a debt. Bad input is a 400 naming the field. */
export async function handleFinancePatchDebtTerms(id, headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Send the terms to change.", field: "terms" } };
  try {
    if (!store || typeof store.financePatchDebtTerms !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financePatchDebtTerms(id, body, now);
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceDeleteAccount(id, headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeDeleteAccount !== "function") return { status: 503, body: { detail: "unavailable" } };
    // ?moveTo=<account id>: the account that takes this one's transactions, bills and income.
    const moveTo = url ? new URL(url, "http://localhost").searchParams.get("moveTo") || "" : "";
    return await store.financeDeleteAccount(id, moveTo, now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceSaveAccountGroups(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  let body = null;
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { detail: "Send the list of groups.", field: "groups" } };
  }
  try {
    if (!store || typeof store.financeSaveAccountGroups !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeSaveAccountGroups(body, now);
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceCompare(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeCompare !== "function") return { status: 503, body: { detail: "unavailable" } };
    const params = url ? new URL(url, "http://localhost").searchParams : new URLSearchParams();
    return await store.financeCompare(financeWhen(now, url).now, params.get("period") || "week", params.get("anchor") || "");
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceSpendingMonth(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeSpendingMonth !== "function") return { status: 503, body: { detail: "unavailable" } };
    const query = financeWhen(now, url);
    const month = url ? new URL(url, "http://localhost").searchParams.get("month") || "" : "";
    return await store.financeSpendingMonth(query.now, month);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceBuckets(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeBuckets !== "function") return { status: 503, body: { detail: "unavailable" } };
    return { status: 200, body: await store.financeBuckets(financeWhen(now, url).now) };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceCreateCategory(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  try {
    if (!store || typeof store.financeCreateCategory !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeCreateCategory(body, idem.key);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinancePatchCategory(slug, headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  try {
    if (!store || typeof store.financePatchCategory !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financePatchCategory(slug, body);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceDeleteCategory(slug, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeDeleteCategory !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeDeleteCategory(slug);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceCategories(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeCategories !== "function") return { status: 503, body: { detail: "unavailable" } };
    const params = url ? new URL(url, "http://localhost").searchParams : new URLSearchParams();
    const period = params.get("period") === "week" ? "week" : "month";
    return { status: 200, body: await store.financeCategories(financeWhen(now, url).now, period, period === "week" ? params.get("week") || "" : "") };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceBills(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeBills !== "function") return { status: 503, body: { detail: "unavailable" } };
    return { status: 200, body: await store.financeBills(financeWhen(now, url).now) };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/**
 * FG: read-only cashflow forecast from the accounts and bills already stored. Nothing is written by this route.
 * FY: it runs on checking and wallet only and carries the set-aside total and each day's low, for "Can I buy it?".
 */
export async function handleFinanceForecast(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeAccounts !== "function" || typeof store.financeBills !== "function") return { status: 503, body: { detail: "unavailable" } };
    const at = financeWhen(now, url).now;
    const [accounts, bills, income, rows] = await Promise.all([
      store.financeAccounts(at),
      store.financeBills(at),
      typeof store.financeIncome === "function" ? store.financeIncome(at) : { income: [] },
      typeof store.financeSetAsideRows === "function" ? store.financeSetAsideRows() : { setAsides: [], income: [] },
    ]);
    // FY: the same cash as Safe to spend (checking and wallet, savings out), with the set-asides kept whole.
    const setAsideCents = setAsideSnapshot(rows.setAsides, rows.income, accounts.accounts, at).totals.setAsideCents;
    return { status: 200, body: buyLine({ accounts: accounts.accounts, bills: bills.bills, income: income.income, setAsideCents, now: at }) };
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/** SB: read-only payoff plans for the debts counted in the Debt total. `extra` is cents a month; nothing is written. */
export async function handleFinancePayoff(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const params = url ? new URL(url).searchParams : new URLSearchParams();
  const rawExtra = params.get("extra");
  const extraCents = rawExtra == null || rawExtra === "" ? 0 : /^\d{1,9}$/.test(rawExtra) ? Number(rawExtra) : -1;
  const strategy = params.get("strategy") || "";
  if (extraCents < 0 || (strategy && !STRATEGIES.includes(strategy))) return { status: 400, body: { detail: "Invalid extra or strategy" } };
  try {
    if (!store || typeof store.financeAccounts !== "function") return { status: 503, body: { detail: "unavailable" } };
    const at = financeWhen(now, url).now;
    const accounts = await store.financeAccounts(at);
    const debts = accounts.accounts.filter((account) => isLiabilityType(account.type) && accountInRollup(account));
    return { status: 200, body: { today: detroitYmd(at), ...payoffPlans(debts, { extraCents, strategy, today: detroitYmd(at) }) } };
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceCreateBill(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Name required.", field: "name" } };
  try {
    if (!store || typeof store.financeCreateBill !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeCreateBill(body, financeWhen(now, request.url).now, idem.key);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceBill(id, headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeBill !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeBill(id, financeWhen(now, url).now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinancePatchBill(id, headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Name required.", field: "name" } };
  try {
    if (!store || typeof store.financePatchBill !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financePatchBill(id, body, financeWhen(now, request.url).now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceDeleteBill(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeDeleteBill !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeDeleteBill(id);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/**
 * Investments (VA-VD): read-only, and hidden in production unless JOEHUB_SHOW_INVESTMENTS=1. There is no write
 * route: Archer's save functions come later. Same sign-in gate as every other finance route.
 */
export async function handleFinanceInvestments(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  if (!investmentsVisible(env)) return { status: 404, body: { detail: "Not found" } };
  try {
    if (!store || typeof store.financeInvestments !== "function") return { status: 503, body: { detail: "unavailable" } };
    return { status: 200, body: await store.financeInvestments(financeWhen(now, url).now) };
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/** FG-2: recurring income for the forecast. Same gate, body reading and error handling as the bills handlers. */
async function incomeCall(headers, env, store, limiter, now, ip, method, run, request = null) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  let body = null;
  if (request) {
    body = await readAccountBody(request);
    if (!body) return { status: 400, body: { detail: "Name required.", field: "name" } };
  }
  try {
    if (!store || typeof store[method] !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await run(body);
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export function handleFinanceIncome(headers, env, store, limiter, now, ip, url = "") {
  return incomeCall(headers, env, store, limiter, now, ip, "financeIncome", async () => ({ status: 200, body: await store.financeIncome(financeWhen(now, url).now) }));
}

export function handleFinanceCreateIncome(headers, env, store, limiter, now, ip, request) {
  return incomeCall(headers, env, store, limiter, now, ip, "financeCreateIncome", (body) => store.financeCreateIncome(body, financeWhen(now, request.url).now), request);
}

export function handleFinancePatchIncome(id, headers, env, store, limiter, now, ip, request) {
  return incomeCall(headers, env, store, limiter, now, ip, "financePatchIncome", (body) => store.financePatchIncome(id, body, financeWhen(now, request.url).now), request);
}

export function handleFinanceDeleteIncome(id, headers, env, store, limiter, now, ip, url = "") {
  return incomeCall(headers, env, store, limiter, now, ip, "financeDeleteIncome", () => store.financeDeleteIncome(id, financeWhen(now, url).now));
}

/** AC/SD: set-asides and the available vs set aside totals. The same gate and body reading as income. */
export function handleFinanceSetAsides(headers, env, store, limiter, now, ip, url = "") {
  return incomeCall(headers, env, store, limiter, now, ip, "financeSetAsideRows", async () => {
    if (typeof store.financeAccounts !== "function") return { status: 503, body: { detail: "unavailable" } };
    const at = financeWhen(now, url).now;
    const [rows, accounts] = await Promise.all([store.financeSetAsideRows(), store.financeAccounts(at)]);
    return { status: 200, body: setAsideSnapshot(rows.setAsides, rows.income, accounts.accounts, at) };
  });
}

export function handleFinanceCreateSetAside(headers, env, store, limiter, now, ip, request) {
  return incomeCall(headers, env, store, limiter, now, ip, "financeCreateSetAside", (body) => store.financeCreateSetAside(body, financeWhen(now, request.url).now), request);
}

export function handleFinancePatchSetAside(id, headers, env, store, limiter, now, ip, request) {
  return incomeCall(headers, env, store, limiter, now, ip, "financePatchSetAside", (body) => store.financePatchSetAside(id, body, financeWhen(now, request.url).now), request);
}

export function handleFinanceDeleteSetAside(id, headers, env, store, limiter, now, ip) {
  return incomeCall(headers, env, store, limiter, now, ip, "financeDeleteSetAside", () => store.financeDeleteSetAside(id));
}

export async function handleFinanceImportTransaction(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a valid amount.", field: "amount" } };
  try {
    if (!store || typeof store.financeImportTransaction !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeImportTransaction(body);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceGoals(headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeGoals !== "function") return { status: 503, body: { detail: "unavailable" } };
    return { status: 200, body: await store.financeGoals() };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceCreateGoal(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  try {
    if (!store || typeof store.financeCreateGoal !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeCreateGoal(body, idem.key);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinancePatchGoal(slug, headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const body = await readAccountBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  try {
    if (!store || typeof store.financePatchGoal !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financePatchGoal(slug, body);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceDeleteGoal(slug, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeDeleteGoal !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeDeleteGoal(slug);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceBudgets(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  let body = {};
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { detail: "Enter an amount.", field: "dining-out" } };
  }
  try {
    if (!store || typeof store.financeSaveBudgets !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeSaveBudgets(body, idem.key);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/**
 * FW: everything Finance Plan and Edit plan show, in one answer (lib/plan.mjs): the finance bundle (transactions,
 * buckets, caps, goals), the bills and the recurring income. Any failed read fails the answer, so a figure is never
 * shown short of a part. Nothing is written by this read beyond what reading bills already does.
 */
export async function handleFinancePlan(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeBundle !== "function" || typeof store.financeBills !== "function") return { status: 503, body: { detail: "unavailable" } };
    const at = financeWhen(now, url).now;
    const [bundle, bills, income] = await Promise.all([
      store.financeBundle(),
      store.financeBills(at),
      typeof store.financeIncome === "function" ? store.financeIncome(at) : { income: [] },
    ]);
    return {
      status: 200,
      body: planSnapshot({
        transactions: bundle.transactions,
        categories: bundle.categories,
        caps: bundle.caps,
        saved: bundle.budgetsSaved === true,
        goals: bundle.goals,
        bills: bills.bills,
        income: income.income,
        now: at,
      }),
    };
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/** FW Edit plan: bucket budgets and goal monthly amounts in one save. A failed save changes nothing. */
export async function handleFinanceSavePlan(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  let body = {};
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { detail: "Enter an amount.", field: "budgets" } };
  }
  try {
    if (!store || typeof store.financeSavePlan !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeSavePlan(body, idem.key);
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceCaps(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  let body = {};
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { detail: "Enter an amount.", field: "dining-out" } };
  }
  try {
    if (!store || typeof store.financeSaveCaps !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeSaveCaps(body, idem.key);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceTransactions(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeTransactions !== "function") return { status: 503, body: { detail: "unavailable" } };
    const query = financeWhen(now, url);
    return await store.financeTransactions(query.now, query.week, query.accountId, query.name, query.filters);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/** FH: every transaction as CSV (read-only). A success carries `csv` and `filename`; a failure is the usual JSON result. */
export async function handleFinanceExport(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const range = exportRange(url ? new URL(url).searchParams : new URLSearchParams());
  if (range.error) return { status: 400, body: { detail: range.error, field: range.field } };
  try {
    if (!store || typeof store.financeBundle !== "function") return { status: 503, body: { detail: "unavailable" } };
    const bundle = await store.financeBundle();
    const csv = transactionsCsv(bundle.transactions, bundle.manualAccounts, { from: range.from, to: range.to, categories: bundle.categories });
    return { status: 200, csv, filename: `joehub-transactions-${detroitYmd(now)}.csv` };
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

async function readTxnBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return null;
  }
}

export async function handleFinanceCreateTransaction(headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const idem = idempotencyKey(headers);
  if (!idem.ok) return { status: 400, body: { detail: "Invalid Idempotency-Key" } };
  const body = await readTxnBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "payee" } };
  try {
    if (!store || typeof store.financeCreateTransaction !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeCreateTransaction(body, financeWhen(now, request.url).now, idem.key);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceTransaction(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeTransaction !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeTransaction(id);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceSimulateRefresh(headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  if (env.NODE_ENV === "production" || env.VERCEL_ENV === "production") return { status: 404, body: { detail: "Not found." } };
  try {
    if (!store || typeof store.financeSimulateRefresh !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeSimulateRefresh(now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinanceResetLedger(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.financeResetLedger !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financeResetLedger(id);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleFinancePatchTransaction(id, headers, env, store, limiter, now, ip, request) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  const body = await readTxnBody(request);
  if (!body) return { status: 400, body: { detail: "Enter a name.", field: "payee" } };
  try {
    if (!store || typeof store.financePatchTransaction !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await store.financePatchTransaction(id, body, financeWhen(now, request.url).now);
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

async function withLists(store, method, run) {
  try {
    if (!store || typeof store[method] !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await run();
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export async function handleListsGet(headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  return withLists(store, "listLists", async () => ({ status: 200, body: await store.listLists() }));
}

export async function handleListsPost(body, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  return withLists(store, "createList", () => store.createList(body, now));
}

export async function handleListPatch(id, body, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  return withLists(store, "patchList", () => store.patchList(id, body, now));
}

export async function handleListDelete(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  return withLists(store, "deleteList", () => store.deleteList(id));
}

/**
 * JC/JD: jobs. Same session gate as Tasks. Jobs is live in production (Dec 9).
 */
async function jobsCall(headers, env, store, limiter, now, ip, method, run) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store[method] !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await run();
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export function handleJobsGet(headers, env, store, limiter, now, ip) {
  return jobsCall(headers, env, store, limiter, now, ip, "listJobs", async () => ({ status: 200, body: await store.listJobs() }));
}

export function handleJobsPost(body, headers, env, store, limiter, now, ip) {
  return jobsCall(headers, env, store, limiter, now, ip, "createJob", () => store.createJob(body, now));
}

/**
 * LB: Joe's own journal entries. Same session gate as Tasks. Journal is live in production since Dec 17.
 * (The older GET /api/journal/entries is demo data and stays unused.)
 */
async function journalCall(headers, env, store, limiter, now, ip, method, run) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store[method] !== "function") return { status: 503, body: { detail: "unavailable" } };
    return await run();
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}

export function handleJournalGet(headers, env, store, limiter, now, ip) {
  return journalCall(headers, env, store, limiter, now, ip, "listJournalEntries", async () => ({ status: 200, body: await store.listJournalEntries() }));
}

export function handleJournalPost(body, headers, env, store, limiter, now, ip) {
  return journalCall(headers, env, store, limiter, now, ip, "createJournalEntry", () => store.createJournalEntry(body, now));
}

/** Edit or delete one entry, Joe's or a bot's. Unknown ids are 404; refused text is 400 with the field name only. */
export function handleJournalPatch(id, body, headers, env, store, limiter, now, ip) {
  return journalCall(headers, env, store, limiter, now, ip, "patchJournalEntry", () => store.patchJournalEntry(String(id || ""), body, now));
}

export function handleJournalDelete(id, headers, env, store, limiter, now, ip) {
  return journalCall(headers, env, store, limiter, now, ip, "deleteJournalEntry", () => store.deleteJournalEntry(String(id || "")));
}

export function handleJobPatch(id, body, headers, env, store, limiter, now, ip) {
  return jobsCall(headers, env, store, limiter, now, ip, "patchJob", () => store.patchJob(id, body, now));
}

export function handleJobDelete(id, headers, env, store, limiter, now, ip) {
  return jobsCall(headers, env, store, limiter, now, ip, "deleteJob", () => store.deleteJob(id));
}

export async function handleGroceryItemGet(id, headers, env, store, limiter, now, ip) {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  try {
    if (!store || typeof store.getGrocery !== "function") return { status: 503, body: { detail: "unavailable" } };
    const item = await store.getGrocery(id);
    if (!item) return { status: 404, body: { detail: "This item is no longer here." } };
    return { status: 200, body: item };
  } catch (error) {
    if (error instanceof StoreError || error) return { status: 503, body: { detail: "unavailable" } };
    return { status: 503, body: { detail: "unavailable" } };
  }
}

/**
 * TD Today: everything the Today screen shows, in one request (the API is rate limited): the open tasks in the
 * Tasks page's order and how many were done today, Safe to spend (lib/now.mjs, the same figure as Finance Now),
 * the grocery count, the next scheduled interview and the journal streak (lib/today.mjs). Tasks are required; any
 * other part that fails to read comes back as { failed: true }, so its tile says so instead of showing a guess.
 */
async function todayMoney(store, at) {
  if (typeof store.financeAccounts !== "function" || typeof store.financeBills !== "function") throw new Error("unavailable");
  const [accounts, bills, income, rows] = await Promise.all([
    store.financeAccounts(at),
    store.financeBills(at),
    typeof store.financeIncome === "function" ? store.financeIncome(at) : { income: [] },
    typeof store.financeSetAsideRows === "function" ? store.financeSetAsideRows() : { setAsides: [], income: [] },
  ]);
  const setAsideCents = setAsideSnapshot(rows.setAsides, rows.income, accounts.accounts, at).totals.setAsideCents;
  return moneyTile(nowSnapshot({ accounts: accounts.accounts, bills: bills.bills, income: income.income, setAsideCents, caps: [], reviewCount: null, now: at }));
}

function part(settled) {
  return settled.status === "fulfilled" && settled.value ? settled.value : { failed: true };
}

export async function handleToday(headers, env, store, limiter, now, ip, url = "") {
  const gate = await requireTasks(headers, env, store, limiter, now, ip);
  if (gate.blocked) return gate.blocked;
  if (gate.result) return gate.result;
  if (!store || typeof store.listUnfinishedTasks !== "function") return { status: 503, body: { detail: "unavailable" } };
  const at = financeWhen(now, url).now;
  try {
    const [tasks, money, grocery, jobs, journal] = await Promise.allSettled([
      store.listUnfinishedTasks(at),
      todayMoney(store, at),
      typeof store.listGrocery === "function" ? store.listGrocery(at).then((items) => groceryCount(Array.isArray(items) ? items : items && items.items)) : Promise.reject(new Error("unavailable")),
      typeof store.listJobs === "function" ? store.listJobs().then((body) => ({ next: nextInterview(body && body.jobs, at) })) : Promise.reject(new Error("unavailable")),
      typeof store.listJournalEntries === "function" ? store.listJournalEntries().then((body) => journalStreak(body && body.entries, at)) : Promise.reject(new Error("unavailable")),
    ]);
    if (tasks.status !== "fulfilled") return { status: 503, body: { detail: "unavailable" } };
    return {
      status: 200,
      body: {
        today: detroitYmd(at),
        tasks: openTasksInOrder(tasks.value, at),
        doneToday: doneTodayCount(tasks.value, at),
        money: part(money),
        grocery: part(grocery),
        interview: part(jobs),
        journal: part(journal),
      },
    };
  } catch {
    return { status: 503, body: { detail: "unavailable" } };
  }
}
