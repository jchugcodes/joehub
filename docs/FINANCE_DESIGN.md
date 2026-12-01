# Finance design direction

Written Nov 30, 2026. Finance already holds the right information. The problem is that each screen shows all of it at once. The reference is Muji: nothing decorative, everything on purpose, and so obvious in use that the calm is the surprise. This page sets the rules and says what changes on each screen. Overview is the first screen rebuilt to it. The rest follow one PR at a time.

App-wide color roles, type, motion, and the cohesion checklist are in `docs/DESIGN_SYSTEM.md`; since v10, the brick red below is the warn role, a true red.

## Principles

1. **Each screen answers one question.** Overview: where do I stand? Spending: where is my money going? Accounts: what do I have and owe? Bills: what do I owe soon? Goals: am I on track? Transactions: what happened?
2. **The number that matters comes first.** One headline figure at the top in large, plain type. Everything else is smaller.
3. **Detail is one tap away, not on the surface.** Charts, period pickers, history, and long lists live in the existing side panels (desktop) and sheets (phone), or on the screen the row leads to.
4. **Quiet type instead of decoration.** No bordered cards around single figures, no colored dots, no badges unless they carry meaning. Hierarchy comes from size, weight, and the muted color. Hairline dividers separate rows.
5. **Color means something.** Brick red (`--chart-negative`) is for what needs attention: over a cap, overdue, spending more than came in. Green is for gains. A negative net worth is a fact, not an alarm, so it is shown in ink.
6. **One kind of row.** Label on the left, figure on the right, one muted line under it, chevron on the far right. The whole row is the tap target. Use it everywhere instead of bespoke widgets.
7. **Accuracy is shown by things adding up.** Prefer a total that visibly reconciles ("$2,350 in · $1,126 spent = +$1,224") over more numbers. A row's figure matches the screen it opens.
8. **No control that does nothing.** If a row can't go anywhere, it has no chevron. Unfinished features stay hidden.
9. **Keep the machinery.** Loading skeletons, empty and error states with retry, offline banners, dark mode, and the production gates in `web/lib/live-pages.mjs` stay as they are.
10. **One column width on desktop.** For now, Overview is a single column up to 600px wide, with panels opening to its right, while Spending, Bills, and the other screens still use the full width. They converge on the Overview column rule as each screen is rebuilt in later PRs.

## Screen by screen

**Overview** (rebuilt first, Nov 30)
- Top: net worth, with its change for the chosen period when real history exists.
- Rows: Spent this month (of plan, with a thin pace bar), Income − spending (in and spent, so it adds up), This week (spent of caps, and what is over), Bills (due soon and overdue), Transactions (count this week).
- Behind a tap: the net worth chart and its period pills (panel), and the income-vs-spending history (panel).
- Gone from the surface: the period dropdown that repeated the pills, the ten-card caps grid, the week arrows, and the recent list. Overview is always the current week and ignores a `week` in its link. Caps and past weeks live on Spending's week view, which steps back through earlier weeks with the same arrows as Transactions. There is no Transactions tab; the Transactions row is the main way in.

**Spending**
- Top: spent this period, of the plan, with the Week/Month switch above it (the switch is the one choice this screen needs). The week view has previous/next week arrows (added Nov 30), so past weeks against caps live here.
- Rows: one per bucket, sorted by spend, each with a single thin bar. Drop the border around the total.
- Behind a tap: a bucket's transactions (the panel already exists). Move the full transaction list and its filter chips off this screen, behind an "All transactions" row.
- Merge "Buckets · Manage", "Edit budgets", and "Edit caps" into one Edit action for the current period.

**Accounts**
- Top: net worth, shown as assets − liabilities = net worth, so it reconciles.
- Rows: groups with their totals, then accounts. Drop the bordered card around each group; group totals should visibly sum to the top figure.
- Keep "Stale" and "est." but muted, not tinted chips. Loans stay collapsed.

**Bills**
- Top: what is due this week, with overdue called out in red only when there is any.
- Rows: one list in due order. The Paid switch stays on the row because marking paid is the main job.
- Drop the bordered cards around Overdue, This week, and Later; use plain section labels. Monthly and yearly recurring cost goes in one muted line under the headline.

**Goals**
- Top: the monthly total going to goals.
- Rows: each goal with saved of target and a thin progress line. The big ring moves to the goal's panel.
- Drop the per-goal cards.

**Caps and categories**
- Caps editing becomes part of Spending's week view instead of a separate page. Since Nov 30, the caps page opened from Spending returns to Spending's week view; opened anywhere else, it returns to Overview.
- The category drill keeps its panel; its title card becomes a plain headline.

**Transactions** (no tab of its own; reached from Overview's Transactions row and from a bucket's transaction list)
- Top: the week and its total, with the week arrows.
- Rows: one list grouped by day. "Add expense or income" stays as one button.
- The three-line Ledger conflict card moves into the transaction's panel; the row shows only a quiet "Corrected" mark.
