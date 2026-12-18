import { readAreaBackends } from "./backend.mjs";
import { bearerToken, findPrincipal, hitRate, openBotClient, recordBotActivity } from "./bot-auth.mjs";
import { taskIngestFields, writeFoundRoles, writeInvestments } from "./ingest.mjs";
import { MAX_FOUND_PER_POST } from "./jobs.mjs";
import { detroitCalendarDate } from "./detroit-date.mjs";
import { MAX_ENTRY_CHARS } from "./journal.mjs";
import { isCalendarDate } from "./tasks.mjs";
import { readSourceId } from "./source-id.mjs";
import { createSqliteStore } from "./store-sqlite.mjs";
import { RECORD_TABLES, readRecords, saveRecords } from "./records.mjs";
import { ACCOUNT_TYPES, effective, ledgerAccountId } from "./finance.mjs";

// MA: the JoeHub connector. A minimal MCP server over streamable HTTP in its stateless form: each POST carries one
// JSON-RPC 2.0 message and gets one application/json reply. No sessions, no SSE, no SDK.
// Bots authenticate with their role token (the same tokens as /api/ingest).

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
// 128 KB fits a full batch of 200 Plaid transactions.
export const MCP_BODY_LIMIT = 128 * 1024;
export const LIST_TASKS_CAP = 100;
export const SAVE_TRANSACTIONS_CAP = 200;
export const SAVE_BALANCES_CAP = 100;
export const LIST_GROCERY_CAP = 200;
export const LIST_TRANSACTIONS_CAP = 300;
export const TRANSACTION_DAYS_DEFAULT = 30;
export const TRANSACTION_DAYS_MAX = 90;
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

// The one table to grow: each role names the tools it may see and call. A principal has one role.
export const MCP_ROLE_TOOLS = {
  "task-writer": ["add_task", "update_task", "list_tasks", "list_grocery", "add_grocery_item", "check_grocery_item", "add_journal_entry", "list_records", "save_records"],
  "finance-writer": ["save_transactions", "save_balances", "get_balances", "list_transactions", "list_records", "save_records"],
  "role-finder": ["post_roles", "list_records", "save_records"],
  "investments-feed": ["save_investments", "get_balances"],
  records: ["list_records", "save_records"],
  // Posty, on the shared connector only: leaves mail that needs Joe as an open loop for Cato's brief.
  mail: ["list_records", "save_records"],
};

// NR bot tables (web/lib/records.mjs) each role may read and write through list_records and save_records.
// Cato, as chief of staff, has every table; Ledger has the budget limits; a records token has every table.
// Ledger and Scout also have open loops, so a routine can leave Joe something for Cato's brief instead of a message.
export const MCP_ROLE_TABLES = {
  "task-writer": ["open_loops", "sell_items", "dream_items", "ideas", "budget_limits"],
  "finance-writer": ["budget_limits", "open_loops"],
  "role-finder": ["open_loops"],
  mail: ["open_loops"],
  records: Object.keys(RECORD_TABLES),
};

