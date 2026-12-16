# joehub status

Last updated: Dec 14, 2026

## Where things stand

- Live in production: Tasks, Grocery, Finance (Overview, Accounts with Loans, Cards and Owed, Bills, Goals, Spending), and Jobs (turned on Dec 9, starts empty; Joe adds his own roles). Investments is built but hidden.
- Hidden: Journal. The Debts page is retired; debts live on Accounts.
- Storage (Dec 14): Tasks, Grocery and Finance run on Turso (`JOEHUB_BACKEND_TASKS`, `_GROCERY`, `_FINANCE` = `sqlite` in production). Each copy passed verify: 36 tasks and 8 lists; 8 grocery items; 207 transactions, 34 accounts, 16 bills, 10 goals and 12 balance days. Upstash Finance was a week behind at the copy because the bot hadn't pulled; its next pull goes to Turso, since every Finance write (including the bot import and investments ingest) follows the flag. Jobs and Journal are still on Upstash. Rollback for an area: unset its flag and redeploy (Upstash was never written, but Turso edits since the flip would need copying back).
- Cutover scripts can't load native libsql on Windows on ARM; they run on Joe's laptop through libsql's HTTP client. Next cutovers: Jobs, then Journal.

## Just shipped (Dec 7–8)

- Batch 7: BC renew or cancel plans on bills (#115); AC + SD set aside per payday with Available to spend on Overview (#116, `?panel=setaside`; overspending is refused; an income schedule edit keeps what was held).
- Batch 6: Archer write path (#113; usable once Turso exists and Joe mints Archer's token with `ingest-token.mjs --principal archer`); follow-ups (#114: investments Not live after 7 days, plan after 45; unused debts route removed; cutover scripts carry income, investments and set-asides).
- Batch 5: Debts in Accounts (#110), installments on Bills (#111), payoff plans (#112).
- Earlier: batch 4 (#108-#109), batch 3 (#105-#107), batch 2 (#102-#104).

## Up next

Dec 16 (Joe): FP Overview overhaul, especially the chart, in review (branch `claude/project-thread-x38bmc`).

Dec 14 (Joe's order): 1) Notion jobs import (#139, done); 2) JoeHub connector so the Grok bots write and read through the hub (backlog "Bot connector"): MA Cato tasks and MB Ledger finance merged Dec 15 (#140, #142); MC Scout and Archer, MD reads, ME Cato grocery and journal in review in one PR; 3) next: bot guide v2 handed to the bots (MF). Bots stop Notion work now; Notion stays a frozen archive. Connector journal writes need `JOEHUB_BACKEND_JOURNAL=sqlite`, tasks need `JOEHUB_BACKEND_TASKS=sqlite`.
Notion retirement: done Dec 15. NR bot tables (#141) and the DV data viewer (#144, Settings → Data) are merged; migration 012 ran on Turso and `notion-import.mjs records --write` filled them (31 open loops, 7 sell items, 22 dream items, 1 idea, 28 budget categories). The read-only Finance comparison found 36 Nov 11–Dec 12 transactions and the Squarespace bill missing from the hub; Joe chose to let Ledger backfill them through the connector. Hub balances (Dec 2) are newer than Notion's. Known bug: the comparison's 'newer balance' check compares a date string with a timestamp.

Batch 9 done Dec 8 (Jobs, still hidden): JE detail page (#120); JG dated history and JH recruiter contacts and messages (#121). Still open in JE: interested, pass or save, and ask Scout (with JB and the Scout write path).

Batch 10 approved Dec 9: 1) Jobs live in production (#122, Dec 9); 2) in review: roles not bot names (BR, docs/BOTS.md) and the Scout inbox (JB, closes JE): found roles post to POST /api/ingest/roles with a role-finder token and Joe decides in Jobs, Inbox (needs the Turso database before Scout can write); 3) in review: the Journal composer that saves (LB, branch `claude/journal-composer`; still hidden; own table `journal_docs` from migration 011, flag `JOEHUB_BACKEND_JOURNAL`, and journal-export/transform/import/verify scripts for the cutover; Jobs live #122 and the Scout inbox #123 are done). The Turso cutover still needs Joe to create the database.

Backlog refined Dec 9 (Joe's OK): dropped DA–DF; FJ folded into Spending as done; FK merged into FO as one Finance polish pass. Order after batch 10: batch 11 TG, GG, TI; batch 12 TH, GF (live bot updates), Finance polish (FO+FK); batch 13 LC, IA (lighter: interview notes in history). Jobs refined Dec 9: JA merged into JB as the Scout inbox; IB moved to Later. New story BR (Dec 9): bots write by role, not name; built with JB.

## Open issues and feedback

- Dec 15, bug (Joe): accounts couldn't be deleted. Ledger accounts had no Delete and the server refused them, and any account with transactions was refused with a vague error. Fix (in review): any account can be deleted; one with transactions asks which account takes them (and its bills and income). A deleted Ledger account goes on a gone list (`gone-accounts` blob on Turso) so Ledger's next pull doesn't add it back, and its new transactions land on the account that took the rows. Not handled: the same purchase imported once under each copy stays as two rows.
- Dec 8, bug (Joe): no way to enter a rate, minimum or due date on debts. Fixed in PR #117.
- From JG: jobs made before JG have no history, so the page says "History starts here" until the first stage change or event. Deleting a message keeps its history line; deleting a contact keeps their messages without a name. On Upstash a job's writes are one whole-list SET, so two writes at the same instant can lose one (one user).
- From JC: jobs live in their own `jobs_docs` table, not the old Notion-shaped `applications` table; Scout's writes will need mapping to it.
- From SD: on Upstash two spends at the same instant can lose one (same pattern as income; one user). Edit changes a set-aside's name and amount only.
- From BB: on Upstash, Mark paid writes the bill and the Owed balance as two writes; a failure between them can leave one changed. Turso fixes this with one transaction.
- From SA: the flaky account-groups and Delete-tap browser tests now wait for the control to stop moving.
- Flaky on CI, passes locally: the account groups browser test saw no Student loans row once (#106, passed on re-run). Suspect another test changing the shared sample accounts at the same time.
- From FG: the forecast ignores card payments and spending, so it counts bills and entered income only.
- From LB: Joe's entries are kept apart from the sample check-ins on /journal (which stay labeled as samples); editing, deleting and filtering past entries are not built. The GET/POST route is `/api/journal/notes` (404 in production). The sample feed is still demo data. From LC (in review): the streak card counts consecutive America/Detroit days with at least one of Joe's saved entries (sample check-ins never count), with Current, Longest and a four-week strip; it is hidden with Journal.
- Dec 11: Jobs now has its own cutover scripts (`web/scripts/jobs-export/transform/import/verify.mjs`, in review), the same shape as Journal's: `joehub:jobs:list` becomes one `jobs_docs` row per job. Every area now has export, transform, import and verify.
- From FG-2: the finance export, transform, import and verify scripts now carry the Upstash `joehub:finance:income` key into `finance_blobs` as `income` (in review), so the cutover needs no extra step for it.

- From Investments: the same scripts now carry `joehub:finance:investments` into `finance_blobs` as `investments` (in review). Libsql keeps that row through every finance write.
- From FI: Undo lives in the page, so it clears on reload (marks stay). Undoing a Fix un-reviews the card but keeps the edit (Reset to Ledger is on the transaction). The queue only holds Ledger rows from the last 30 days; manual and bill rows are not queued.

- From TG (#91) review, small: "Created …" hides while the list picker is open. Flaky-looking: the 44px sheet check (now allows 0.5px rounding) and the headline swipe test (timed out once on #91, passes locally).
- From FM (#90) review: on Upstash the 'day before the range' lookup only reaches 31 days back, so after 6+ weeks away a 1W card can show "History starts" despite older history; the YTD/All MGET grows one key a day; the line runs straight across unrecorded months. Possible flaky browser test: "task overlay shows the detail, marks done, and pushes edit" failed once on #90 with no Tasks changes.
- From AE: the Turso cutover must also copy the Upstash `joehub:finance:account-groups` key if it exists (the export, transform and verify scripts already carry it as `accountGroups`).
- From FM: done in #138. The Finance cutover now copies the `joehub:finance:balance:*` days into `finance_blobs`.

- Nov 29, bug: the iPhone shortcut signs Joe out after a few days, and signing back in shows "authentication required" with no way forward. Fixed in PR #85, merged and live Nov 30. Watch for whether the shortcut stays signed in.
- Nov 29, new story (now FO): Finance holds the right information but shows too much at once. Joe wants it to feel like Muji: quiet, intentional, and obvious once you use it. The direction is in `docs/FINANCE_DESIGN.md`.
- From #86 review, still open: the overview API's unused recent/previousWeek/nextWeek fields.
- From #87 review: versions follow PR-open order, so they can go down if PRs merge out of order.
- FN-7 follow-ups: one bucket browser test may be flaky under load (the Hide/Show double-send is fixed in the Caps PR). A new bucket can't get a weekly cap yet (the caps envelope is fixed to the buckets that had one).
- From Brand: category colors (buckets, goals, account types) are a data palette, and a few are green (Groceries, cash accounts, one goal). Revisit screen by screen in FO (Accounts and Goals no longer show them).
- From XL (#89), small follow-ups: keep the last list in memory so a tab switch never shows the header alone (Tasks, Grocery, Spending, Bills, Accounts fetch on every visit); fold Overview's own skeleton gate onto the shared hook (Accounts done in FO). Watch the glass on an older iPhone: if scrolling under the tab bar or opening a sheet stutters, making it solid is one small change to the glass tokens in `globals.css`.

- From Caps (#97) review, small: a reload failure after a good save shows "Couldn't save."; if stored caps ever hold an unlisted slug, the sheet total and the server's fixed total disagree (have parseCaps sum listed buckets only); a newly added bucket can't get a cap yet.

## Waiting on Joe

- OK for the next cutover (Jobs).
- Decide when Debts and Journal go live.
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
