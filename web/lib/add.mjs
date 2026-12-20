/**
 * TD: the Add sheet's one request per kind, through each area's existing create API. Pure, so it is tested
 * without a browser (tests/today.test.mjs).
 * - Task: POST /api/tasks { title, dueDate? } with an idempotency key, as the Tasks page sends it.
 * - Grocery: POST /api/grocery { name, quantity? } with an idempotency key. "Oat milk, 2" is the item and its quantity.
 * - Journal: POST /api/journal/notes { text }, as the Journal page sends it.
 * - Job: POST /api/jobs { company, title }: a job needs both, so the sheet asks for the role on a second line.
 */
import { parseGroceryLine } from "./today.mjs";

export const ADD_KINDS = ["Task", "Grocery", "Journal", "Job"];
export const ADD_LABEL = { Task: "Add task", Grocery: "Add item", Journal: "Add entry", Job: "Add job" };
export const ADD_HREF = { Task: "/tasks", Grocery: "/grocery", Journal: "/journal", Job: "/jobs" };
export const ADD_DONE = { Task: "Task added", Grocery: "Added to Grocery", Journal: "Entry saved", Job: "Job added" };

export function addRequest(kind, { text = "", role = "", dueToday = false, today = "" } = {}) {
  const clean = String(text || "").trim();
  if (kind === "Grocery") {
    const item = parseGroceryLine(clean);
    return { url: "/api/grocery", idempotent: true, body: item.quantity ? { name: item.name, quantity: item.quantity } : { name: item.name } };
  }
  if (kind === "Journal") return { url: "/api/journal/notes", idempotent: false, body: { text: clean } };
  if (kind === "Job") return { url: "/api/jobs", idempotent: false, body: { company: clean, title: String(role || "").trim() } };
  return { url: "/api/tasks", idempotent: true, body: dueToday && today ? { title: clean, dueDate: today } : { title: clean } };
}
