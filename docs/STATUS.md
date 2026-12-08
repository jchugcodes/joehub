# joehub status

Last updated: Dec 7, 2026

## Where things stand

- Live in production: Tasks, Grocery, and Finance (Overview, Accounts, Bills, Goals, Spending).
- Hidden: Jobs and Journal. The Debts page is retired (SA, in review).
- Production storage is Upstash. Turso is chosen but not created yet.
- Development moved from the Grok bots to Claude and resumed Nov 25.

## In review

- VE Archer write path (PR open): `POST /api/ingest/investments` lets Archer replace the whole investments snapshot with his own bot token (same ingest auth as Cato; Archer is a `bot` principal so no migration). Strict validation names the bad field in a 400; works on all three stores, libSQL keeps the row through bundle rewrites, and it works while the page is hidden. Joe still has to mint Archer's token (`ingest-token.mjs --principal archer`) before it can be used.
- SB Payoff plans (merged #112): a quiet Payoff plans link under the Debt section on Accounts and under the Debt card on Overview opens a panel that compares Minimums only, Avalanche and Snowball, each with its debt-free month, total interest and the order the debts clear. An Extra per month box updates the panel at once and saves nothing. Assumptions are listed (fixed rates and minimums, no new charges, APR/12 monthly, paid-off minimums roll over, 600-month cap reads "Never at this payment"). A debt missing its rate or minimum is listed under Unknown, not included, never guessed; an owed item counts at 0% only if it has a minimum. Read-only `GET /api/finance/payoff?extra=<cents>&strategy=`.
- SA Debts in Accounts (merged #110): the Debt side of Accounts splits into Loans, Cards and Owed (money still owed on a payment or to a person, entered by hand with an amount left and an optional due date, via Add owed). Tapping a debt shows balance, rate, minimum and due date with when each was updated, and Unknown when missing. Owed counts in the Debt total, net worth and the forecast (out of cash on its due date; no due date is listed under Not counted). The hidden Debts page and its tab are gone. Owed is a manual account type, so all three stores work unchanged. The `/api/finance/debts` route is still there, unused. `live-pages.mjs` lost its Debts tab entry, so its pinned hash in the ingest test changed.
- BB Installments (PR open, builds on SA): a bill can repeat every 2 weeks and end after N payments or on a date; the row reads "3 left", "Ends Mar 1" or "Done" (Done stays listed). A bill can "Pay off" an Owed debt: Mark paid on its panel counts the payments down and lowers that balance (never below 0); Undo paid puts both back. The forecast stops at the end and uses the bill's schedule instead of also subtracting the Owed balance (listed as "Paid by installments"). Deleting the Owed item just drops the link. Mark paid only shows on bills that end or pay off a debt; other bills still autopay with no tap.
- FI polish (PR open): the swipe card now tracks the finger with no lag, shows Looks good or Fix as you drag, and confirms "Marked reviewed: name amount" with Undo for 4 s. First use shows a one-line hint (remembered per device), an "N of M" count, and the next card peeking underneath. Keys, buttons, Undo and the Fix sheet are unchanged. Try it on the phone.

- Investments VA-VD (PR open, hidden): `/finance/investments` shows holdings by account with allocation, the performance line with contributions vs gains (missing months stay gaps), 12 months of dividends and Archer's plan, read-only, each figure with its as-of and "Not live" when older than today. It is in no nav. Production returns not-found for the page and `GET /api/finance/investments` unless `JOEHUB_SHOW_INVESTMENTS=1`; preview shows a fictional seed. Archer has no write path yet, so production holds nothing.

## Just shipped (Dec 7)

- FG-2 recurring income (#107): an Income section in the Next 30 days panel; the forecast adds paychecks on their dates.
- FI polish above is the last of batch 3; CSV export (#106) is merged.
- FG cashflow forecast (#105): a "Next 30 days" row on Overview opens the projected balance, lowest point, upcoming bills and what is not counted.
- Batch 2: FE search (#102), FF compare weeks and months on Spending (#103), FI swipe review on Transactions (#104).

## Up next

Proposed batch 5 (waiting on Joe's OK): 1) Debts in Accounts: Loans, Cards and Owed groups with detail on tap, retire the hidden Debts page (SA change); 2) Installments on Bills (BB, in review); 3) Payoff plans from the Debt total (SB). Later: Archer's write path for Investments; Turso cutover (needs Joe's account).

## Open issues and feedback

- Flaky on CI, passes locally: the account groups browser test saw no Student loans row once (#106, passed on re-run). Suspect another test changing the shared sample accounts at the same time.
- From FG: the forecast ignores card payments and spending, so it counts bills and entered income only.
- From FG-2: the Turso cutover must also copy the Upstash `joehub:finance:income` key (one JSON list) into `finance_blobs` as `income`, or entered paychecks are lost. Libsql already stores it there.

- From Investments: the Turso cutover must also copy the Upstash `joehub:finance:investments` key (one JSON blob) into `finance_blobs` as `investments` if it exists. Libsql keeps that row through every finance write. Archer's write path is still to come: nothing in the hub writes it, so for now it is only ever empty in production.
- From FI: Undo lives in the page, so it clears on reload (marks stay). Undoing a Fix un-reviews the card but keeps the edit (Reset to Ledger is on the transaction). The queue only holds Ledger rows from the last 30 days; manual and bill rows are not queued.

- From TG (#91) review, small: "Created …" hides while the list picker is open. Flaky-looking: the 44px sheet check (now allows 0.5px rounding) and the headline swipe test (timed out once on #91, passes locally).
- From FM (#90) review: on Upstash the 'day before the range' lookup only reaches 31 days back, so after 6+ weeks away a 1W card can show "History starts" despite older history; the YTD/All MGET grows one key a day; the line runs straight across unrecorded months. Possible flaky browser test: "task overlay shows the detail, marks done, and pushes edit" failed once on #90 with no Tasks changes.
- From AE: the Turso cutover must also copy the Upstash `joehub:finance:account-groups` key if it exists (the export, transform and verify scripts already carry it as `accountGroups`).
- From FM: the Turso cutover must copy the Upstash `joehub:finance:balance:*` days (and `balance-first`) into `finance_blobs`, or the balance history restarts.

- Nov 29, bug: the iPhone shortcut signs Joe out after a few days, and signing back in shows "authentication required" with no way forward. Fixed in PR #85, merged and live Nov 30. Watch for whether the shortcut stays signed in.
- Nov 29, new story (now FO): Finance holds the right information but shows too much at once. Joe wants it to feel like Muji: quiet, intentional, and obvious once you use it. The direction is in `docs/FINANCE_DESIGN.md`.
- From #86 review, still open: the overview API's unused recent/previousWeek/nextWeek fields.
- From #87 review: versions follow PR-open order, so they can go down if PRs merge out of order.
- FN-7 follow-ups: one bucket browser test may be flaky under load (the Hide/Show double-send is fixed in the Caps PR). A new bucket can't get a weekly cap yet (the caps envelope is fixed to the buckets that had one).
- From Brand: category colors (buckets, goals, account types) are a data palette, and a few are green (Groceries, cash accounts, one goal). Revisit screen by screen in FO (Accounts and Goals no longer show them).
- From XL (#89), small follow-ups: keep the last list in memory so a tab switch never shows the header alone (Tasks, Grocery, Spending, Bills, Accounts fetch on every visit); fold Overview's own skeleton gate onto the shared hook (Accounts done in FO). Watch the glass on an older iPhone: if scrolling under the tab bar or opening a sheet stutters, making it solid is one small change to the glass tokens in `globals.css`.

- From Caps (#97) review, small: a reload failure after a good save shows "Couldn't save."; if stored caps ever hold an unlisted slug, the sheet total and the server's fixed total disagree (have parseCaps sum listed buckets only); a newly added bucket can't get a cap yet.

## Waiting on Joe

- Create the Turso account to unblock the cutovers (S6, S8, S12, S13, S14).
- Decide when Debts, Jobs, and Journal go live.
- Re-add the iPhone home-screen shortcut to get the new icon, and leave "Open as Web App" off if iOS offers it.
- Whether the home-screen shortcut should open as its own app (standalone). It stays a browser shortcut for now, because standalone on iOS has its own cookies and changes the Google sign-in redirect.

## Recently done

- Dec 7: search and filter merged (PR #102, v0.102): search across all time plus Bucket and Kind filters on Transactions.
- Dec 7: group and hide accounts merged (PR #101, v0.101): own groups, student loans start grouped by account type, hiding a group drops it from every net worth, cash and debt total. Review caught a one-member-group save bug, fixed before merge. Open: a group's panel isn't in the URL; hiding steps the chart on that day.
- Dec 7: history by name merged (PR #100, v0.100): a transaction's panel shows a 12-month spend chart and every transaction under that name, by month; Spending's week rows show Excluded.
- Dec 7: FN-8 part 2 merged (PR #99, v0.99): exclude from spending (the row stays listed, adds nothing to any total) and make recurring (creates a bill on Bills seeded from the transaction).
- Dec 7: calm Transactions merged (PR #98, v0.98), finishing the FO Finance calm-down: one week at a time, headline matches Spending and never counts hidden buckets, rows by day, edits in the panel, Reset to Ledger confirms. Fixed Tasks, Goals and Buckets test timing races along the way. Ask Joe whether Add should take tags and a note too (today those come through Edit).
- Dec 7: calm Caps merged (PR #97, v0.97): Edit caps is a sheet on Spending's week, totals match Spending and Overview, Hide/Show double-send fixed.
- Dec 6: calm Goals merged (PR #96, v0.96): monthly-to-goals headline that the rows add up to, one row style, details in a panel, Delete confirms, loads in the browser so tab switches don't hang. Open from review: Goals browser tests don't pin asOf (harmless today); desktop first paints the phone layout for a frame. Also fixed a Tasks edit-sheet test race.
- Dec 6: calm Bills merged (PR #95, v0.95): a list of recurring autopay bills with no manual paid tap; the monthly cost and next autopay match Overview. Also fixed an Accounts Add-sheet test race (the sheet waits off-screen for a frame before sliding in). Small open: the shared sheet header puts Cancel 0.5px above the top of the screen.
- Dec 2: small-fixes bundle merged (PR #94, v0.94): taller Notes, empty Due reads "None", Overview panels close on back, Bills uses live buckets, release workflow hardened, dead Accounts code removed. The Spending selected-row clip didn't reproduce in Chrome; ask Joe if he sees it in Safari.
- Dec 2: calm Accounts merged (PR #93, v0.93): net worth reconciles with groups and Overview, quiet Stale with one summary line, hide errors shown in the panel, and on desktop the header sits in the 600px column so panels never cover its actions.
- Dec 2: calm Spending merged (PR #92, v0.92): honest week total (capped vs caps, plus everything spent), one row style, Manage at the bottom. Fixed two test-timing flakes along the way (headline swipe settle, Manage row scroll). Open from review: an old bucket week bookmark without period= opens Month.
- Dec 2: Tasks and Grocery polish merged (PR #91, v0.91): grouped edit sheets, fact-row detail panels, a separate Delete, and Due/Priority stacked.
- Dec 2: swipeable Overview headline merged (PR #90, v0.90): five cards (net worth, cash, debt, spent, income) with scrubbable charts; the daily balance snapshot started recording.
- Dec 1: loading and depth merged (PR #89, v0.89): one reveal per screen, matching skeletons, quiet depth and glass, retry on failed loads, and the iPhone Due/Priority overlap fixed. Joe paced work down to save usage: no local full-suite runs, CI covers it.
- Dec 1: v10 brand and launch screen merged (PR #88): Tangerine color roles, tile mark and wordmark, new app icon, a launch screen with the version, and `docs/DESIGN_SYSTEM.md`. Joe chose a swipeable Overview headline (FM) to follow XL.
- Nov 30: versioned releases merged (PR #87). v0.87 is the first release. Settings › About shows the version, what's new, and a link to the release notes.
- Nov 30: Finance Overview calm-down merged (PR #86): net worth headline, five rows, and past weeks on Spending. v10 brand approved, plus versioned releases, launch screen, and loading/depth added to the backlog.
- Nov 30: FN-8 part 1 merged (PR #84): rename, note, and tags on a transaction.
- Nov 30: login fix merged (PR #85): 180-day sessions that renew with use, a `/signin` page with a retry, and Google pointed at the owner account.
