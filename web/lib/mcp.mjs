import { readAreaBackends } from "./backend.mjs";
import { bearerToken, findPrincipal, hitRate, openBotClient, recordBotActivity } from "./bot-auth.mjs";
import { taskIngestFields } from "./ingest.mjs";
import { isCalendarDate } from "./tasks.mjs";
import { readSourceId } from "./source-id.mjs";
import { createSqliteStore } from "./store-sqlite.mjs";
import { ACCOUNT_TYPES, ledgerAccountId } from "./finance.mjs";

// MA: the JoeHub connector. A minimal MCP server over streamable HTTP in its stateless form: each POST carries one
// JSON-RPC 2.0 message and gets one application/json reply. No sessions, no SSE, no SDK.
// Bots authenticate with their role token (the same tokens as /api/ingest).

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
// 128 KB fits a full batch of 200 Plaid transactions.
export const MCP_BODY_LIMIT = 128 * 1024;
export const LIST_TASKS_CAP = 100;
export const SAVE_TRANSACTIONS_CAP = 200;
export const SAVE_BALANCES_CAP = 100;
const MAX_CENTS = 100_000_000;
const PLAID_ID = /^[A-Za-z0-9_-]{1,64}$/;

const TASK_EDIT_FIELDS = ["title", "notes", "dueDate", "priority", "status", "project"];

const TASK_PROPERTIES = {
  title: { type: "string", description: "Short task title, up to 200 characters." },
  notes: { type: "string", description: "Optional notes, up to 4000 characters." },
  dueDate: { type: "string", description: "Optional due date as YYYY-MM-DD." },
  priority: { type: "string", enum: ["High", "Medium", "Low"] },
  status: { type: "string", enum: ["To do", "Doing", "Blocked"], description: "Done is for Joe to set in the app." },
  project: { type: "string", description: "Optional list name, for example Home. Matches an existing list by name." },
};

const SOURCE_ID = {
  type: "string",
  description: "Your own stable id for this task. Sending the same sourceId again updates that task instead of adding a second one.",
};

// The one table to grow for MB to ME: each role names the tools it may see and call.
export const MCP_ROLE_TOOLS = {
  "task-writer": ["add_task", "update_task", "list_tasks"],
  "finance-writer": ["save_transactions", "save_balances"],
};

// Plaid account types and subtypes, mapped onto the app's account types. Anything else is saved as "other".
const PLAID_ACCOUNT_TYPES = {
  depository: "checking",
  "money market": "savings",
  cd: "savings",
  credit: "credit card",
  "credit card": "credit card",
  investment: "investment",
  "401k": "retirement",
  ira: "retirement",
  roth: "retirement",
  mortgage: "loan",
};

const TOOLS = {
  add_task: {
    area: "tasks",
    description: "Add a task to Joe's Tasks. If a task with the same sourceId already exists, it is updated instead.",
    inputSchema: {
      type: "object",
      properties: { ...TASK_PROPERTIES, sourceId: SOURCE_ID },
      required: ["title", "sourceId"],
      additionalProperties: false,
    },
    run: addTask,
  },
  update_task: {
    area: "tasks",
    description: "Change a task you added, found by its sourceId. Send only the fields to change; an empty string clears a field.",
    inputSchema: {
      type: "object",
      properties: { sourceId: SOURCE_ID, ...TASK_PROPERTIES },
      required: ["sourceId"],
      additionalProperties: false,
    },
    run: updateTask,
  },
  list_tasks: {
    area: "tasks",
    description: `List Joe's open (not done) tasks, up to ${LIST_TASKS_CAP}. Optionally only those due on or before a date.`,
    inputSchema: {
      type: "object",
      properties: { due_by: { type: "string", description: "Optional YYYY-MM-DD. Only tasks with a due date on or before it." } },
      additionalProperties: false,
    },
    run: listTasks,
  },
  save_transactions: {
    area: "finance",
    description:
      `Save up to ${SAVE_TRANSACTIONS_CAP} bank transactions from Plaid. Saving the same id again updates that transaction instead of adding a second one, ` +
      "and Joe's own corrections still show. Save the accounts with save_balances first.",
    inputSchema: {
      type: "object",
      properties: {
        transactions: {
          type: "array",
          maxItems: SAVE_TRANSACTIONS_CAP,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Plaid transaction_id." },
              accountId: { type: "string", description: "Plaid account_id, as sent to save_balances." },
              date: { type: "string", description: "YYYY-MM-DD." },
              name: { type: "string" },
              amount: { type: "number", description: "Dollars with Plaid's sign: positive is money out, negative is money in. Not zero." },
              pending: { type: "boolean" },
              merchant: { type: "string", description: "Optional merchant name. Shown instead of name when given." },
              category: { type: "string", description: "Optional. Used when it matches one of Joe's categories." },
              replaces: { type: "string", description: "Optional pending_transaction_id: the pending transaction this posted one replaces." },
              transfer: { type: "boolean", description: "True for money moving between Joe's own accounts or paying a card or loan. Plaid categories starting TRANSFER or LOAN_PAYMENTS count as transfers too. Transfers never count as spending or income." },
            },
            required: ["id", "accountId", "date", "name", "amount"],
            additionalProperties: false,
          },
        },
      },
      required: ["transactions"],
      additionalProperties: false,
    },
    run: saveTransactions,
  },
  save_balances: {
    area: "finance",
    description:
      `Save up to ${SAVE_BALANCES_CAP} accounts and their current balances from Plaid. Saving the same id again updates that account. ` +
      "Cards and loans take the amount owed as a positive number.",
    inputSchema: {
      type: "object",
      properties: {
        accounts: {
          type: "array",
          maxItems: SAVE_BALANCES_CAP,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Plaid account_id." },
              name: { type: "string" },
              type: { type: "string", description: "checking, savings, credit card, loan, student, brokerage, retirement, investment, or a Plaid type. Others save as other." },
              institution: { type: "string" },
              mask: { type: "string", description: "Last 4 digits only." },
              balance: { type: "number", description: "Current balance in dollars. Or send balanceCents." },
              balanceCents: { type: "integer" },
              asOf: { type: "string", description: "Optional time of the balance, ISO 8601. Defaults to now." },
            },
            required: ["id", "name", "type"],
            additionalProperties: false,
          },
        },
      },
      required: ["accounts"],
      additionalProperties: false,
    },
    run: saveBalances,
  },
};

