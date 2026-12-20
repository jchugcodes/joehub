/**
 * TG2 Tasks: the pure ordering behind the Tasks page (app/tasks/page.tsx) and Today's hero (lib/today.mjs).
 *
 * - Late items come first: an open task whose due date is before today (America/Detroit), oldest due date first.
 * - The default view groups open tasks by when they are due: Late, Today, Coming up (soonest first), then No date.
 * - Inside a group, and for the tasks that are not late, the chosen order holds: newest first (the default) or
 *   oldest first, by when the task was made, ties by id.
 * - Status and List groupings keep their own groups, with late items first inside each.
 *
 * Days are Detroit calendar dates as YYYY-MM-DD, so plain string comparison orders them.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 24 * 60 * 60 * 1000;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

function due(task) {
  return task && typeof task.dueDate === "string" && YMD.test(task.dueDate) ? task.dueDate : "";
}

function open(task) {
  return Boolean(task) && task.status !== "Done";
}

/** True when an open task's due date is before today. */
export function isLate(task, today) {
  const date = due(task);
  return open(task) && Boolean(date) && date < today;
}

/** Whole days between two calendar dates (b minus a). */
export function daysBetween(a, b) {
  const left = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)));
  const right = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)));
  return Math.round((right - left) / DAY_MS);
}

/** By when the task was made, in the chosen direction, ties by id so the order never wobbles. */
export function byCreated(order = "newest") {
  const dir = order === "oldest" ? 1 : -1;
  return (left, right) => dir * ((left.createdAt || 0) - (right.createdAt || 0)) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function byDue(order) {
  const created = byCreated(order);
  return (left, right) => (due(left) < due(right) ? -1 : due(left) > due(right) ? 1 : created(left, right));
}

/** Late tasks first (oldest due date first), then everything else in the chosen order. */
export function lateFirst(tasks, today, order = "newest") {
  const rows = (Array.isArray(tasks) ? tasks : []).filter(Boolean);
  const late = rows.filter((task) => isLate(task, today)).sort(byDue(order));
  const rest = rows.filter((task) => !isLate(task, today)).sort(byCreated(order));
  return [...late, ...rest];
}

/**
 * The default view: open tasks by when they are due. Empty groups are left out.
 * Returns [{ key, label, items }] in the order Late, Today, Coming up, No date.
 */
export function dueGroups(tasks, today, order = "newest") {
  const rows = (Array.isArray(tasks) ? tasks : []).filter(open);
  const groups = [
    { key: "late", label: "Late", items: rows.filter((task) => isLate(task, today)).sort(byDue(order)) },
    { key: "today", label: "Today", items: rows.filter((task) => due(task) === today).sort(byCreated(order)) },
    { key: "soon", label: "Coming up", items: rows.filter((task) => due(task) > today).sort(byDue(order)) },
    { key: "none", label: "No date", items: rows.filter((task) => !due(task)).sort(byCreated(order)) },
  ];
  return groups.filter((group) => group.items.length);
}

/** Open tasks in the default view's order, as one list (Today's hero walks it one at a time). */
export function defaultOrder(tasks, today, order = "newest") {
  return dueGroups(tasks, today, order).flatMap((group) => group.items);
}

/**
 * The short when-line for a row: "3 days late", "1 day late", "Today", "Tomorrow", or "Dec 24".
 * Empty when there is no due date. A finished task just shows its date.
 */
export function dueText(task, today) {
  const date = due(task);
  if (!date) return "";
  if (open(task)) {
    if (date < today) {
      const days = daysBetween(date, today);
      return `${days} ${days === 1 ? "day" : "days"} late`;
    }
    if (date === today) return "Today";
    if (daysBetween(today, date) === 1) return "Tomorrow";
  }
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  return `${MONTHS[month - 1]} ${day}`;
}
