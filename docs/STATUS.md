# joehub status

Last updated: Dec 20, 2026

## Where things stand

- Live in production: Tasks, Grocery, Finance (Overview, Accounts with Loans, Cards and Owed, Bills, Goals, Spending) Jobs and Journal (live Dec 17: write, streak, edit and delete, real entries only). Investments is built but hidden until Archer sends data.
- Storage: the Turso migration is done. All five areas run on Turso in production (`JOEHUB_BACKEND_TASKS`, `_GROCERY`, `_FINANCE`, `_JOBS`, `_JOURNAL` = `sqlite`), each copy passed verify on Dec 14. Jobs and the Journal entries came straight from the Notion export; Notion is a frozen archive. S13 (merging the old box database) is dropped: it held only test data. Upstash still holds sessions and rate limits, plus the stale pre-cutover copies of each area. Rollback for an area is still: unset its flag and redeploy (edits made on Turso since the flip would need copying back).
- Bots: the Grok bots read and write through the JoeHub connector (`/api/mcp`, one shared bot token, every call names its bot; stories MA–MF, PRs #140–#150). Bot guide v2.2 is with every bot. Only Cato and Ledger message Joe; the others leave open loops.
- Notion retirement: done Dec 15. The five bot tables (open loops, sell items, dream list, idea bank, budget limits) are filled and readable in Settings → Data.

## Up next

Joe's roadmap (Dec 11): 1) finish the Turso migration (done), 2) brief the bots (done), 3) release v1, 4) feature batches.

1. v1 release: skipped for now (Joe, Dec 16); versions stay v0.N.
2. Proposed, needs Joe's OK because it removes code: S14, retire Upstash for area data. Make `sqlite` the only area store, drop the area paths in `store-upstash.mjs` and the per-area flags, and keep Upstash only for sessions and rate limits (or move those too). Until then an unset flag silently reads the stale Upstash copy.
3. Feature batches: leftovers from shipped stories (Dec 16-17: caps for new buckets #152, tab memory #154, Journal edit/delete #155 and go-live). Home (navigation hub vs today's tasks and open loops) still has no spec; Joe may want to write it.
4. joehub redesign (Dec 18, Joe OK'd): build Joe's Claude Design system, epic FU in the backlog. Order: DS foundation (tokens, components, new mark), FV Finance Now, SD2 sort deck, FW Plan, FX Activity, FY Wealth and Forecast, TD Today and the tab bar, TG2 Tasks and Grocery, JJ Jobs and Journal. A copy of the design files is in the project files under design-system-ref. PR #159 closed. DS merged (#160), FV merged (#161), SD2 sort deck merged (#162), FW Plan merged (#163), FX Activity merged (#164), FY Wealth and Forecast merged (#165). TD Today and the tab bar merged (#166). **TG2 Tasks and Grocery is in review**: both open from Today with a back arrow and a round plus to add; Tasks groups by due (Late first, in warn, then Today, Coming up, No date), the box finishes with Done and Undo, a swipe left deletes with Undo, and a bot at work shows the Tangerine wash with ticks; Grocery has a To get hero with ticks, rows by store section where the whole row is the checkbox (checked items stay in place, struck through), and Clear N only once something is checked. Today's hero follows the same late-first order. Next: JJ Jobs and Journal.

Dec 16 (Joe): FP Overview overhaul (taller dated chart colored by direction, pills only for periods that differ, spent and income this month vs last, rows grouped This month and Ahead) merged in #153.

Open PRs #133 (swipe to delete with Undo on Tasks and Grocery) and #134 are being handled in a separate thread.

## Open issues and feedback

- Dec 15: deleting an account moves its transactions to the account Joe picks; a deleted Ledger account goes on a gone list so the next pull doesn't add it back. The same purchase imported under two copies of an account stays as two rows.
- Notion comparison: the missing Nov 11–Dec 12 transactions and one bill are Ledger's to backfill through the connector. The script's newer-balance check now reads Ledger's epoch-ms balance dates correctly (Dec 16).
- Old Cato token: revoke with `ingest-token.mjs --revoke --name Cato` if not done. The `joehub-exports` repo goes after Cato's export routine is removed and no new commits land.
- Jobs: jobs made before JG have no history ("History starts here"). Deleting a message keeps its history line.
- Journal: filtering past entries is not built (not selected). Editing changes text only (no date field). Bot check-ins count toward the streak, and Joe can edit or delete them.
- Finance: the forecast counts bills and entered income only, not card payments or spending (by design: "Can I buy it?" is a best case for everyday spending). Undo in the sort deck clears on reload. A new bucket can't get a weekly cap yet. Some data-palette colors are green (Groceries, cash accounts, one goal).
- Flaky browser tests seen once each, pass on re-run: account groups, the headline swipe, the task overlay, one bucket test under load.
- XL follow-ups: keep the last list in memory so a tab switch never shows the header alone; watch the glass on an older iPhone.

## Waiting on Joe

- v1 scope (card in the project thread).
- OK to retire Upstash area code (S14 above).
- Re-add the iPhone home-screen shortcut to get the new icon. It stays a browser shortcut, not standalone, because standalone iOS has its own cookies.

## History

Shipped work is in the GitHub releases (one per deploy, since v0.87) and in `git log`. Batches 2–10, the FO calm-down, Brand, the connector and the Turso cutovers all shipped between Nov 30 and Dec 15.