export function toolsForRole(role) {
  return (MCP_ROLE_TOOLS[role] || []).filter((name) => TOOLS[name]);
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } };
}

function toolText(sentence, data, isError = false) {
  const text = data === undefined ? sentence : `${sentence}\n${JSON.stringify(data)}`;
  const result = { content: [{ type: "text", text }] };
  if (isError) result.isError = true;
  return result;
}

function toolError(sentence, data) {
  return toolText(sentence, data, true);
}

function fieldsError(fields) {
  return toolError(`Check these fields: ${fields.join(", ")}.`, { fields });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function compactTask(task, listNames) {
  const out = { id: task.id, title: task.title, status: task.status };
  if (task.dueDate) out.dueDate = task.dueDate;
  if (task.priority) out.priority = task.priority;
  if (task.project) out.list = listNames.get(task.project) || task.project;
  if (task.sourceId) out.sourceId = task.sourceId;
  return out;
}

// A bot writes a list by name; the app files tasks under a list by its id. A name that matches no list stays as text.
async function projectToListId(store, args) {
  if (typeof args.project !== "string" || !args.project.trim()) return args;
  const wanted = args.project.trim().toLowerCase();
  const lists = await store.listLists();
  const found = lists.find((list) => String(list.name).trim().toLowerCase() === wanted);
  return found ? { ...args, project: found.id } : args;
}

async function addTask(ctx, args) {
  const fields = taskIngestFields(args);
  if (!Object.prototype.hasOwnProperty.call(args, "sourceId") || !readSourceId(args.sourceId).sourceId) fields.push("sourceId");
  if (fields.length) return fieldsError([...new Set(fields)].sort());
  const body = await projectToListId(ctx.store, args);
  const saved = await ctx.store.createTask(body, "", ctx.now, "");
  if (saved && saved.status === 400) return fieldsError([saved.body && saved.body.field ? saved.body.field : "body"]);
  if (!saved || (saved.status !== 201 && saved.status !== 200)) return toolError("The hub couldn't save that right now. Try again shortly.");
  const updated = saved.status === 200;
  await recordBotActivity(ctx.client, ctx.principal.displayName, updated ? "mcp:update_task" : "mcp:add_task", `tasks:${saved.body.id}`, ctx.now);
  const sentence = updated ? `Updated the task "${saved.body.title}" (same sourceId).` : `Added the task "${saved.body.title}".`;
  return toolText(sentence, { task: compactTask(saved.body, new Map()), updated });
}

async function updateTask(ctx, args) {
  const fields = [];
  for (const key of Object.keys(args)) {
    if (key !== "sourceId" && !TASK_EDIT_FIELDS.includes(key)) fields.push(key);
  }
  const source = readSourceId(args.sourceId);
  if (!source.ok || !source.sourceId) fields.push("sourceId");
  if (args.status === "Done") fields.push("status");
  const patch = {};
  for (const key of TASK_EDIT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(args, key)) patch[key] = args[key];
  }
  if (!fields.length && !Object.keys(patch).length) return toolError("Send at least one field to change.", { fields: TASK_EDIT_FIELDS });
  if (fields.length) return fieldsError([...new Set(fields)].sort());
  const found = await ctx.client.execute({ sql: "SELECT id FROM tasks WHERE source_id = ? LIMIT 1", args: [source.sourceId] });
  const id = found.rows[0] ? String(found.rows[0].id) : "";
  if (!id) return toolError("No task has that sourceId. Use add_task to add it.", { fields: ["sourceId"] });
  const saved = await ctx.store.patchTask(id, await projectToListId(ctx.store, patch), ctx.now);
  if (saved && saved.status === 400) return fieldsError([saved.body && saved.body.field ? saved.body.field : "body"]);
  if (saved && saved.status === 404) return toolError("No task has that sourceId. Use add_task to add it.", { fields: ["sourceId"] });
  if (!saved || saved.status !== 200) return toolError("The hub couldn't save that right now. Try again shortly.");
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:update_task", `tasks:${saved.body.id}`, ctx.now);
  return toolText(`Updated the task "${saved.body.title}".`, { task: compactTask(saved.body, new Map()) });
}

