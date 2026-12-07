# Finance design direction

Written Nov 30, 2026. Finance already holds the right information. The problem is that each screen shows all of it at once. The reference is Muji: nothing decorative, everything on purpose, and so obvious in use that the calm is the surprise. This page sets the rules and says what changes on each screen. Overview is the first screen rebuilt to it. The rest follow one PR at a time.

App-wide color roles, type, motion, and the cohesion checklist are in `docs/DESIGN_SYSTEM.md`; since v10, the brick red below is the warn role, a true red.

## Principles

1. **Each screen answers one question.** Overview: where do I stand? Spending: where is my money going? Accounts: what do I have and owe? Bills: what recurring bills do I have, and when do they autopay? Goals: am I on track? Transactions: what happened?
2. **The number that matters comes first.** One headline figure at the top in large, plain type. Everything else is smaller.
3. **Detail is one tap away, not on the surface.** Charts, period pickers, history, and long lists live in the existing side panels (desktop) and sheets (phone), or on the screen the row leads to.
4. **Quiet type instead of decoration.** No bordered cards around single figures, no colored dots, no badges unless they carry meaning. Hierarchy comes from size, weight, and the muted color. Hairline dividers separate rows.
5. **Color means something.** Brick red (`--chart-negative`) is for what needs attention: over a cap, overdue, spending more than came in. Green is for gains. A negative net worth is a fact, not an alarm, so it is shown in ink.
6. **One kind of row.** Label on the left, figure on the right, one muted line under it, chevron on the far right. The whole row is the tap target. Use it everywhere instead of bespoke widgets.
7. **Accuracy is shown by things adding up.** Prefer a total that visibly reconciles ("$2,350 in · $1,126 spent = +$1,224") over more numbers. A row's figure matches the screen it opens.
8. **No control that does nothing.** If a row can't go anywhere, it has no chevron. Unfinished features stay hidden.
9. **Keep the machinery.** Loading skeletons, empty and error states with retry, offline banners, dark mode, and the production gates in `web/lib/live-pages.mjs` stay as they are.
10. **One column width on desktop.** Overview, Spending (with its caps sheet), Accounts, Bills, and Goals are a single column up to 600px wide, with panels opening to their right; the header and its action (Settings, Edit caps or budgets, Add) sit in that column too, so an open panel never covers them. The other screens still use the full width and converge on this rule as each is rebuilt.

## Screen by screen

