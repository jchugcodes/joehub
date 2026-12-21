# joehub status

Last updated: Dec 21, 2026

## Where things stand

- Live in production: Tasks, Grocery, Finance (Overview, Accounts with Loans, Cards and Owed, Bills, Goals, Spending) Jobs and Journal (live Dec 17: write, streak, edit and delete, real entries only). Investments is built but hidden until Archer sends data.
- Storage: the Turso migration is done. All five areas run on Turso in production (`JOEHUB_BACKEND_TASKS`, `_GROCERY`, `_FINANCE`, `_JOBS`, `_JOURNAL` = `sqlite`), each copy passed verify on Dec 14. Jobs and the Journal entries came straight from the Notion export; Notion is a frozen archive. S13 (merging the old box database) is dropped: it held only test data. Upstash still holds sessions and rate limits, plus the stale pre-cutover copies of each area. Rollback for an area is still: unset its flag and redeploy (edits made on Turso since the flip would need copying back).
- Bots: the Grok bots read and write through the JoeHub connector (`/api/mcp`, one shared bot token, every call names its bot; stories MA–MF, PRs #140–#150). Bot guide v2.2 is with every bot. Only Cato and Ledger message Joe; the others leave open loops.
- Notion retirement: done Dec 15. The five bot tables (open loops, sell items, dream list, idea bank, budget limits) are filled and readable in Settings → Data.

## Up next

Joe's roadmap (Dec 11): 1) finish the Turso migration (done), 2) brief the bots (done), 3) release v1 (done Dec 21), 4) feature batches.

1. **JoeHub v1 shipped Dec 21.** The release pull request is the first v1.N; every merge after it is v1.<PR> (earlier ones keep v0.N). The redesign epic (FU) is complete: DS #160 through JJ #168.
2. Post-v1 leftovers, in Joe's likely order (none blocks anything):
   - Grocery Clear: offer Undo instead of asking to confirm.
   - Desktop side rail (the wide layout still uses the phone tab bar).
   - Habits (not built; Journal has the streak only).
   - Jobs loading skeleton still has the pre-redesign look.
   - S14, retire Upstash for area data (removes code, so it needs Joe's OK). See "Upstash" below.
3. Home still has no spec; Joe may want to write it.

## Upstash after v1

Production reads and writes every area on Turso because all five `JOEHUB_BACKEND_*` flags are `sqlite` on Vercel. The Upstash area code in `web/lib/store-upstash.mjs` is still there and is only the rollback path: unset an area's flag and redeploy (edits made on Turso since the flip would need copying back). Its area keys are stale pre-cutover copies and nothing writes them. Upstash itself stays for sessions, devices and rate limits. The catch: an area whose flag is unset (for example in a Vercel Preview environment) quietly reads the stale Upstash copy. S14 removes that by making `sqlite` the only area store and dropping the per-area flags.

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

- Confirm the five `JOEHUB_BACKEND_*` flags read `sqlite` in Vercel Production (a one-time check for v1).
- OK to retire Upstash area code (S14 above).
- Re-add the iPhone home-screen shortcut to get the new icon. It stays a browser shortcut, not standalone, because standalone iOS has its own cookies.

## History

Shipped work is in the GitHub releases (one per deploy, v0.87 to v0.168, then v1.N from the v1 release) and in `git log`. Batches 2–10, the FO calm-down, Brand, the connector and the Turso cutovers all shipped between Nov 30 and Dec 15.