async function listTasks(ctx, args) {
  const extra = Object.keys(args).filter((key) => key !== "due_by");
  if (extra.length) return fieldsError(extra.sort());
  const dueBy = args.due_by == null || args.due_by === "" ? "" : args.due_by;
  if (dueBy && (typeof dueBy !== "string" || !isCalendarDate(dueBy))) return fieldsError(["due_by"]);
  const all = await ctx.store.listUnfinishedTasks(ctx.now);
  let open = all.filter((task) => task && task.status !== "Done");
  if (dueBy) {
    open = open
      .filter((task) => task.dueDate && task.dueDate <= dueBy)
      .sort((left, right) => (left.dueDate < right.dueDate ? -1 : left.dueDate > right.dueDate ? 1 : 0));
  }
  const lists = await ctx.store.listLists();
  const names = new Map(lists.map((list) => [String(list.id), String(list.name)]));
  const shown = open.slice(0, LIST_TASKS_CAP).map((task) => compactTask(task, names));
  const scope = dueBy ? ` due by ${dueBy}` : "";
  const more = open.length > shown.length ? ` Showing the first ${shown.length}.` : "";
  const sentence = open.length === 1 ? `1 open task${scope}.` : `${open.length} open tasks${scope}.${more}`;
  return toolText(sentence, { count: open.length, tasks: shown });
}

/** Dollars to whole cents, half away from zero. 12.345 is 1235 cents; float noise like 1234.4999999 is ignored. */
export function dollarsToCents(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const cents = Math.round(Number((Math.abs(value) * 100).toFixed(6)));
  return value < 0 ? -cents : cents;
}

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, max);
}

// Plaid's own categories for money moving between Joe's accounts or paying down a card or loan.
const TRANSFER_CATEGORY = /^(transfer|loan[ _]payments|credit[ _]card[ _]payment)/i;

function readTransaction(raw, at, fields) {
  const bad = (key) => fields.push(`${at}.${key}`);
  if (!isPlainObject(raw)) {
    fields.push(at);
    return null;
  }
  const allowed = ["id", "accountId", "date", "name", "amount", "pending", "merchant", "category", "replaces", "transfer"];
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) bad(key);
  if (typeof raw.id !== "string" || !PLAID_ID.test(raw.id)) bad("id");
  if (typeof raw.accountId !== "string" || !PLAID_ID.test(raw.accountId)) bad("accountId");
  if (typeof raw.date !== "string" || !isCalendarDate(raw.date)) bad("date");
  const name = cleanText(raw.name, 80);
  if (!name) bad("name");
  const cents = dollarsToCents(raw.amount);
  if (cents == null || cents === 0 || Math.abs(cents) > MAX_CENTS) bad("amount");
  if (raw.pending != null && typeof raw.pending !== "boolean") bad("pending");
  if (raw.merchant != null && typeof raw.merchant !== "string") bad("merchant");
  if (raw.category != null && typeof raw.category !== "string") bad("category");
  if (raw.transfer != null && typeof raw.transfer !== "boolean") bad("transfer");
  if (raw.replaces != null && raw.replaces !== "" && (typeof raw.replaces !== "string" || !PLAID_ID.test(raw.replaces))) bad("replaces");
  return {
    plaidId: raw.id,
    replaces: typeof raw.replaces === "string" ? raw.replaces : "",
    payee: cleanText(raw.merchant, 80) || name,
    date: raw.date,
    cents: Math.abs(cents || 0),
    moneyIn: cents < 0,
    category: typeof raw.category === "string" ? raw.category : null,
    accountId: ledgerAccountId(raw.accountId),
    pending: raw.pending === true,
    transfer: raw.transfer === true || (typeof raw.category === "string" && TRANSFER_CATEGORY.test(raw.category.trim())),
  };
}

