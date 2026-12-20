/**
 * JJ: the Journal's look back (components/JournalFeed.tsx). The grid is the last 28 Detroit days, oldest first and
 * today last, seven to a row. A day's shade follows how much was written that day (characters across its entries)
 * against the busiest day in the window: level 0 is nothing written, 1 to 4 darker as it rises. Days are
 * America/Detroit calendar keys, and the arithmetic is on the keys (lib/journal-streaks.mjs), so DST days need no
 * special case.
 */
import { detroitCalendarDate } from "./detroit-date.mjs";
import { addDays, entryDay } from "./journal-streaks.mjs";

export const GRID_DAYS = 28;
export const GRID_LEVELS = 4;

/** How much an entry adds to its day: its text length without surrounding space. */
function written(entry) {
  return typeof entry.text === "string" ? entry.text.trim().length : 0;
}

export function writingGrid(entries, now = Date.now(), days = GRID_DAYS) {
  const today = detroitCalendarDate(now);
  const first = addDays(today, -(days - 1));
  const byDay = {};
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry) continue;
    const day = entryDay(entry);
    if (!day || day < first || day > today) continue;
    const slot = byDay[day] || (byDay[day] = { count: 0, chars: 0 });
    slot.count += 1;
    slot.chars += written(entry);
  }
  const max = Math.max(0, ...Object.values(byDay).map((slot) => slot.chars));
  const cells = [];
  for (let i = 0; i < days; i += 1) {
    const day = addDays(first, i);
    const slot = byDay[day] || { count: 0, chars: 0 };
    // A day with an entry is never level 0, even when its text is short next to the busiest day.
    const level = slot.count === 0 ? 0 : max === 0 ? 1 : Math.max(1, Math.ceil((slot.chars / max) * GRID_LEVELS));
    cells.push({ day, count: slot.count, chars: slot.chars, level, today: day === today });
  }
  return { today, first, cells, written: cells.filter((cell) => cell.count > 0).length };
}

/** The mix of the data color for a level, as a percent: well at 0, full color at the top level. */
export function levelMix(level) {
  if (level <= 0) return 0;
  return Math.round(22 + ((Math.min(level, GRID_LEVELS) - 1) / (GRID_LEVELS - 1)) * 78);
}
