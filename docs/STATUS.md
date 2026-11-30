# joehub status

Last updated: Nov 30, 2026

## Where things stand

- Live in production: Tasks, Grocery, and Finance (Overview, Accounts, Bills, Goals, Spending).
- Hidden: Debts, Jobs, and Journal.
- Production storage is Upstash. Turso is chosen but not created yet.
- Development moved from the Grok bots to Claude and resumed Nov 25.

## In review

- Nothing open.

## Up next

1. Brand (v10, approved Nov 30) with LS, the launch screen: tile mark, wordmark, version number (already stamped by RL).
2. XL: loading and depth. Timing, matching skeletons, continuity, and layered surfaces. Goal: cohesion across the app.
3. Finance calm-down (FO), one screen per PR in the v10 style: Spending next, then Accounts, Bills, Goals, Caps, Transactions.
4. FN-8 part 2, history by name, AE, FM.

## Open issues and feedback

- Nov 29, bug: the iPhone shortcut signs Joe out after a few days, and signing back in shows "authentication required" with no way forward. Fixed in PR #85, merged and live Nov 30. Watch for whether the shortcut stays signed in.
- Nov 29, new story (now FO): Finance holds the right information but shows too much at once. Joe wants it to feel like Muji: quiet, intentional, and obvious once you use it. The direction is in `docs/FINANCE_DESIGN.md`.
- From #86 review, for the Spending PR: uncapped buckets count in the week total, and uncategorized spending is left out of it. Now-unused code to remove: the fromOverview drill path, IncomeSpent's card branch, and the overview API's recent/previousWeek/nextWeek. Overview's panels don't close on a back swipe yet.
- From #87 review, release workflow hardening (small): give the concurrency group the commit SHA so three quick merges can't drop a release; `shell: bash` and `persist-credentials: false`; skip unless the commit is really that PR's merge. Versions follow PR-open order, so they can go down if PRs merge out of order.
- FN-7 follow-ups: Bills still uses a fixed category list, Hide/Show on a bucket can double-send on a quick double tap, and one bucket browser test may be flaky under load.

## Waiting on Joe

- Create the Turso account to unblock the cutovers (S6, S8, S12, S13, S14).
- Open question from #86: should net worth or spent-this-month lead Overview? It's net worth for now.
- Decide when Debts, Jobs, and Journal go live.

## Recently done

- Nov 30: versioned releases merged (PR #87). v0.87 is the first release. Settings › About shows the version, what's new, and a link to the release notes.
- Nov 30: Finance Overview calm-down merged (PR #86): net worth headline, five rows, and past weeks on Spending. v10 brand approved, plus versioned releases, launch screen, and loading/depth added to the backlog.
- Nov 30: FN-8 part 1 merged (PR #84): rename, note, and tags on a transaction.
- Nov 30: login fix merged (PR #85): 180-day sessions that renew with use, a `/signin` page with a retry, and Google pointed at the owner account.
- Nov 29: login fix built and pushed. CLAUDE.md replaced and this status page added.
- Nov 25: FN-7 Buckets merged (PR #82). FN-8 part 1 opened (PR #84). Handoff docs added (PR #83).