export function tablesForRole(role) {
  return (MCP_ROLE_TABLES[role] || []).filter((table) => RECORD_TABLES[table]);
}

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
              accountId: { type: "string", description: "Plaid account_id, as sent to save_balances (never a hub id like acct-...)." },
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
              id: { type: "string", description: "Plaid account_id as Plaid sends it, never a hub id (acct-...)." },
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
  get_balances: {
    area: "app",
    needs: "financeAccounts",
    description: "Read Joe's open accounts and their balances, as the Accounts screen shows them. Closed accounts are left out.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: getBalances,
  },
  list_transactions: {
    area: "app",
    needs: "financeBundle",
    description:
      `List transactions from the last ${TRANSACTION_DAYS_DEFAULT} days (or \`days\`, up to ${TRANSACTION_DAYS_MAX}), newest first, up to ${LIST_TRANSACTIONS_CAP}. ` +
      "Values are the ones Joe sees, his corrections included; corrected is true where he changed a row.",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: TRANSACTION_DAYS_MAX, description: `Optional, default ${TRANSACTION_DAYS_DEFAULT}. Counts today.` } },
      additionalProperties: false,
    },
    run: listTransactions,
  },
  post_roles: {
    area: "app",
    needs: "ingestRoles",
    description:
      `Post up to ${MAX_FOUND_PER_POST} job roles you found to the Jobs inbox. A listing link is required; a listing already in the hub is skipped ` +
      "and counted as a duplicate. Answers with {added, duplicates}.",
    inputSchema: {
      type: "object",
      properties: {
        roles: {
          type: "array",
          minItems: 1,
          maxItems: MAX_FOUND_PER_POST,
          items: {
            type: "object",
            properties: {
              company: { type: "string" },
              title: { type: "string" },
              link: { type: "string", description: "The listing's web link, http or https." },
              location: { type: "string" },
              pay: { type: "string" },
              arrangement: { type: "string", enum: ["remote", "hybrid", "onsite"] },
              fit: { type: "string", enum: ["strong", "good", "weak"] },
              description: { type: "string" },
              notes: { type: "string" },
            },
            required: ["company", "title", "link"],
            additionalProperties: false,
          },
        },
      },
      required: ["roles"],
      additionalProperties: false,
    },
    run: postRoles,
  },
  save_investments: {
    area: "app",
    needs: "financeSaveInvestments",
    description:
      "Save the whole investments snapshot. It replaces the one already saved, so always send everything. Money is whole cents; " +
      "dates are YYYY-MM-DD and times ISO 8601. Send plan as null when there is none.",
    inputSchema: {
      type: "object",
      properties: {
        asOf: { type: "string" },
        positions: {
          type: "array",
          maxItems: 200,
          items: {
            type: "object",
            properties: {
              accountId: { type: "string" },
              accountName: { type: "string" },
              name: { type: "string" },
              symbol: { type: "string" },
              valueCents: { type: "integer" },
              costCents: { type: "integer" },
              asOf: { type: "string" },
            },
            required: ["accountId", "name", "valueCents", "asOf"],
            additionalProperties: false,
          },
        },
        history: {
          type: "array",
          maxItems: 600,
          items: {
            type: "object",
            properties: { date: { type: "string" }, valueCents: { type: ["integer", "null"] }, contributedCents: { type: ["integer", "null"] } },
            required: ["date", "valueCents", "contributedCents"],
            additionalProperties: false,
          },
        },
        dividends: {
          type: "array",
          maxItems: 1000,
          items: {
            type: "object",
            properties: { date: { type: "string" }, name: { type: "string" }, amountCents: { type: "integer" } },
            required: ["date", "name", "amountCents"],
            additionalProperties: false,
          },
        },
        plan: {
          type: ["object", "null"],
          properties: {
            name: { type: "string" },
            summary: { type: "string" },
            updatedAt: { type: "string" },
            targets: {
              type: "array",
              maxItems: 20,
              items: {
                type: "object",
                properties: { label: { type: "string" }, targetPct: { type: "number" }, currentPct: { type: "number" } },
                required: ["label", "targetPct"],
                additionalProperties: false,
              },
            },
          },
          required: ["name", "updatedAt", "targets"],
          additionalProperties: false,
        },
      },
      required: ["asOf", "positions", "history", "dividends", "plan"],
      additionalProperties: false,
    },
    run: saveInvestments,
  },
  list_grocery: {
    area: "app",
    needs: "listGrocery",
    description: `List the grocery items not yet checked off, up to ${LIST_GROCERY_CAP}.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: listGrocery,
  },
  add_grocery_item: {
    area: "app",
    needs: "createGrocery",
    description:
      "Add an item to Joe's grocery list. With a sourceId you've used before, that item is updated instead. " +
      "Without one, an item already on the list (not checked off) under the same name is refused.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Up to 200 characters." },
        quantity: { type: "string", description: "Optional, for example 2 or 1 bag." },
        section: { type: "string", description: "Optional store section, for example Produce." },
        notes: { type: "string", description: "Optional." },
        sourceId: { type: "string", description: "Optional: your own stable id for this item." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    run: addGroceryItem,
  },
  check_grocery_item: {
    area: "app",
    needs: "checkGrocery",
    description: "Check an item off the grocery list, by the id list_grocery gives.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: checkGroceryItem,
  },
  list_records: {
    area: "records",
    description: "List the rows of one of Joe's tables (open loops, things to sell, dream list, ideas, budget limits). Only the tables your role may use are accepted.",
    inputSchema: {
      type: "object",
      properties: { table: { type: "string", enum: Object.keys(RECORD_TABLES) } },
      required: ["table"],
      additionalProperties: false,
    },
    run: listRecords,
  },
  save_records: {
    area: "records",
    description:
      "Add or change rows in one of Joe's tables, up to 100 at a time, all saved together or not at all. Send rows in upsert: a row with the id of an existing row changes only the fields you send; a row without an id is added. Money columns ending in _cents are whole cents. Dates are YYYY-MM-DD. Rows can't be deleted here; set a status instead.",
    inputSchema: {
      type: "object",
      properties: {
        table: { type: "string", enum: Object.keys(RECORD_TABLES) },
        upsert: { type: "array", items: { type: "object" }, description: "Rows to add or change. Columns per table: " + Object.entries(RECORD_TABLES).map(([name, spec]) => `${name} (${Object.keys(spec.columns).join(", ")}; ${spec.required} required to add)`).join("; ") },
      },
      required: ["table", "upsert"],
      additionalProperties: false,
    },
    run: saveRecordRows,
  },
  add_journal_entry: {
    area: "journal",
    description: `Save a check-in entry to Joe's journal, up to ${MAX_ENTRY_CHARS} characters. It is saved under your name.`,
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
    run: addJournalEntry,
  },
};

