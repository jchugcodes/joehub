/**
 * LC: streaks and a recent-days trend from Joe's saved journal entries, and nothing else. A day counts when it
 * has at least one entry; sample check-ins never count. Days are America/Detroit calendar keys ("2026-03-08").
 * Day arithmetic is done on the keys as plain calendar dates (UTC midnights), never on clock hours, so DST
 * change days, month ends and year ends need no special case. A day with no entry is a gap: nothing is
 * filled in or guessed.
 */

import { detroitCalendarDate } from "./detroit-date.mjs";

const KEY = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(key) {
  const [y, m, d] = key.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}

function keyOf(number) {
  return new Date(number * 86400000).toISOString().slice(0, 10);
}

export function addDays(key, count) {
  return keyOf(dayNumber(key) + count);
}

/** The Detroit day an entry belongs to: the stored day, or the one its save time falls in. */
export function entryDay(entry) {
  if (entry && typeof entry.day === "string" && KEY.test(entry.day)) return entry.day;
  if (entry && Number.isFinite(entry.createdAt)) return detroitCalendarDate(entry.createdAt);
  return "";
}

/** "Mon, Mar 9, 2026" for a day key. */
export function dayLabel(day) {
  const parsed = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return day;
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(parsed);
}

/**
 * Every run of consecutive days with an entry, oldest first: { start, end, length }.
 * `days` is a sorted list of distinct day keys.
 */
export function streakRuns(days) {
  const runs = [];
  for (const day of days) {
    const last = runs[runs.length - 1];
    if (last && dayNumber(day) - dayNumber(last.end) === 1) {
      last.end = day;
      last.length += 1;
    } else runs.push({ start: day, end: day, length: 1 });
  }
  return runs;
}

/**
 * Summary for the Journal streak card.
 *  - counts: entries per day key.
 *  - current: the run that reaches today, or that reaches yesterday while today is still unwritten
 *    (todayPending: true, since today does not break a streak until it ends). null when there is none.
 *  - longest: the longest run ever; on a tie the most recent. null when there are no entries.
 *  - recent: `weeks` Monday-to-Sunday weeks ending with this week, as { day, count, future } cells.
 */
export function streakSummary(entries, now = Date.now(), weeks = 4) {
  const today = detroitCalendarDate(now);
  const counts = {};
  for (const entry of Array.isArray(entries) ? entries : []) {
    const day = entryDay(entry);
    if (day && day <= today) counts[day] = (counts[day] || 0) + 1;
  }
  const days = Object.keys(counts).sort();
  const runs = streakRuns(days);
  const last = runs[runs.length - 1];
  const todayPending = !counts[today];
  const current = last && (last.end === today || (todayPending && last.end === addDays(today, -1))) ? last : null;
  let longest = null;
  for (const run of runs) if (!longest || run.length >= longest.length) longest = run;

  const weekday = (dayNumber(today) + 3) % 7; // 0 = Monday (1970-01-01 was a Thursday)
  const first = addDays(today, -(weekday + 7 * (weeks - 1)));
  const recent = [];
  for (let i = 0; i < weeks * 7; i += 1) {
    const day = addDays(first, i);
    recent.push({ day, count: counts[day] || 0, future: day > today });
  }
  return { today, counts, current, todayPending, longest, recent, total: days.length };
}

/** The entries written on the days from start to end, newest first. */
export function entriesInRange(entries, start, end) {
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => {
      const day = entryDay(entry);
      return day >= start && day <= end;
    })
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
}
