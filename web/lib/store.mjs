import { createStore } from "./sessions.mjs";
import { createLimiter } from "./ratelimit.mjs";
import { readKeyPrefix } from "./keys.mjs";
import { installMemoryFinance } from "./finance.mjs";
import { installMemoryGrocery } from "./grocery.mjs";
import { installMemoryJobs } from "./jobs.mjs";
import { installMemoryJournal } from "./journal.mjs";
import { installMemoryTasks } from "./tasks.mjs";
import { readAreaBackends } from "./backend.mjs";
import { readLibsqlConfig } from "./libsql-config.mjs";
import { createSqliteStore } from "./store-sqlite.mjs";
import { createUpstashLimiter, createUpstashStore, StoreError } from "./store-upstash.mjs";

const TASK_METHODS = [
  "listUnfinishedTasks",
  "searchTasks",
  "createTask",
  "getTask",
  "patchTask",
  "completeTask",
  "reopenTask",
  "deleteTask",
  "listLists",
  "createList",
  "patchList",
  "deleteList",
];

const GROCERY_METHODS = [
  "listGrocery",
  "createGrocery",
  "getGrocery",
  "patchGrocery",
  "deleteGrocery",
  "checkGrocery",
  "uncheckGrocery",
  "clearGrocery",
];

const JOBS_METHODS = ["listJobs", "createJob", "patchJob", "deleteJob", "ingestRoles"];
const JOURNAL_METHODS = ["listJournalEntries", "createJournalEntry"];

const FINANCE_METHODS = [
  "financeOverview",
  "financeCategory",
  "financeCategories",
  "financeSpendingMonth",
  "financeCompare",
  "financeAccounts",
  "financeAccount",
  "financeDebts",
  "financeDebt",
  "financeBills",
  "financeBill",
  "financeGoals",
  "financeTransactions",
  "financeTransaction",
  "financeRows",
  "financeBundle",
  "financeSaveCaps",
  "financeSaveBudgets",
  "financeBuckets",
  "financeCreateCategory",
  "financePatchCategory",
  "financeDeleteCategory",
  "financeCreateAccount",
  "financePatchAccount",
  "financeDeleteAccount",
  "financePatchDebtTerms",
  "financeSaveAccountGroups",
  "financeCreateBill",
  "financePatchBill",
  "financeDeleteBill",
  "financeIncome",
  "financeInvestments",
  "financeSaveInvestments",
  "financeCreateIncome",
  "financePatchIncome",
  "financeDeleteIncome",
  "financeSetAsideRows",
  "financeCreateSetAside",
  "financePatchSetAside",
  "financeDeleteSetAside",
  "financeImportTransaction",
  "financeCreateGoal",
  "financePatchGoal",
  "financeDeleteGoal",
  "financeCreateTransaction",
  "financePatchTransaction",
  "financeSimulateRefresh",
  "financeResetLedger",
];

// GF: which store methods write to which area. After any of them finishes, that area's version moves, so a
// poll can tell something changed without reading the list. Every backend (memory, Upstash, libSQL) and every
// caller (the app, bot ingest) goes through these methods, so this is the one place that needs to know.
export const VERSION_WRITES = {
  tasks: ["createTask", "patchTask", "completeTask", "reopenTask", "deleteTask", "createList", "patchList", "deleteList"],
  grocery: ["createGrocery", "patchGrocery", "deleteGrocery", "checkGrocery", "uncheckGrocery", "clearGrocery"],
  jobs: ["createJob", "patchJob", "deleteJob", "ingestRoles"],
};

export function withVersions(store) {
  const memory = new Map();
  const base = store;
  const next = { ...store };
  if (typeof base.getVersion !== "function") {
    next.getVersion = async (area) => String(memory.get(area) || 0);
    next.bumpVersion = async (area) => {
      const value = (memory.get(area) || 0) + 1;
      memory.set(area, value);
      return String(value);
    };
  }
  for (const [area, methods] of Object.entries(VERSION_WRITES)) {
    for (const name of methods) {
      const method = store[name];
      if (typeof method !== "function") continue;
      next[name] = async (...args) => {
        const result = await method.apply(base, args);
        try {
          await next.bumpVersion(area);
        } catch {
          // The write already happened. A missed bump only delays a poll until the next focus or reload.
        }
        return result;
      };
    }
  }
  return next;
}