function accountType(value) {
  const type = cleanText(value, 40).toLowerCase().replace(/_/g, " ");
  if (ACCOUNT_TYPES.includes(type) && type !== "owed") return type;
  return PLAID_ACCOUNT_TYPES[type] || "other";
}

function readBalance(raw, at, fields, now) {
  const bad = (key) => fields.push(`${at}.${key}`);
  if (!isPlainObject(raw)) {
    fields.push(at);
    return null;
  }
  const allowed = ["id", "name", "type", "institution", "mask", "balance", "balanceCents", "asOf"];
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) bad(key);
  if (typeof raw.id !== "string" || !PLAID_ID.test(raw.id)) bad("id");
  const name = cleanText(raw.name, 80);
  if (!name) bad("name");
  if (typeof raw.type !== "string" || !raw.type.trim()) bad("type");
  if (raw.institution != null && (typeof raw.institution !== "string" || raw.institution.trim().length > 80)) bad("institution");
  if (raw.mask != null && raw.mask !== "" && (typeof raw.mask !== "string" || !/^\d{4}$/.test(raw.mask))) bad("mask");
  let balanceCents = null;
  if (raw.balanceCents != null) {
    if (Number.isInteger(raw.balanceCents)) balanceCents = raw.balanceCents;
    else bad("balanceCents");
  } else if (raw.balance != null) {
    balanceCents = dollarsToCents(raw.balance);
    if (balanceCents == null) bad("balance");
  } else bad("balance");
  if (balanceCents != null && Math.abs(balanceCents) > MAX_CENTS) bad(raw.balanceCents != null ? "balanceCents" : "balance");
  let balanceAsOf = now;
  if (raw.asOf != null && raw.asOf !== "") {
    const parsed = typeof raw.asOf === "string" ? Date.parse(raw.asOf) : NaN;
    if (Number.isFinite(parsed)) balanceAsOf = parsed;
    else bad("asOf");
  }
  return {
    plaidId: raw.id,
    name,
    type: accountType(raw.type),
    institution: typeof raw.institution === "string" ? cleanText(raw.institution, 80) : "",
    mask: typeof raw.mask === "string" ? raw.mask : "",
    balanceCents: balanceCents || 0,
    balanceAsOf,
  };
}

function readBatch(args, key, cap, read, now) {
  const extra = Object.keys(args).filter((name) => name !== key);
  if (extra.length) return { error: fieldsError(extra.sort()) };
  const list = args[key];
  if (!Array.isArray(list) || !list.length) return { error: fieldsError([key]) };
  if (list.length > cap) return { error: toolError(`Send at most ${cap} ${key} per call.`, { fields: [key], max: cap }) };
  const fields = [];
  const items = list.map((raw, index) => read(raw, `${key}[${index}]`, fields, now));
  if (fields.length) return { error: fieldsError(fields) };
  return { items };
}

function countsSentence(counts, noun) {
  return `Saved ${noun}: ${counts.added} added, ${counts.updated} updated, ${counts.unchanged} unchanged.`;
}

async function saveTransactions(ctx, args) {
  const batch = readBatch(args, "transactions", SAVE_TRANSACTIONS_CAP, readTransaction, ctx.now);
  if (batch.error) return batch.error;
  const saved = await ctx.financeStore.financeLedgerTransactions(batch.items, ctx.now);
  if (saved && saved.status === 400) {
    return toolError("These transactions name accounts the hub doesn't have yet. Save them with save_balances first.", { fields: saved.body.fields });
  }
  if (!saved || saved.status !== 200) return toolError("The hub couldn't save that right now. Try again shortly.");
  const counts = saved.body;
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:save_transactions", `finance:transactions added ${counts.added}, updated ${counts.updated}, unchanged ${counts.unchanged}`, ctx.now);
  return toolText(countsSentence(counts, "transactions"), counts);
}

