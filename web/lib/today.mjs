/**
 * TD Today: the pure logic behind the Today screen (components/TodayScreen.tsx) and its one read, /api/today.
 *
 * - The hero shows one open task at a time, in the Tasks page's default order (lib/tasks-view.mjs): late first,
 *   then due today, coming up and no date; newest first inside each, ties by id.
 * - Grocery counts the items not yet checked off.
 * - The journal streak is the run of Detroit days with an entry that reaches today, or yesterday while today is
 *   still unwritten (lib/journal-streaks.mjs).
 * - The next interview is the soonest scheduled one (a job's `interviewAt`) that has not passed, on a job that is
 *   still open (no outcome). A date with no time counts for the whole of that Detroit day.
 *
 * Days are America/Detroit calendar dates as YYYY-MM-DD. Times are Detroit wall-clock HH:MM.
 */
import { detroitCalendarDate } from "./detroit-date.mjs";
import { streakSummary } from "./journal-streaks.mjs";
import { defaultOrder } from "./tasks-view.mjs";

const INTERVIEW = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?$/;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The interview tile fills as the day gets closer, over two weeks. */
export const INTERVIEW_HORIZON_DAYS = 14;
/** The streak tile fills toward the longest run, and toward a week until there is one. */
export const STREAK_FLOOR_DAYS = 7;

function list(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

/** Open tasks in the order the Tasks page lists them by default: late first, then today, coming up and no date. */
export function openTasksInOrder(tasks, now = Date.now()) {
  return defaultOrder(list(tasks), detroitCalendarDate(now));
}

/** How many tasks were finished today (a Detroit day), from the recently completed ones the task list carries. */
export function doneTodayCount(tasks, now = Date.now()) {
  const today = detroitCalendarDate(now);
  return list(tasks).filter((task) => task.status === "Done" && Number.isFinite(task.completedAt) && detroitCalendarDate(task.completedAt) === today).length;
}

/** Items left to get, and how far along the list is. An empty list is 0 left and 0 filled. */
export function groceryCount(items) {
  const rows = list(items).filter((item) => typeof item.name === "string");
  const left = rows.filter((item) => !item.checked).length;
  const total = rows.length;
  return { left, total, pct: total ? Math.round(((total - left) / total) * 100) : 0 };
}

/** The current journal streak in Detroit days, with how full the tile is. */
export function journalStreak(entries, now = Date.now()) {
  const summary = streakSummary(entries, now);
  const days = summary.current ? summary.current.length : 0;
  const longest = summary.longest ? summary.longest.length : 0;
  const goal = Math.max(STREAK_FLOOR_DAYS, longest);
  return { days, longest, todayPending: summary.todayPending, pct: Math.min(100, Math.round((days / goal) * 100)) };
}

function realDay(day) {
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

/**
 * Split a stored interview time into its Detroit date and optional time. Null for anything that is not a real
 * YYYY-MM-DD with an optional THH:MM (00:00 to 23:59).
 */
export function interviewParts(value) {
  const match = typeof value === "string" ? INTERVIEW.exec(value) : null;
  if (!match || !realDay(match[1])) return null;
  const time = match[2] || "";
  if (time) {
    const [hour, minute] = time.split(":").map(Number);
    if (hour > 23 || minute > 59) return null;
  }
  return { date: match[1], time };
}

/** Detroit wall-clock now, as { date, time }. */
export function detroitNow(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now));
  const pick = (type) => (parts.find((part) => part.type === type) || { value: "00" }).value;
  return { date: detroitCalendarDate(now), time: `${pick("hour")}:${pick("minute")}` };
}

/** Whether an interview is still ahead: a later day, or today with no time or a time not yet past. */
export function interviewAhead(value, now = Date.now()) {
  const parts = interviewParts(value);
  if (!parts) return false;
  const clock = detroitNow(now);
  if (parts.date !== clock.date) return parts.date > clock.date;
  return !parts.time || parts.time >= clock.time;
}

function dayCount(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

/**
 * The soonest upcoming interview on an open job, or null. Past interviews, closed jobs (any outcome) and bad
 * values are left out. Ties go to the earlier time, then the job id.
 */
export function nextInterview(jobs, now = Date.now()) {
  const today = detroitCalendarDate(now);
  let best = null;
  for (const job of list(jobs)) {
    if (job.outcome) continue;
    if (!interviewAhead(job.interviewAt, now)) continue;
    const parts = interviewParts(job.interviewAt);
    // A day with no time sorts first on its day ("2026-12-19" < "2026-12-19T09:00").
    const key = job.interviewAt;
    if (!best || key < best.at || (key === best.at && String(job.id) < best.id)) {
      best = { id: String(job.id), company: String(job.company || ""), title: String(job.title || ""), at: key, date: parts.date, time: parts.time };
    }
  }
  if (!best) return null;
  const days = dayCount(today, best.date);
  return { ...best, days, label: interviewLabel(best.at, today), pct: Math.max(8, Math.round(((INTERVIEW_HORIZON_DAYS - Math.min(days, INTERVIEW_HORIZON_DAYS)) / INTERVIEW_HORIZON_DAYS) * 100)) };
}

/** "Today, 10:00", "Tomorrow", "Fri, 10:00" within a week, "Dec 30, 14:30" after that. */
export function interviewLabel(value, today) {
  const parts = interviewParts(value);
  if (!parts) return "";
  const days = dayCount(today, parts.date);
  const [year, month, day] = parts.date.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const name = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days > 1 && days < 7 ? weekday : `${MONTHS[month - 1]} ${day}`;
  return parts.time ? `${name}, ${parts.time}` : name;
}

/** "Fri, Dec 19, 10:00": an absolute date, for the job's facts and its history line (which stays as written). */
export function interviewWhen(value) {
  const parts = interviewParts(value);
  if (!parts) return "";
  const [year, month, day] = parts.date.split("-").map(Number);
  const name = `${WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]}, ${MONTHS[month - 1]} ${day}`;
  return parts.time ? `${name}, ${parts.time}` : name;
}

/** "Oat milk, 2" is the item and its quantity: the part after the last comma, when there is a part before it. */
export function parseGroceryLine(line) {
  const text = String(line || "").trim();
  const at = text.lastIndexOf(",");
  if (at <= 0) return { name: text, quantity: "" };
  const name = text.slice(0, at).trim();
  const quantity = text.slice(at + 1).trim();
  // Only a part that starts with a digit is a quantity ("Eggs, 12"); "Salt, pepper" stays one name.
  if (!name || !/^\d/.test(quantity)) return { name: text, quantity: "" };
  return { name, quantity };
}

/** The money tile from Finance Now's snapshot (lib/now.mjs): Safe to spend and its per-day figure. */
export function moneyTile(now) {
  if (!now) return null;
  const safeCents = Number.isInteger(now.safeCents) ? now.safeCents : 0;
  const cashCents = Number.isInteger(now.cashCents) ? now.cashCents : 0;
  return {
    empty: Boolean(now.empty),
    safeCents,
    perDayCents: Number.isInteger(now.perDayCents) ? now.perDayCents : 0,
    days: Number.isInteger(now.days) ? now.days : 0,
    short: Boolean(now.short),
    pct: cashCents > 0 && safeCents > 0 ? Math.min(100, Math.round((safeCents / cashCents) * 100)) : 0,
  };
}
