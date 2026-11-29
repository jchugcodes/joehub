# joehub status

Last updated: Nov 29, 2026

## Where things stand

- Live in production: Tasks, Grocery, and Finance (Overview, Accounts, Bills, Goals, Spending).
- Hidden: Debts, Jobs, and Journal.
- Production storage is Upstash. Turso is chosen but not created yet.
- Development moved from the Grok bots to Claude and resumed Nov 25.

## In review

- PR #84, FN-8 part 1: rename, note, and tags on a transaction. CI is green. Waiting on Joe's preview check and merge.
- Login fix on branch `claude/optimistic-franklin-q794pm` (no PR yet). Sessions last 180 days and renew each day the app is used. Failed sign-ins land on a `/signin` page with a retry button instead of raw JSON. Google is pointed at the owner account.

## Up next

1. Login fix: open the PR, Joe checks it on the iPhone home-screen shortcut.
2. Finance calm-down: a one-page design direction (`docs/FINANCE_DESIGN.md`), then rebuild Overview to it as the first screen. Then one screen per PR, Spending next.
3. FN-8 part 2: exclude from variable spending, and mark as recurring.
4. History by name.
5. AE group and hide accounts.
6. FM overview metric.

## Open issues and feedback

- Nov 29, bug: the iPhone shortcut signs Joe out after a few days, and signing back in shows "authentication required" with no way forward. Fixed on the branch above, not merged.
- Nov 29, new story: Finance holds the right information but shows too much at once. Joe wants it to feel like Muji: quiet, intentional, and obvious once you use it. Pain point: too much on screen.
- FN-7 follow-ups: Bills still uses a fixed category list, Hide/Show on a bucket can double-send on a quick double tap, and one bucket browser test may be flaky under load.

## Waiting on Joe

- Merge PR #84 after a look at the preview.
- Create the Turso account to unblock the cutovers (S6, S8, S12, S13, S14).
- Approve the v10 brand package, or drop it.
- Decide when Debts, Jobs, and Journal go live.

## Recently done

- Nov 29: login fix built and pushed. CLAUDE.md replaced and this status page added.
- Nov 25: FN-7 Buckets merged (PR #82). FN-8 part 1 opened (PR #84). Handoff docs added (PR #83).