export function toolsForRole(role) {
  return (MCP_ROLE_TOOLS[role] || []).filter((name) => TOOLS[name]);
}

// Grok gives every bot the same connector, so the bots can share one token with the "bots" role. Each call then names
// its bot in a `bot` argument, and the call runs with that bot's own role and name, as if it had its own token.
export const SHARED_ROLE = "bots";
export const SHARED_BOTS = {
  Cato: "task-writer",
  Ledger: "finance-writer",
  Scout: "role-finder",
  Archer: "investments-feed",
  Sella: "records",
  Cela: "records",
  Bustler: "records",
  Posty: "mail",
};

function botsForTool(name) {
  return Object.keys(SHARED_BOTS).filter((bot) => toolsForRole(SHARED_BOTS[bot]).includes(name));
}

function sharedTools() {
  const names = [];
  for (const role of new Set(Object.values(SHARED_BOTS))) for (const name of toolsForRole(role)) if (!names.includes(name)) names.push(name);
  return names.map((name) => {
    const bots = botsForTool(name);
    const schema = TOOLS[name].inputSchema;
    return {
      name,
      description: `${TOOLS[name].description} Set bot to your own name (${bots.join(", ")}).`,
      inputSchema: {
        ...schema,
        properties: { bot: { type: "string", enum: bots, description: "Which bot is calling." }, ...schema.properties },
        required: ["bot", ...(schema.required || [])],
      },
    };
  });
}