function unavailableStore() {
  const fail = async () => {
    throw new StoreError();
  };
  return {
    sessions: null,
    getSession: fail,
    putSession: fail,
    revokeSession: fail,
    revokeAll: fail,
    listDevices: fail,
    revokeDevice: fail,
    putTxn: fail,
    getTxn: fail,
    takeTxn: fail,
    hit: fail,
    listUnfinishedTasks: fail,
    searchTasks: fail,
    createTask: fail,
    getTask: fail,
    patchTask: fail,
    completeTask: fail,
    reopenTask: fail,
    deleteTask: fail,
    listLists: fail,
    createList: fail,
    patchList: fail,
    deleteList: fail,
    listGrocery: fail,
    createGrocery: fail,
    getGrocery: fail,
    patchGrocery: fail,
    deleteGrocery: fail,
    checkGrocery: fail,
    uncheckGrocery: fail,
    clearGrocery: fail,
    getVersion: fail,
    bumpVersion: fail,
  };
}

// Dev and unit tests keep one in-memory store for this process. Production and
// preview set the Upstash REST URL so every instance, including middleware,
// reads the same sessions and limits. JOEHUB_BACKEND_TASKS=sqlite moves Tasks
// and the task lists that read or write those tasks onto libSQL.
// JOEHUB_BACKEND_GROCERY=sqlite moves Grocery onto libSQL.
// JOEHUB_BACKEND_FINANCE=sqlite moves Finance reads and writes onto libSQL
// together. JOEHUB_BACKEND_JOBS=sqlite moves Jobs onto libSQL, and JOEHUB_BACKEND_JOURNAL=sqlite does the same for Journal. One flag does not move another area. The libSQL
// URL and token are JOEHUB_LIBSQL_URL and JOEHUB_LIBSQL_AUTH_TOKEN, then
// TURSO_DATABASE_URL and TURSO_AUTH_TOKEN. The Turso names do not select a
// backend. Sessions and devices stay on this store.
// An invalid JOEHUB_KEY_PREFIX never falls open onto the production key namespace.
function buildBase(env) {
  const prefix = readKeyPrefix(env);
  if (!prefix.ok) {
    const fail = async () => {
      throw new StoreError();
    };
    return {
      store: unavailableStore(),
      loginLimiter: { allow: fail },
      apiLimiter: { allow: fail },
    };
  }
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    const store = createUpstashStore({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
      prefix: prefix.prefix,
      env,
    });
    return {
      store,
      loginLimiter: createUpstashLimiter(store, "login", 5, 60_000),
      apiLimiter: createUpstashLimiter(store, "api", 60, 60_000),
    };
  }
  return {
    store: installMemoryJournal(installMemoryJobs(installMemoryFinance(installMemoryGrocery(installMemoryTasks(createStore()))))),
    loginLimiter: createLimiter(5),
    apiLimiter: createLimiter(60),
  };
}

function useSqliteMethods(store, sqlite, methods) {
  const next = { ...store };
  for (const name of methods) {
    const method = sqlite[name];
    next[name] = (...args) => method(...args);
  }
  return next;
}

export function createRuntime(env = process.env, options = {}) {
  const areas = readAreaBackends(env);
  const runtime = buildBase(env);
  if (!readKeyPrefix(env).ok) return runtime;
  const finish = (base) => ({ ...base, store: withVersions(base.store) });
  const tasksOn = areas.tasks === "sqlite";
  const groceryOn = areas.grocery === "sqlite";
  const financeOn = areas.finance === "sqlite";
  const jobsOn = areas.jobs === "sqlite";
  const journalOn = areas.journal === "sqlite";
  if (!tasksOn && !groceryOn && !financeOn && !jobsOn && !journalOn) return finish(runtime);
  const client = options.sqliteClient || options.tasksClient || options.groceryClient || options.financeClient;
  const sqlite = client
    ? createSqliteStore({ client, env })
    : createSqliteStore({ ...readLibsqlConfig(env), env });
  let store = runtime.store;
  if (tasksOn) store = useSqliteMethods(store, sqlite, TASK_METHODS);
  if (groceryOn) store = useSqliteMethods(store, sqlite, GROCERY_METHODS);
  if (financeOn) store = useSqliteMethods(store, sqlite, FINANCE_METHODS);
  if (jobsOn) store = useSqliteMethods(store, sqlite, JOBS_METHODS);
  if (journalOn) store = useSqliteMethods(store, sqlite, JOURNAL_METHODS);
  return finish({ ...runtime, store });
}

const globalKey = Symbol.for("joehub.web.memory");
const memory = globalThis[globalKey] || createRuntime(process.env);
globalThis[globalKey] = memory;

export const store = memory.store;
export const loginLimiter = memory.loginLimiter;
export const apiLimiter = memory.apiLimiter;
