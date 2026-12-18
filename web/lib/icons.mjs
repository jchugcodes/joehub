/**
 * The app's own 24px line icons, drawn at 1.8 stroke with round ends (components/Icon.tsx draws them).
 * Every glyph is a list of path strings on a 24-unit grid, so one renderer covers the whole set.
 * Most come from Joe's design system; ticket, undo, expand, offline and alert were drawn to match.
 * No emoji anywhere: add a glyph here instead.
 */

/** @type {Record<string, string[]>} */
export const ICON_PATHS = {
  home: ["M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"],
  finance: ["M5 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z", "M16 13h2M3 10h18M6 6V4h11v2"],
  jobs: ["M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z", "M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"],
  journal: ["M4 4h10a4 4 0 0 1 4 4v12H8a4 4 0 0 1-4-4z", "M8 8h6M8 12h5"],
  search: ["M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14M20 20l-4-4"],
  bell: ["M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"],
  trend: ["M3 17l6-6 4 4 8-8M15 7h6v6"],
  chevron: ["M9 6l6 6-6 6"],
  back: ["M15 6l-6 6 6 6"],
  swipe: ["M4 12h14M14 8l4 4-4 4"],
  plus: ["M12 5v14M5 12h14"],
  close: ["M6 6l12 12M18 6L6 18"],
  filter: ["M3 5h18l-7 8v6l-4 2v-8z"],
  grip: ["M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"],
  check: ["M5 12l5 5 9-10"],
  "check-square": ["M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z", "M8 12.5l2.5 2.5L16 9.5"],
  pencil: ["M4 20h4L19 9l-4-4L4 16zM14 6l4 4"],
  dining: ["M7 3v8a2 2 0 0 0 2 2v8M5 3v6M9 3v6M17 3c-2 0-3 3-3 6s1 4 3 4v8"],
  groceries: ["M9 18.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M18 18.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3", "M2 3h3l3 12h11l2-8H6"],
  transport: ["M5 16l1.5-6A2 2 0 0 1 8.4 8.5h7.2a2 2 0 0 1 1.9 1.5L19 16M3 16h18v3H3zM7 19v2M17 19v2"],
  subscriptions: ["M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4"],
  shopping: ["M5 8h14l-1 13H6zM9 8V6a3 3 0 0 1 6 0v2"],
  utilities: ["M13 2L4 14h7l-1 8 9-12h-7z"],
  income: ["M12 2v20M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"],
  sun: ["M12 8.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7", "M12 3v2M12 19v2M3 12h2M19 12h2M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5 17 7M7 17l-1.5 1.5"],
  flag: ["M5 21V4M5 4h11l-2 4 2 4H5"],
  trash: ["M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"],
  list: ["M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"],
  status: ["M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8v4l3 2"],
  hash: ["M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"],
  aisle: ["M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"],
  note: ["M6 3h12v18H6zM9 8h6M9 12h6M9 16h4"],
  calendar: ["M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4"],
  clock: ["M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16M12 8v5l3 2"],
  bot: ["M9 8h6a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3z", "M12 8V4M9 13h.01M15 13h.01M9 18v2M15 18v2"],
  more: ["M5 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M12 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M19 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3"],
  gear: [
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
    "M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6",
  ],
  /* Drawn to match the set (Joe's design system, Dec 18). */
  ticket: ["M3 7h18v3.5a1.5 1.5 0 0 0 0 3V17H3v-3.5a1.5 1.5 0 0 0 0-3zM14 7v10"],
  undo: ["M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3"],
  expand: ["M8 16L17 7M9 7h8v8"],
  alert: ["M12 4l9 16H3zM12 10v4M12 17h.01"],
  offline: ["M3 3l18 18M5 13a10 10 0 0 1 4-2.4M19 13a10 10 0 0 0-3-2M8.5 16.5a5 5 0 0 1 7 0M12 20h.01"],
};

export const ICON_NAMES = Object.keys(ICON_PATHS);

/** The paths for a glyph. An unknown name draws a dot, so a typo shows up instead of vanishing. */
export function iconPaths(name) {
  return ICON_PATHS[name] || ["M12 12h.01"];
}