// For the shared token: the bot named in the call, with its own role and name. Null when the name isn't one we know.
function sharedCaller(principal, args) {
  const bot = isPlainObject(args) && typeof args.bot === "string" ? args.bot.trim() : "";
  const match = Object.keys(SHARED_BOTS).find((name) => name.toLowerCase() === bot.toLowerCase());
  if (!match) return null;
  const rest = { ...args };
  delete rest.bot;
  return { principal: { ...principal, role: SHARED_BOTS[match], displayName: match }, args: rest };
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

// The hub adds its own prefix (acct-plaid-, fin-plaid-) to Plaid ids. A hub id sent back (acct-..., fin-...) would be
// prefixed again and saved as a second copy of the account, so it is refused instead.
const HUB_ID = /^(acct|fin)-/i;
const HUB_ID_MESSAGE =
  "Send Plaid's own ids, not hub ids (acct-... or fin-...). The hub adds its prefix itself, so a hub id would save a second copy. " +
  "Accounts Joe entered by hand are his to update; leave him an open loop with the new balance instead.";

function hubIdFields(list, key) {
  const fields = [];
  list.forEach((raw, index) => {
    if (!isPlainObject(raw)) return;
    for (const name of ["id", "accountId", "replaces"]) {
      if (typeof raw[name] === "string" && HUB_ID.test(raw[name].trim())) fields.push(`${key}[${index}].${name}`);
    }
  });
  return fields;
}

function readBatch(args, key, cap, read, now) {
  const extra = Object.keys(args).filter((name) => name !== key);
  if (extra.length) return { error: fieldsError(extra.sort()) };
  const list = args[key];
  if (!Array.isArray(list) || !list.length) return { error: fieldsError([key]) };
  if (list.length > cap) return { error: toolError(`Send at most ${cap} ${key} per call.`, { fields: [key], max: cap }) };
  const hub = hubIdFields(list, key);
  if (hub.length) return { error: toolError(HUB_ID_MESSAGE, { fields: hub }) };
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

const UNAVAILABLE = "The hub couldn't do that right now. Try again shortly.";

function extraFields(args, allowed) {
  return Object.keys(args).filter((key) => !allowed.includes(key)).sort();
}

// Reads hand back only what a bot needs, and nothing here logs what they return.
async function getBalances(ctx, args) {
  const extra = extraFields(args, []);
  if (extra.length) return fieldsError(extra);
  const snapshot = await ctx.appStore.financeAccounts(ctx.now);
  const accounts = (snapshot && Array.isArray(snapshot.accounts) ? snapshot.accounts : []).map((account) => {
    const out = {
      id: account.id,
      name: account.name,
      type: account.type,
      balanceCents: account.balanceCents,
      balanceAsOf: account.balanceAsOf || null,
      source: account.source,
    };
    if (account.group === "Hidden") out.hiddenFromNetWorth = true;
    return out;
  });
  return toolText(accounts.length === 1 ? "1 open account." : `${accounts.length} open accounts.`, { count: accounts.length, accounts });
}

function daysBefore(ymd, days) {
  const date = new Date(`${ymd}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

async function listTransactions(ctx, args) {
  const extra = extraFields(args, ["days"]);
  if (extra.length) return fieldsError(extra);
  const days = args.days == null ? TRANSACTION_DAYS_DEFAULT : args.days;
  if (!Number.isInteger(days) || days < 1 || days > TRANSACTION_DAYS_MAX) return fieldsError(["days"]);
  const today = detroitCalendarDate(ctx.now);
  const from = daysBefore(today, days - 1);
  const bundle = await ctx.appStore.financeBundle();
  const rows = (bundle && Array.isArray(bundle.transactions) ? bundle.transactions : [])
    .map(effective)
    .filter((row) => typeof row.date === "string" && row.date >= from && row.date <= today)
    .sort((left, right) => (left.date < right.date ? 1 : left.date > right.date ? -1 : (right.createdAt || 0) - (left.createdAt || 0)));
  const shown = rows.slice(0, LIST_TRANSACTIONS_CAP).map((row) => ({
    id: row.id,
    date: row.date,
    payee: row.payee,
    amountCents: row.amountCents,
    type: row.type,
    category: row.category ?? null,
    accountId: row.accountId || null,
    pending: row.pending === true,
    corrected: row.corrected,
    excluded: row.excluded === true,
  }));
  const more = rows.length > shown.length ? ` Showing the newest ${shown.length}.` : "";
  return toolText(`${rows.length} transactions from ${from} to ${today}.${more}`, { count: rows.length, from, to: today, transactions: shown });
}

async function postRoles(ctx, args) {
  const saved = await writeFoundRoles(ctx.appStore, args, ctx.principal, ctx.now);
  if (saved.status === 400) return fieldsError(saved.body.fields);
  if (saved.status !== 200) return toolError(UNAVAILABLE);
  const { added, duplicates } = saved.body;
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:post_roles", `jobs:roles added ${added}, duplicates ${duplicates}`, ctx.now);
  return toolText(`Posted roles: ${added} added, ${duplicates} already in the hub.`, { added, duplicates });
}

async function saveInvestments(ctx, args) {
  const saved = await writeInvestments(ctx.appStore, args);
  if (saved.status === 400) return fieldsError(saved.body.fields);
  if (saved.status !== 200) return toolError(UNAVAILABLE);
  const counts = `positions ${args.positions.length}, history ${args.history.length}, dividends ${args.dividends.length}`;
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:save_investments", `finance:investments ${counts}`, ctx.now);
  return toolText(`Saved the investments snapshot as of ${saved.body.asOf}. It replaced the previous one.`, saved.body);
}

function compactGrocery(item) {
  const out = { id: item.id, name: item.name };
  if (item.quantity) out.quantity = item.quantity;
  if (item.section) out.section = item.section;
  if (item.sourceId) out.sourceId = item.sourceId;
  return out;
}

function groceryName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

async function allGrocery(store) {
  const items = await store.listGrocery();
  return (Array.isArray(items) ? items : []).filter(Boolean);
}

function unchecked(items) {
  return items.filter((item) => !item.checked).sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0));
}

async function listGrocery(ctx, args) {
  const extra = extraFields(args, []);
  if (extra.length) return fieldsError(extra);
  const open = unchecked(await allGrocery(ctx.appStore));
  const shown = open.slice(0, LIST_GROCERY_CAP).map(compactGrocery);
  const more = open.length > shown.length ? ` Showing the first ${shown.length}.` : "";
  return toolText(open.length === 1 ? "1 item on the grocery list." : `${open.length} items on the grocery list.${more}`, { count: open.length, items: shown });
}

async function addGroceryItem(ctx, args) {
  // The grocery create checks the fields; this only adds the bot's duplicate rule on top.
  const extra = extraFields(args, ["name", "quantity", "section", "notes", "sourceId"]);
  if (extra.length) return fieldsError(extra);
  const items = await allGrocery(ctx.appStore);
  const sourceId = typeof args.sourceId === "string" ? args.sourceId.trim() : "";
  const known = sourceId && items.some((item) => item.sourceId === sourceId);
  if (!known && typeof args.name === "string") {
    const same = unchecked(items).find((item) => groceryName(item.name) === groceryName(args.name));
    if (same) return toolError(`"${same.name}" is already on the grocery list.`, { item: compactGrocery(same) });
  }
  let saved = await ctx.appStore.createGrocery(args, "", ctx.now, "");
  if (saved && saved.status === 400) return fieldsError([saved.body && saved.body.field ? saved.body.field : "body"]);
  if (!saved || (saved.status !== 201 && saved.status !== 200)) return toolError(UNAVAILABLE);
  // Re-adding an item that was checked off (same sourceId) puts it back on the list.
  if (saved.status === 200 && saved.body && saved.body.checked) {
    const back = await ctx.appStore.uncheckGrocery(saved.body.id, ctx.now);
    if (!back || back.status !== 200) return toolError(UNAVAILABLE);
    saved = { status: 200, body: back.body };
  }
  const updated = saved.status === 200;
  await recordBotActivity(ctx.client, ctx.principal.displayName, updated ? "mcp:update_grocery_item" : "mcp:add_grocery_item", `grocery:${saved.body.id}`, ctx.now);
  const sentence = updated ? `Updated "${saved.body.name}" on the grocery list (same sourceId).` : `Added "${saved.body.name}" to the grocery list.`;
  return toolText(sentence, { item: compactGrocery(saved.body), updated });
}

async function checkGroceryItem(ctx, args) {
  const extra = extraFields(args, ["id"]);
  if (extra.length) return fieldsError(extra);
  if (typeof args.id !== "string" || !args.id.trim()) return fieldsError(["id"]);
  const saved = await ctx.appStore.checkGrocery(args.id.trim(), ctx.now);
  if (saved && saved.status === 404) return toolError("No grocery item has that id. Use list_grocery to see the ids.", { fields: ["id"] });
  if (!saved || saved.status !== 200) return toolError(UNAVAILABLE);
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:check_grocery_item", `grocery:${saved.body.id}`, ctx.now);
  return toolText(`Checked off "${saved.body.name}".`, { item: compactGrocery(saved.body) });
}

async function addJournalEntry(ctx, args) {
  const extra = extraFields(args, ["text"]);
  if (extra.length) return fieldsError(extra);
  const saved = await ctx.store.createJournalEntry({ text: args.text }, ctx.now, ctx.principal.displayName);
  if (saved && saved.status === 400) return toolError(saved.body.detail, { fields: ["text"] });
  if (!saved || saved.status !== 201) return toolError(UNAVAILABLE);
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:add_journal_entry", `journal:${saved.body.id}`, ctx.now);
  return toolText(`Saved the check-in for ${saved.body.day}.`, { id: saved.body.id, day: saved.body.day });
}

function recordsTable(ctx, args) {
  const table = typeof args.table === "string" ? args.table : "";
  if (!RECORD_TABLES[table]) return { error: fieldsError(["table"]) };
  if (!tablesForRole(ctx.principal.role).includes(table)) return { error: toolError("not allowed") };
  return { table };
}

async function listRecords(ctx, args) {
  const extra = extraFields(args, ["table"]);
  if (extra.length) return fieldsError(extra);
  const picked = recordsTable(ctx, args);
  if (picked.error) return picked.error;
  const result = await readRecords(ctx.client, picked.table);
  if (result.status !== 200) return toolError(UNAVAILABLE);
  const rows = result.body.rows;
  return toolText(rows.length === 1 ? `1 row in ${picked.table}.` : `${rows.length} rows in ${picked.table}.`, { count: rows.length, rows });
}

async function saveRecordRows(ctx, args) {
  const extra = extraFields(args, ["table", "upsert"]);
  if (extra.length) return fieldsError(extra);
  const picked = recordsTable(ctx, args);
  if (picked.error) return picked.error;
  if (!Array.isArray(args.upsert) || !args.upsert.length) return fieldsError(["upsert"]);
  const result = await saveRecords(ctx.client, picked.table, { upsert: args.upsert }, ctx.principal.displayName, ctx.now);
  if (result.status === 400) return toolError(result.body.detail || `Check these fields: ${result.body.fields.join(", ")}.`, { fields: result.body.fields });
  if (result.status === 409) return toolError(result.body.detail);
  if (result.status !== 200) return toolError(UNAVAILABLE);
  const added = result.body.saved.filter((row) => row.created).length;
  const changed = result.body.saved.length - added;
  await recordBotActivity(ctx.client, ctx.principal.displayName, "mcp:save_records", `${picked.table} added ${added}, changed ${changed}`, ctx.now);
  return toolText(`Saved to ${picked.table}: ${added} added, ${changed} changed.`, { added, changed, ids: result.body.saved.map((row) => row.id) });
}

// Tasks and journal are on the hub database or not at all; the other areas go through the app's own store.
const DATABASE_AREAS = { tasks: "tasks not on the hub database yet", journal: "journal not on the hub database yet" };

async function callTool(ctx, params) {
  const name = params && typeof params.name === "string" ? params.name : "";
  let args = params && params.arguments != null ? params.arguments : {};
  if (ctx.principal.role === SHARED_ROLE) {
    if (!TOOLS[name]) return toolError("not allowed");
    const caller = sharedCaller(ctx.principal, args);
    if (!caller) return toolError(`Set bot to your own name: ${botsForTool(name).join(", ")}.`, { fields: ["bot"] });
    ctx.principal = caller.principal;
    args = caller.args;
  }
  if (!toolsForRole(ctx.principal.role).includes(name)) return toolError("not allowed");
  const tool = TOOLS[name];
  if (!isPlainObject(args)) return fieldsError(["arguments"]);
  if (DATABASE_AREAS[tool.area]) {
    let areas;
    try {
      areas = readAreaBackends(ctx.env);
    } catch {
      areas = {};
    }
    if (areas[tool.area] !== "sqlite") return toolError(DATABASE_AREAS[tool.area]);
    ctx.store = createSqliteStore({ client: ctx.client, env: ctx.env });
  } else if (tool.area === "records") {
    // The bot tables live only in the hub database, which the connector already has open.
  } else if (tool.area === "finance") {
    // Finance writes go through the app's own store, Upstash or libSQL per JOEHUB_BACKEND_FINANCE.
    if (!ctx.appStore || typeof ctx.appStore.financeLedgerTransactions !== "function") return toolError("Finance isn't available right now.");
    ctx.financeStore = ctx.appStore;
  } else if (!ctx.appStore || typeof ctx.appStore[tool.needs] !== "function") {
    // Grocery, jobs, investments and finance reads: whichever backend each area is on, through the app's store.
    return toolError("That part of the hub isn't available right now.");
  }
  try {
    return await tool.run(ctx, args);
  } catch {
    return toolError(UNAVAILABLE);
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
    if (ctx.principal.role === SHARED_ROLE) return rpcResult(id, { tools: sharedTools() });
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
 * `appStore` is the app's store (lib/store.mjs), so finance, grocery, jobs and investments tools use wherever each area lives.
 * `financeStore` is the older name for it and still accepted.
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
    const ctx = { client, env, now, principal, appStore: input.appStore || input.financeStore || null };
    return { status: 200, body: await dispatch(ctx, message) };
  } finally {
    if (opened) opened.close();
  }
}
