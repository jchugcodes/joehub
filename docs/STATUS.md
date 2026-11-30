# joehub status

Last updated: Nov 30, 2026

## Where things stand

- Live in production: Tasks, Grocery, and Finance (Overview, Accounts, Bills, Goals, Spending).
- Hidden: Debts, Jobs, and Journal.
- Production storage is Upstash. Turso is chosen but not created yet.
- Development moved from the Grok bots to Claude and resumed Nov 25.

## In review

- PR #84, FN-8 part 1: rename, note, and tags on a transaction. CI is green. Waiting on Joe's preview check and merge.

## Up next

1. Finance calm-down: a one-page design direction (`docs/FINANCE_DESIGN.md`), then rebuild Overview to it as the first screen. Then one screen per PR, Spending next.
2. FN-8 part 2: exclude from variable spending, and mark as recurring.
3. History by name.
4. AE group and hide accounts.
5. FM overview metric.

## Open issues and feedback

- Nov 29, bug: the iPhone shortcut signs Joe out after a few days, and signing back in shows "authentication required" with no way forward. Fixed in PR #85, merged and live Nov 30. Watch for whether the shortcut stays signed in.
- Nov 29, new story: Finance holds the right information but shows too much at once. Joe wants it to feel like Muji: quiet, intentional, and obvious once you use it. Pain point: too much on screen.
- FN-7 follow-ups: Bills still uses a fixed category list, Hide/Show on a bucket can double-send on a quick double tap, and one bucket browser test may be flaky under load.

## Waiting on Joe

- Merge PR #84 after a look at the preview.
- Create the Turso account to unblock the cutovers (S6, S8, S12, S13, S14).
- Approve the v10 brand package, or drop it.
- Decide when Debts, Jobs, and Journal go live.

## Recently done

- Nov 30: login fix merged (PR #85): 180-day sessions that renew with use, a `/signin` page with a retry, and Google pointed at the owner account.
- Nov 29: login fix built and pushed. CLAUDE.md replaced and this status page added.
- Nov 25: FN-7 Buckets merged (PR #82). FN-8 part 1 opened (PR #84). Handoff docs added (PR #83).