**Overview** (rebuilt first, Nov 30; headline made swipeable Dec 1, FM)
- Top: a row of five headline cards Joe swipes through (CSS scroll-snap): Net worth, Cash, Debt, Spent this month, and Income this month. Every card has the same layout: a muted label, the big number in ink, one change line, and a quiet ink line chart about 104px tall. A card with no chart yet is just its number and the note, and the rows sit right under it. Dots under the cards show the position and are tappable; on desktop there are also small previous and next buttons, and the arrow keys work. The period pills (1W, 1M, YTD, 1Y, All) sit under the dots and apply to every card. Overview reopens on the last card viewed (kept in this browser only).
- Definitions: Cash is checking + savings + cash balances. Debt is credit cards + loans (installment and student included), shown as a positive amount owed. Net worth is assets − debt, the same roll-up as Accounts, so cash is part of assets and the three always reconcile. Hidden and closed accounts stay out of all three.
- History: net worth, cash and debt charts come only from the daily balance snapshot that starts recording the day this ships (today's point follows the figures until the day ends; past days never change). Until a card has two recorded days it shows the number and a muted "History starts Dec 1" instead of a line. Spent this month and income come from transactions: the value on a day is that month's total so far, daily on 1W and 1M, one point per month on YTD, 1Y and All. A month with no recorded transactions is a gap, never a $0 point. In preview, the seeded net-worth curve still fills the net worth card until real days exist; production never shows it.
- Change line: net worth, cash and debt show the change over the chosen period. Spent and income compare this month so far with last month through the same day ("vs. Oct 1–20"), shown only when last month has transactions. Color follows the good direction, not the sign: gain green when it moved the good way (net worth, cash or income up; debt or spending down), warn red only where the wrong way is genuinely bad (net worth down, debt up, spending up), and muted otherwise (less cash or income so far is often just timing).
- Scrubbing: dragging along a chart shows that point's value in the big number and its date in place of the change line, with a thin marker; letting go returns to today. Dragging on a chart never swipes the cards.
- Tapping a number opens its detail: Accounts for net worth, cash and debt, Spending's month for spent, and the income-vs-spending panel for income. The old net worth panel is gone; its chart lives in the card.
- Rows (unchanged): Spent this month (of plan, with a thin pace bar), Income − spending (in and spent, so it adds up), This week (capped spending of caps, the same figure as Spending's week headline, and what is over), Bills (the monthly cost of the recurring bills and the next autopay), Transactions (count this week).
- Gone from the surface: the period dropdown that repeated the pills, the ten-card caps grid, the week arrows, and the recent list. Overview is always the current week and ignores a `week` in its link. Caps and past weeks live on Spending's week view, which steps back through earlier weeks with the same arrows as Transactions. There is no Transactions tab; the Transactions row is the main way in.

**Spending** (rebuilt Dec 2, FO)
- Top: the Week/Month switch (the one choice this screen needs), then one headline in Overview's style: a muted label, the big figure, a thin bar, and one muted line. On desktop the column is 600px wide, like Overview, with panels opening to its right.
- Week answers "how am I doing against my caps?" The figure is spending in capped buckets of the caps total ("$311.93 of $390 caps"); the bar turns warn only when that is over. The line under it is the whole week: "$385.43 spent in all · $73.50 outside caps", so capped plus outside visibly makes the total. The total is every expense and refund on Transactions for the same week (transfers and income are not spending), less hidden buckets, which stay out of every total. The previous/next arrows above the headline step through past weeks.
- Week rows: every capped bucket (even at $0, since the cap still matters), sorted by spend, then an "Outside caps" label with its sum and the uncapped buckets and Uncategorized that have spending. Below them, a Transactions row (that week on the Transactions screen) and the Buckets row (Manage).
- Month answers "where did my money go?" The figure is spent this month, of the plan or estimate where shown, with "79% used · Day 20 of 30" under it and the hidden-buckets line when any are hidden. Rows are every bucket with spending plus Uncategorized, sorted by spend; they add up to the figure. Then the Buckets row, then the month's transactions as a quiet list with a count.
- One kind of row: label and figure ("$92 of $80"), a 4px bar, and a muted line ("115% · $12 over", "No cap", "Not in a bucket yet"), chevron at the right. Bars are muted against a cap, lighter as a share where there is no cap, and warn only when over; bucket colors no longer color the bars. Transaction rows keep their small bucket mark.
- Behind a tap: a bucket's transactions and its Edit (the existing panel), each transaction's detail and edit, Edit caps (week) and Edit budgets (month) in the header, and Manage buckets.
- Gone from the surface: the bordered card around the month total, the bucket filter chips over the month's transactions (a bucket's own transactions are its panel), the colored circle marks on bucket rows, and the Buckets · Manage line at the top (now a row at the bottom). A Week/Month switch keeps the old view up, dimmed, until the new one lands.
- Overview's This week row uses the same sum: capped spending of the caps total.

**Accounts** (rebuilt Dec 2, FO)
- Answers "what do I have and what do I owe?" The title is Finance, like Overview and Spending (Accounts when opened from More), with Add as the header's one action. On desktop the column is 600px wide, like Overview, with an account's panel opening to its right; there is no empty "Select an account" panel any more.
- Top: one headline in Overview's style: a muted "Net worth" label, the big figure in ink (negative included), and one muted line that reconciles it: "$26,472.36 assets − $155,664.00 debt".
- The figures are `balanceTotals` from `web/lib/headline.mjs`, the same function behind Overview's Net worth, Cash and Debt cards, so the two screens always agree (`web/lib/accounts-view.mjs`). Hidden and closed accounts count nowhere.
- Then two sections, Assets and Debt, each a heading with its total. Under each, the groups (Checking, Savings, Brokerage, Other; then Credit cards, Loans) are a muted label with the subtotal over hairline rows. Rows add up to their group, groups to their section, and the sections to the headline. Checking plus Savings is Overview's Cash.
- One kind of row: name and balance, one muted line (institution, Ledger or Manual, est., and "as of" for loans and stale balances), chevron. "Stale" stays in that line but muted, since the as-of date says it. When anything is stale, one warn line under the headline sums it up ("3 balances not updated since Nov 8"); the account's panel keeps Stale in warn. The colored account icons are gone.
- Hidden accounts come last under a muted Hidden heading ("Not counted in net worth"). "Balances as of …", which used to sit in the headline card, is a muted line at the bottom.
- Loans stay collapsed past five, and student loans still collapse into one row that opens Debts where Debts is shown.
- Behind a tap (unchanged): the account's panel with its balance, Stale or as-of, Hide from net worth (a failed change says so in the panel), and Recent transactions (each opens its detail); Edit and Delete for manual accounts; Add.

**Bills** (rebuilt Dec 2, FO; reworked the same day from Joe: a list of recurring autopay bills, no manual paid tracking)
- Answers "what recurring bills do I have, and when do they autopay?" The title is Finance, like the other Finance screens, with Add as the header's one action. On desktop the column is 600px wide, with a bill's panel opening to its right.
- Top: one headline in Overview's style: a muted "Recurring bills" label, the monthly cost of every bill ("$2,261.52 a month": monthly as is, weekly × 52 / 12, yearly / 12, rounded once), and one muted line with the next autopay ("Next: Internet (example), Nov 20").
- Next autopay: the stored due date, or, once that has passed, the first occurrence on or after today (a week, a month or a year at a time; a bill due on the 31st autopays on the last day of shorter months). Reading bills only rolls a stored date forward for a bill that was marked paid, so the screen works the date out itself and a bill never shows as overdue. The paid flag is ignored on screen; the data model and API are unchanged (`web/lib/bills-view.mjs`).
- Groups by next autopay, each a muted label with the sum of those next charges over hairline rows: This week, Later this month, Next month, Later. When the week runs into next month, those days are this week.
- One kind of row: name and amount, one muted line ("Autopays Nov 20 · Monthly · Utilities", with the account when there is no bucket), chevron. No color: nothing on this screen needs attention.
- Behind a tap: the bill's panel with its amount, "Autopays …", the facts (Next autopay, Repeats, Category, Paid from), and Recent payments as history; Edit (Delete at the bottom, which still asks); Add. The category picker uses the live buckets.
- Overview's Bills row says the same: the monthly cost, "a month · next Internet (example), Nov 20" (`billsRowSummary` in `web/lib/overview-rows.mjs`, built on the same view).
- Gone: the bordered cards around each group, the colored category marks, the Paid switch and any paid check, the Overdue and Paid groups, and the overdue warn line.

**Goals** (rebuilt Dec 6, FO)
- Answers "am I on track?" The title is Finance, with Add as the header's one action. On desktop the column is 600px wide, with a goal's panel opening to its right. The list loads in the browser with the shared skeleton, like Bills, so switching to Goals no longer waits on the server with the old screen up.
- Top: one headline in Overview's style: a muted "Going to goals" label, the monthly total going to goals ("$740 a month", `goalMonthlyCents`), and one muted line, "$24,240 saved of $46,600 · 4 goals". Each row's line shows its own monthly amount, so the rows add up to the headline (`web/lib/goals-view.mjs`). With no monthly amounts at all, the headline is saved of target instead.
- One kind of row: name and "saved of target", a 4px progress line in muted ink, one muted line ("67% · $220 a month · by Aug 2027", plus Yearly, Not started, Paused or Inactive), chevron. No rings, cards or goal colors on the list.
- Paused and inactive goals count nowhere. They stay behind a quiet "Show N hidden" at the bottom, then sit under a muted Hidden heading.
- Behind a tap: the goal's panel with the ring (ink, no color), saved of target, the facts (Monthly, Target date, Status, Type, In account) and the note; Edit in the panel header. Edit puts Saved first, since adding to a goal is the most common change; Delete is the warn row at the bottom and asks in the shared dialog. Add stays in the header.
- Gone: the per-goal cards, the colored rings on the list, the "$740 / mo" label, and the desktop card beside the list. The stored goal colors remain in the data but no screen shows them, so none of them clash with gain green.

**Caps** (rebuilt Dec 6, FO)
- Answers "how is my week's money split?" There is no separate caps page any more: Edit caps, the week view's one header action (in the 600px column on desktop), opens a "Weekly caps" sheet over Spending's week, and the sheet opens to the column's right on desktop. `/finance/caps` redirects there (`period=week&edit=caps`, keeping the week and asOf), and the open sheet lives in the URL, so back closes it.
- Top: one lead in the sheet: a muted "Each week" label, the caps total ("$390"), and one muted line, "6 buckets · move money between them". The caps are one envelope (the server keeps the total), so this is the same figure Spending's week headline ("of $390 caps") and Overview's This week row compare against. A hidden bucket keeps its cap but counts on neither screen, so then the line says what hidden buckets hold ("6 buckets · $120 in hidden buckets"), and shown plus hidden is the total (`web/lib/caps-view.mjs`).
- While Joe types, the same line reconciles the draft: "$380 placed · $10 left to place", or "$400 placed · $10 over" in warn. A save that doesn't balance gets the server's "That total has to stay $390."; a field that can't be read is named before anything is sent.
- One kind of row: the bucket's name (with a muted Hidden), and its cap in a right-aligned field, over hairlines. A $0 cap shows blank. No category colors. The rows are every bucket in the envelope, from the buckets API (which now carries each bucket's weekly cap), not a fixed list, so hidden buckets are included and saves send every cap. A bucket added later has no cap; the sheet says so.
- Save closes the sheet and the week shows the new caps. Cancel, Close, back, and Escape leave it unsaved. Empty: "No buckets have a weekly cap." Offline: fields and Save are off, with the offline note.
- Manage buckets (Hide, Rename, Remove, Add) is unchanged, except that Hide/Show now waits for its answer, so a quick double tap sends one change.

**Categories**
- The category drill keeps its panel; its title card becomes a plain headline.

**Transactions** (no tab of its own; reached from Overview's Transactions row and from a bucket's transaction list)
- Top: the week and its total, with the week arrows.
- Rows: one list grouped by day. "Add expense or income" stays as one button.
- The three-line Ledger conflict card moves into the transaction's panel; the row shows only a quiet "Corrected" mark.
