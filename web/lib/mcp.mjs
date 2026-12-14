import { readAreaBackends } from "./backend.mjs";
import { bearerToken, findPrincipal, hitRate, openBotClient, recordBotActivity } from "./bot-auth.mjs";
import { taskIngestFields } from "./ingest.mjs";
import { isCalendarDate } from "./tasks.mjs";
import { readSourceId } from "./source-id.mjs";
import { createSqliteStore } from "./store-sqlite.mjs";

// MA: the JoeHub connector. A minimal MCP server over streamable HTTP in its stateless form: each POST carries one
// JSON-RPC 2.0 message and gets one application/json reply. No sessions, no SSE, no SDK.
// Bots authenticate with their role token (the same tokens as /api/ingest).

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MCP_BODY_LIMIT = 64 * 1024;
export const LIST_TASKS_CAP = 100;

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
  ctx.store = createSqliteStore({ client: ctx.client, env: ctx.env });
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
    const ctx = { client, env, now, principal };
    return { status: 200, body: await dispatch(ctx, message) };
  } finally {
    if (opened) opened.close();
  }
}
