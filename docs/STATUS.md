# joehub status

Last updated: Dec 9, 2026

## Where things stand

- Live in production: Tasks, Grocery, Finance (Overview, Accounts with Loans, Cards and Owed, Bills, Goals, Spending), and Jobs (turned on Dec 9, starts empty; Joe adds his own roles). Investments is built but hidden.
- Hidden: Journal. The Debts page is retired; debts live on Accounts.
- Production storage is Upstash. Turso is chosen but not created yet.

## Just shipped (Dec 7–8)

- Batch 7: BC renew or cancel plans on bills (#115); AC + SD set aside per payday with Available to spend on Overview (#116, `?panel=setaside`; overspending is refused; an income schedule edit keeps what was held).
- Batch 6: Archer write path (#113; usable once Turso exists and Joe mints Archer's token with `ingest-token.mjs --principal archer`); follow-ups (#114: investments Not live after 7 days, plan after 45; unused debts route removed; cutover scripts carry income, investments and set-asides).
- Batch 5: Debts in Accounts (#110), installments on Bills (#111), payoff plans (#112).
- Earlier: batch 4 (#108-#109), batch 3 (#105-#107), batch 2 (#102-#104).

## Up next

Batch 10 done Dec 9: Jobs live in production (#122); bots write by role, not name (BR, docs/BOTS.md) and the Jobs Inbox for found roles and blockers (JB, closes JE; #123); Journal composer that saves (LB, #124, still hidden; own table journal_docs, flag JOEHUB_BACKEND_JOURNAL, cutover scripts). Bots, Scout included, can't write in production until Joe creates the Turso database; the cutover must run libsql-migrate before any bot writes.

Batch 11 done Dec 9: FK headline change line with percent and chart morph (#126); LC journal streaks from saved entries (#127, Journal still hidden). GF first shipped as #125 and was reverted (#128) the same day: each 20s poll re-read every task from Upstash. Batch 12, Dec 9: GF re-landed as #129 (polls a per-area version key, 6 Upstash commands per idle poll, about 1,140/hour for an open tab, stops after 10 minutes idle; a signed gate stamp that cut it to 4 was dropped as not worth the auth complexity); IA notes on manual and stage job events (#130). Both merged Dec 9. PAUSED Dec 9 at Joe's ask. Next when he resumes: TJ+GH swipe left to delete with Undo on Tasks and Grocery (one shared swipe row). New Dec 9 (Joe): XN rethink section navigation. Jobs' top Board/List tabs don't respond and repeat the Overview switch (remove them); Finance's top tabs duplicate Overview's rows. Joe approved the direction Dec 9: Overview as each area's home, no top tab strips, sub-pages with back. New Dec 10 (Joe): GR pull to refresh replaces GF's 20-second polling (Joe asks bots for updates himself). Dec 10: Artie's UX proposal (Dec 3) and two asks from Joe reviewed into the backlog: TS search out of the way on Tasks, TX more detailed transaction rows, FR data freshness stamp, LD calm streaks, XK contrast pass, HT Home as Today (design first). Second, deeper review Dec 10 found FR has nothing to stamp until Ledger writes Finance (parked) and HT needs JN (a dated next step on a job). Order approved by Joe Dec 10: batch 13 GR, TJ+GH, XN; batch 14 TS, TX, XK; batch 15 LD, JN, then HT design. FR after Ledger writes Finance. New Dec 10 (Joe): FP refine the Overview headline and chart (specifics to confirm); BI installments marked paid by a matching transaction, no button (placement to confirm). Batch 13 started Dec 10: GR merged Dec 11 (#131); Joe then chose Safari's reload over the in-app pull; the in-app pull was removed (#132, merged Dec 11). TJ+GH swipe left to delete with Undo is PR #133 (reviewed, fixes in, CI green; waiting on Joe's merge OK). XN next. Dec 11: Joe created the Turso database and approved starting S6 (Tasks): migrate, export, import, verify, then stop for his OK before setting JOEHUB_BACKEND_TASKS. Waiting on the Turso and Upstash hostnames and tokens (via the secure credential form) to reach them. Plan for edits between export and switch: a 5-minute edit pause, fresh export, clear the Tasks and lists tables in Turso, re-import, verify, then flip. Rollback: unset the flag and redeploy (Upstash is never written); edits made after the switch would be lost unless a Turso-to-Upstash copy-back script is added first (proposed to Joe). Jobs cutover scripts (export, transform, import, verify; one Upstash key, joehub:jobs:list, into jobs_docs) are PR #134, reviewed, CI green, waiting on Joe's merge OK. TG, GG, TH and TI were already shipped with v11.

Backlog refined Dec 9 (Joe's OK): dropped DA–DF; FJ folded into Spending as done; FK merged into FO as one Finance polish pass. Order: see the proposed batch 11 above. Jobs refined Dec 9: JA merged into JB as the Scout inbox; IB moved to Later. New story BR (Dec 9): bots write by role, not name; built with JB.

## Open issues and feedback

- Dec 8, bug (Joe): no way to enter a rate, minimum or due date on debts. Fixed in PR #117.
- From JG: jobs made before JG have no history, so the page says "History starts here" until the first stage change or event. Deleting a message keeps its history line; deleting a contact keeps their messages without a name. On Upstash a job's writes are one whole-list SET, so two writes at the same instant can lose one (one user).
- From JC: jobs live in their own `jobs_docs` table, not the old Notion-shaped `applications` table; Scout's writes will need mapping to it.
- From SD: on Upstash two spends at the same instant can lose one (same pattern as income; one user). Edit changes a set-aside's name and amount only.
- From BB: on Upstash, Mark paid writes the bill and the Owed balance as two writes; a failure between them can leave one changed. Turso fixes this with one transaction.
- From SA: the flaky account-groups and Delete-tap browser tests now wait for the control to stop moving.
- Flaky on CI (Dec 9): debt-terms-interactions "enter a loan's rate, minimum and due date" at 390 missed [data-open-payoff] once, passed on re-run.
- Flaky on CI, passes locally: the account groups browser test saw no Student loans row once (#106, passed on re-run). Suspect another test changing the shared sample accounts at the same time.
- From FG: the forecast ignores card payments and spending, so it counts bills and entered income only.
- From LB: Joe's entries are kept apart from the sample check-ins on /journal (which stay labeled as samples); editing, deleting and filtering past entries are not built. The GET/POST route is `/api/journal/notes` (404 in production). Streaks (LC) and the sample feed are still demo data.
- From FG-2: the finance export, transform, import and verify scripts now carry the Upstash `joehub:finance:income` key into `finance_blobs` as `income` (in review), so the cutover needs no extra step for it.

- From Investments: the same scripts now carry `joehub:finance:investments` into `finance_blobs` as `investments` (in review). Libsql keeps that row through every finance write.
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

- Attribution: this environment re-appends a "Generated by Claude Code" footer to PR bodies after every edit, and squash merges without an explicit commit message got a "Co-authored-by: Claude" trailer (#126, #127 on main). Merges with an explicit commit message (#129, #130) carry none. Rewriting main to remove the two trailers needs Joe's yes.

- Create the Turso account to unblock the cutovers (S6, S8, S12, S13, S14).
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
