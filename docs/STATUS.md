# joehub status

Last updated: Dec 2, 2026

## Where things stand

- Live in production: Tasks, Grocery, and Finance (Overview, Accounts, Bills, Goals, Spending).
- Hidden: Debts, Jobs, and Journal.
- Production storage is Upstash. Turso is chosen but not created yet.
- Development moved from the Grok bots to Claude and resumed Nov 25.

## In review

- Nothing open.

## Up next

1. Small-fixes bundle (one PR): task Notes box size, empty Due vs "None", Spending selected-row clip on desktop, Overview panels closing on back swipe, Bills using live buckets, release workflow hardening.
2. Finance calm-down (FO), one screen per PR: Bills next, then Goals, Caps, Transactions (Overview, Spending, Accounts done).
3. FN-8 part 2, history by name, AE.

## Open issues and feedback

- From TG (#91) review, small: the task Notes box shrank to 2 fixed rows (make it taller or resizable again); an empty Due well is blank while an empty Quantity says "None"; "Created …" hides while the list picker is open. Flaky-looking: the 44px sheet check (now allows 0.5px rounding) and the headline swipe test (timed out once on #91, passes locally).
- From FM (#90) review: on Upstash the 'day before the range' lookup only reaches 31 days back, so after 6+ weeks away a 1W card can show "History starts" despite older history; the YTD/All MGET grows one key a day; the line runs straight across unrecorded months. Possible flaky browser test: "task overlay shows the detail, marks done, and pushes edit" failed once on #90 with no Tasks changes.
- From FM: the Turso cutover must copy the Upstash `joehub:finance:balance:*` days (and `balance-first`) into `finance_blobs`, or the balance history restarts.

- Nov 29, bug: the iPhone shortcut signs Joe out after a few days, and signing back in shows "authentication required" with no way forward. Fixed in PR #85, merged and live Nov 30. Watch for whether the shortcut stays signed in.
- Nov 29, new story (now FO): Finance holds the right information but shows too much at once. Joe wants it to feel like Muji: quiet, intentional, and obvious once you use it. The direction is in `docs/FINANCE_DESIGN.md`.
- From #86 review, still open: the overview API's unused recent/previousWeek/nextWeek fields, and Overview's panels don't close on a back swipe yet.
- From #87 review, release workflow hardening (small): give the concurrency group the commit SHA so three quick merges can't drop a release; `shell: bash` and `persist-credentials: false`; skip unless the commit is really that PR's merge. Versions follow PR-open order, so they can go down if PRs merge out of order.
- FN-7 follow-ups: Bills still uses a fixed category list, Hide/Show on a bucket can double-send on a quick double tap, and one bucket browser test may be flaky under load.
- From Brand: category colors (buckets, goals, account types) are a data palette, and a few are green (Groceries, cash accounts, one goal). Revisit screen by screen in FO.
- From XL (#89), small follow-ups: keep the last list in memory so a tab switch never shows the header alone (Tasks, Grocery, Spending, Bills, Accounts fetch on every visit); Goals renders on the server, so switching to it waits with the old screen up; fold Overview's own skeleton gate onto the shared hook (Accounts done in FO). Watch the glass on an older iPhone: if scrolling under the tab bar or opening a sheet stutters, making it solid is one small change to the glass tokens in `globals.css`.

## Waiting on Joe

- Create the Turso account to unblock the cutovers (S6, S8, S12, S13, S14).
- Decide when Debts, Jobs, and Journal go live.
- Re-add the iPhone home-screen shortcut to get the new icon, and leave "Open as Web App" off if iOS offers it.
- Whether the home-screen shortcut should open as its own app (standalone). It stays a browser shortcut for now, because standalone on iOS has its own cookies and changes the Google sign-in redirect.

## Recently done

- Dec 2: calm Accounts merged (PR #93, v0.93): net worth reconciles with groups and Overview, quiet Stale with one summary line, hide errors shown in the panel, and on desktop the header sits in the 600px column so panels never cover its actions. Open: ~150 lines of dead non-overlay code in FinanceAccounts.tsx to remove.
- Dec 2: calm Spending merged (PR #92, v0.92): honest week total (capped vs caps, plus everything spent), one row style, Manage at the bottom. Fixed two test-timing flakes along the way (headline swipe settle, Manage row scroll). Open from review: the selected-row highlight clips on desktop; an old bucket week bookmark without period= opens Month.
- Dec 2: Tasks and Grocery polish merged (PR #91, v0.91): grouped edit sheets, fact-row detail panels, a separate Delete, and Due/Priority stacked.
- Dec 2: swipeable Overview headline merged (PR #90, v0.90): five cards (net worth, cash, debt, spent, income) with scrubbable charts; the daily balance snapshot started recording.
- Dec 1: loading and depth merged (PR #89, v0.89): one reveal per screen, matching skeletons, quiet depth and glass, retry on failed loads, and the iPhone Due/Priority overlap fixed. Joe paced work down to save usage: no local full-suite runs, CI covers it.
- Dec 1: v10 brand and launch screen merged (PR #88): Tangerine color roles, tile mark and wordmark, new app icon, a launch screen with the version, and `docs/DESIGN_SYSTEM.md`. Joe chose a swipeable Overview headline (FM) to follow XL.
- Nov 30: versioned releases merged (PR #87). v0.87 is the first release. Settings › About shows the version, what's new, and a link to the release notes.
- Nov 30: Finance Overview calm-down merged (PR #86): net worth headline, five rows, and past weeks on Spending. v10 brand approved, plus versioned releases, launch screen, and loading/depth added to the backlog.
- Nov 30: FN-8 part 1 merged (PR #84): rename, note, and tags on a transaction.
- Nov 30: login fix merged (PR #85): 180-day sessions that renew with use, a `/signin` page with a retry, and Google pointed at the owner account.