async function saveBalances(ctx, args) {
  const batch = readBatch(args, "accounts", SAVE_BALANCES_CAP, readBalance, ctx.now);
  if (batch.error) return batch.error;
  const saved = await ctx.financeStore.financeLedgerBalances(batch.items, ctx.now);
  if (!saved || saved.status !== 200) return toolError("The hub couldn't save that right now. Try again shortly.");
  const counts = saved.body;
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:save_balances", `finance:accounts added ${counts.added}, updated ${counts.updated}, unchanged ${counts.unchanged}`, ctx.now);
  return toolText(countsSentence(counts, "accounts"), counts);
}

async function callTool(ctx, params) {
  const name = params && typeof params.name === "string" ? params.name : "";
  if (!toolsForRole(ctx.principal.role).includes(name)) return toolError("not allowed");
  const tool = TOOLS[name];
  const args = params.arguments == null ? {} : params.arguments;
  if (!isPlainObject(args)) return fieldsError(["arguments"]);
  if (tool.area === "tasks") {
    let areas;
    try {
      areas = readAreaBackends(ctx.env);
    } catch {
      areas = {};
    }
    if (areas.tasks !== "sqlite") return toolError("tasks not on the hub database yet");
  }
  if (tool.area === "finance") {
    // Finance writes go through the app's own store, Upstash or libSQL per JOEHUB_BACKEND_FINANCE.
    if (!ctx.financeStore || typeof ctx.financeStore.financeLedgerTransactions !== "function") return toolError("Finance isn't available right now.");
  } else ctx.store = createSqliteStore({ client: ctx.client, env: ctx.env });
  try {
    return await tool.run(ctx, args);
  } catch {
    return toolError("The hub couldn't do that right now. Try again shortly.");
  }
}

function pickVersion(params) {
  const asked = params && typeof params.protocolVersion === "string" ? params.protocolVersion : "";
  return MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
}

async function dispatch(ctx, message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: pickVersion(params),
      capabilities: { tools: {} },
      serverInfo: { name: "joehub", version: process.env.NEXT_PUBLIC_JOEHUB_VERSION || "dev" },
      instructions: "JoeHub is Joe's personal hub. Use only the tools listed for your token.",
    });
  }
  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") {
    const tools = toolsForRole(ctx.principal.role).map((name) => ({
      name,
      description: TOOLS[name].description,
      inputSchema: TOOLS[name].inputSchema,
    }));
    return rpcResult(id, { tools });
  }
  if (method === "tools/call") return rpcResult(id, await callTool(ctx, params));
  return rpcError(id, -32601, "Method not found");
}

function validId(id) {
  return typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

/**
 * One connector request. Returns { status, body } where body is a JSON-RPC message, or null for 202.
 * `pathToken` is the /api/mcp/<token> fallback; the Authorization header wins when both are present.
 * `financeStore` is the app's store (lib/store.mjs), so finance tools write wherever Finance lives.
 */
export async function handleMcp(input = {}) {
  const env = input.env || process.env;
  const headers = input.headers instanceof Headers ? input.headers : new Headers(input.headers || {});
  const now = typeof input.now === "number" ? input.now : Date.now();
  const presented = bearerToken(headers) || (typeof input.pathToken === "string" ? input.pathToken.trim() : "");
  const opened = input.client ? null : await openBotClient(env);
  const client = input.client || opened;
  if (!client) return { status: 503, body: rpcError(null, -32603, "unavailable") };
  try {
    const principal = await findPrincipal(client, presented);
    if (!principal || !principal.role) return { status: 401, body: rpcError(null, -32001, "authentication required") };
    const rate = await hitRate(client, principal.id, now, input.limit, input.windowMs);
    if (rate.limited) return { status: 429, body: rpcError(null, -32002, "Too many requests."), retryAfter: rate.retryAfter };
    const raw = input.rawBody;
    if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MCP_BODY_LIMIT) {
      return { status: 400, body: rpcError(null, -32600, "Request is too large.") };
    }
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return { status: 400, body: rpcError(null, -32700, "Parse error") };
    }
    if (Array.isArray(message)) return { status: 400, body: rpcError(null, -32600, "Batches aren't supported. Send one request per POST.") };
    if (!isPlainObject(message) || message.jsonrpc !== "2.0") return { status: 400, body: rpcError(null, -32600, "Invalid Request") };
    // A notification (no id) or a client's reply to us needs no answer.
    if (!Object.prototype.hasOwnProperty.call(message, "id") || typeof message.method !== "string") {
      return { status: 202, body: null };
    }
    if (!validId(message.id)) return { status: 400, body: rpcError(null, -32600, "Invalid Request") };
    const ctx = { client, env, now, principal, financeStore: input.financeStore || null };
    return { status: 200, body: await dispatch(ctx, message) };
  } finally {
    if (opened) opened.close();
  }
}
