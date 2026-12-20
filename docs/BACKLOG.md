# joehub User Stories — Draft Backlog

> Scrubbed copy for the public repo. Real balances, account and loan counts, lender names, and other personal finance details were removed. The original stays with Joe and is not committed.

Joe's confirmed product scope for joehub, organized into epics: MVP (To-do and Grocery), Finance, Jobs, and Journal (Development forecasting was dropped Dec 9). As of Nov 25, 2026, development has resumed. Production is live with Tasks, Grocery and Finance, including Goals and Spending. Every former wishlist item is mapped to a story; nothing was dropped.
Status and roles
Paused Nov 24, 2026, 7:30 PM ET; resumed Nov 25 at Joe's word.
FN-7 Buckets merged Nov 25 (PR #82, main 9650ff81). Production shows Tasks, Grocery and Finance: Overview, Accounts, Bills, Goals and Spending, on Joe's real data. Categories is folded into Spending (FN-6, PR #68), and buckets can be hidden, renamed, added and removed (FN-7, PR #82): bars fill against the estimate, and over-budget shows in brick red. Goals went live Nov 19 (PR #72, Joe approved). Also live: speed polish (PR #71), No estimate copy (PR #78), XE side panels, v9 dark mode and XD skeletons. Debts stays hidden until the figures are refreshed and Joe approves. Jobs and Journal stay hidden (fixture-only). Brand (v10) still waits on Joe's final approval. The next pick is in Epic order, under Proposed next.
Nov 11 snapshot, kept for history.
As of Nov 11, 2026, 3:09 PM ET: MVP (To-do and Grocery) is done and live in production on Joe's real data. The one-time Notion copy happened Nov 11; there is no sync, and preview stays synthetic. GF (live bot updates) comes later in this epic. XA and XB are accepted. Production nav gate (#39, 2b084ec) is live, so production shows only Tasks, Grocery and Finance. #40 hotfix is live (4f5ff6c): Spent this month shows the amount spent only until monthly budgets ship. Finance is active: FA–FD are live (PR #31); Accounts is live (PR #33), grouped by type; Bills is live (PR #35) and starts empty; P3 cleanups are live (PR #34). Goals data was imported one time from Notion Goals / Funds (10 goals); the v8 Goals UI is pending. #36 Debts is accepted pending a one-line green-underline fix, merging when CI is green; Debts stays hidden in production. #37 PR B Categories is in progress: budgets prefilled from monthlyCapCents (utilities and school as weekly × 52/12 or blank), labeled as estimates and editable; ETA around 5 PM ET. Next is v11 · Tasks/Grocery polish (in design with Artie, then Tinker builds). Then the Goals UI, plus the rest of the designed v8 work (FJ monthly budgets on Categories, FK chart polish, and FL monthly income vs spent). After that: dark mode (v9-dark), designed. Brand (v10) is designed and on hold for build until Joe gives final approval. Merges to main auto-deploy to production after Cato acceptance and green CI. Nothing here authorizes paid services or cutovers. Nothing sets estimates or dates for queued work.
Joe
Defines stories with Cato; final product decision
Cato
Defines stories with Joe; owns scope and acceptance criteria; accepts each story when done
Artie
Designs each page in the existing joehub Figma file (style, UX/UI and functionality), including empty, error and offline states
Tinker
Implements from Artie's Figma design and demonstrates proof
Current app
Production (main 9650ff81) shows Tasks, Grocery and Finance: Overview, Accounts, Bills, Goals and Spending, on Joe's real data. Preview stays synthetic. Development paused Nov 24 and resumed Nov 25. Not every backlog feature is finished.
Labels
Requirements are confirmed by Joe. Acceptance details marked (proposed) still need his review.
Process
Decided Nov 9, 2026:
1.
Joe and Cato define the user stories.
2.
Artie designs each page in the existing joehub Figma file (style, UX/UI and functionality). Prior Figma work for joehub is the design source to implement.
3.
Tinker implements from that Figma design.
4.
Cato accepts when the story meets the definition of done.
Process improvements
Candidates as of Nov 11, 2026, 2:50 PM ET. Not decided.
1.
Always queue the next task at each merge.
2.
Tinker self-checks against Artie's design before review.
3.
Run two coding jobs in parallel when PRs don't touch the same code.
4.
One shared review folder per PR.
5.
A decision log on this Page.
6.
Lock spacing, weights and widths in Artie's specs.
Global definition of done
For every story, in this order (decided Nov 9):
1.
First and foremost: the user task the story exists for is accomplished end to end on deterministic synthetic fixtures.
2.
Then: the frontend is shown to match the corresponding Figma design — side-by-side at 390 and 1280, with any deviations listed.
3.
Every visible in-scope control, link, endpoint and chart filter works end to end on deterministic synthetic fixtures.
4.
Each shipped workflow is usable on both phone and computer, with loading, empty, error and offline states.
5.
Automated tests cover each acceptance case, and Joe has watched a demo of the complete task on both devices.
6.
No secrets, live data or personal records leak into the UI, logs, headers or the repo.
7.
No control looks real when it does nothing. Planned features are hidden, not shown as dead buttons.
8.
No incomplete story ships. A thin slice ships only if it completes a whole task.
Data and source of truth

| Mode                | Meaning                                                                                                                                                                                              | Status                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Demo fixture        | Read-only synthetic data that loads the same way every time                                                                                                                                          | In use                        |
| Synthetic test mode | Synthetic records that can be added, edited and removed. They behave like normal tasks: they persist until the user deletes them or until joehub goes live. No automatic reset. Decided Nov 9, 2026. | Decided Nov 9                 |
| Live data           | Real records. Tasks, Grocery and Finance already use them in production. Turso cutovers, Debts go-live, and Jobs and Journal still need Joe's OK                                                     | In use; further moves need OK |

| Domain              | Authority today                    | Intended future (confirmed intent)                                                                                                                                                                |
| ------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks and groceries | Turso since Dec 14              | Turso (libSQL), chosen Nov 18. Read and written by both bots and the app                                                                                                                          |
| Finance             | Turso since Dec 14              | Turso (libSQL), chosen Nov 18. Ledger fills it from the existing Grok Bot account connections. The app reads it and writes manual entries and corrections there. No direct bank import in the app |

Joe chose Turso as joehub's source of truth on Nov 18. The code for the move is merged (S1–S5, S7 Grocery, S9 Finance reads, S11 Finance writes, as PRs #73–#81; there is no S10). Done Dec 14: every area was copied, verified, and flipped to Turso in production (S6 Tasks, S8 Grocery, S12 Finance, then Jobs and Journal from the Notion export). S13, merging the box database, was dropped because it held only test data. S14, retiring the Upstash area code, is proposed and waits on Joe. Synthetic test persistence is decided (Nov 9).
Done-task retention, decided Nov 9.
In joehub, Done tasks stay hidden from the default view, remain searchable for 7 days after being marked Done, then are auto-deleted. That resolves the earlier conflict with keeping completed tasks searchable. The existing Notion nightly cleanup routine is unchanged and is not part of this decision.
Epic order
Decided Nov 10, with status as of Nov 25, 2026, ET. Development paused Nov 24, 7:30 PM ET, and resumed Nov 25. XA, XB, XD and XE apply to all shipped work and are accepted. v9 dark mode, XD skeletons and XE side panels are live.

| #   | Epic                    | Stories                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Status         |
| --- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | MVP                     | To-do and Grocery, live in production on real data. XA and XB accepted. v11 polish has shipped. GF (live bot updates) comes later in this epic.                                                                                                                                                                                                                                                                                                                                                     | Live           |
| 2   | Finance                 | FA–FD, Accounts, Bills, Goals and Spending are live, with Categories folded into Spending (FN-6, PR #68). Speed polish (PR #71) and No estimate copy (PR #78) are live. Debts is built and stays hidden until the figures are refreshed and Joe approves. FN-7 Buckets is live (PR #82). Next: FN-8 transaction edits, history by name, AE, then FM. Investments VA–VD and the rest of later finance stay queued. Brand (v10) is designed, on hold until Joe approves. | In progress (FN) |
| 3   | Development forecasting | Removed Dec 9 (DA–DF dropped)                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Queued         |
| 4   | Jobs                    | JA and later Jobs stories, including Interviews and offers (IA, IB). Fixture-only and hidden; a demo-controls PR is queued before they go live.                                                                                                                                                                                                                                                                                                                                                     | Queued; hidden |
| 5   | Journal                 | LA, LB, LC, LD. Built on real entries (Turso); the sample feed is removed and entries can be edited and deleted (Dec 17). Live in production since Dec 17 (Joe's OK).                                                                                                                                                                                                                                                                                                                                                    | Built; hidden |

Home is in Later / undecided, which is unranked. Brand, RL, LS and XL were added to Proposed next on Nov 30. The dark mode option (UX) has shipped as v9 dark mode.
Proposed next (updated Dec 7)

| #        | Item                           | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Done     | FO · Calm Finance screens      | Every Finance screen rebuilt calm, one per PR: Overview (PR #86), Spending (#92), Accounts (#93), Bills (#95), Goals (#96), Caps (#97), Transactions (#98). Direction in docs/FINANCE_DESIGN.md |
| Done     | RL · Versioned releases        | Merged Nov 30 (PR #87); v0.87 was the first release |
| Done     | Brand + LS · v10 and launch    | Merged Dec 1 (PR #88) |
| Done     | XL · Loading and depth         | Timing, matching skeletons, continuity, and depth tokens across every screen, plus the Brand review follow-ups |
| Done     | FM · Swipeable Overview headline | Merged Dec 2 (PR #90): five swipeable cards with a scrubbable chart, plus a daily balance snapshot |
| Done     | TG · Tasks and Grocery polish  | Merged Dec 2 (PR #91) |
| Done     | FN-8 transaction edits         | Part 1 (rename, note, tags) merged Nov 30 (PR #84). Part 2 merged Dec 7 (PR #99): exclude from variable spending, and mark recurring, which creates a bill on Bills seeded from the transaction |
| Done     | History by name                | Merged Dec 7 (PR #100): a spend chart and the list of transactions under that merchant or name. Matches on the effective name, trimmed and case-insensitive; excluded rows are listed but not counted                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Done     | AE · Group and hide accounts   | Merged Dec 7 (PR #101). Manual groups; the student loans start pre-grouped; hiding a group takes it out of net worth and the Overview chart, with an excluded note                                                                                                                                                                                                                                                                                                                                                |
| Done     | FM · Overview metric           | Replaced Dec 1 by the swipeable headline above |
| Done     | Turso cutovers                 | Done Dec 14: Tasks, Grocery, Finance, Jobs and Journal all run on Turso in production. S13 dropped (test data only). S14, retiring the Upstash area code, is proposed and waits on Joe |
| After FN | Debts go-live                  | Built and hidden. Needs a refresh of the real figures and Joe's OK                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Done     | FE · Search and filter transactions | Merged Dec 7 (PR #102): search across all time (name, note, tags, amount) plus Bucket and Kind filters on Transactions; empty state clears in one tap |
| Review   | FF · Compare periods           | A Compare row on Spending's Week and Month opens a panel: this week or month against the one before (months also the same month a year back when it has data), total and difference, then each bucket with every figure and its change. Same totals as Spending; a period with no transactions reads No data. Arrows step back and forward. A month in progress runs against earlier months through the same day; weeks are whole weeks |
| Later    | Rest of Finance                | FI swipe review (FF in review); FG cashflow forecast; FH CSV export; Investments VA–VD                                                                                                                                                                                                                                                                                                                                            |
| Later    | Other epics                    | GF live bot updates; Journal go-live (built with LD on Dec 17; waits on Joe's OK)                                                                                                                                                                                                                                                                                        |

Proposed by Cato. Work resumed Nov 25. Joe picks the order.
Bot connector (added Dec 14, 2026; order waits on Joe's OK)

Joe's bots are Grok chats with custom instructions. They reach data only through connectors (today Notion), so they can't send the ingest API's web requests or hold a secret. Joe decided Dec 14: build a JoeHub connector (a remote MCP server inside the app) that each bot adds in Grok the way it adds Notion. The bots never get a raw Turso key: a Turso key can't be limited to one area, and finance and jobs are stored as structured records that a hand-written SQL write could break. Notion is retired for the bots and kept as a frozen archive until the Notion jobs import is done. Flows: Bank → Plaid → Ledger → connector → Turso → JoeHub; Joe asks Cato → Cato → connector → Turso → JoeHub.

| ID  | Story                                   | Key acceptance (proposed) |
| --- | --------------------------------------- | ------------------------- |
| MA  | Connector with Cato's tasks             | `/api/mcp` serves MCP over streamable HTTPS. Each bot authenticates with its own role token (the BR tokens; a header, with a fallback if Grok's custom connector only takes a URL). A bot lists only the tools its role allows, and calling any other answers not allowed. Cato can add a task, update a task he added (by his own id), and list open tasks. A change shows in Tasks after a reload. A missing or revoked token is refused. Every write records the bot's display name |
| MB  | Ledger writes finance                   | New role finance-writer. Ledger can save transactions and account balances from Plaid. Saving again with the same Plaid id updates the row instead of adding a second. Joe's corrections and manual entries are never overwritten (FD). Money is whole cents and dates are America/Detroit days. Works on whichever store Finance is on |
| MC  | Scout and Archer on the connector       | Scout's post-roles and Archer's save-investments tools do what the ingest endpoints do today, with the same duplicate and replace rules |
| MD  | Bots can read their lane                | Read tools return only the caller's area and only the answer, not whole tables: Cato today's and overdue tasks plus the grocery list, Ledger balances and recent transactions, Archer balances |
| ME  | Cato writes grocery and journal         | Cato can add grocery items and save a check-in entry. Journal entries save while Journal stays hidden |
| MF  | Bot guide v2                            | The guide sheet Joe pastes into each bot explains the connector, each bot's tools, and the Notion freeze. Fictional examples only |

Cross-cutting stories
XA and XB apply to every shipped workflow and are accepted. XC is a proposed technical acceptance. XD (shimmer loading) and XE (slide-in overlays) were added Nov 11 as app-wide patterns; they apply to every shipped workflow going forward.
XA · Works equally on phone and computer
1.
Every control in a shipped workflow can be reached and used on a phone-width screen and on a desktop browser.
2.
Nothing is cut off and no row requires sideways scrolling to act. Touch targets are usable on the phone (proposed).
3.
Each acceptance demo runs on both a phone and a computer.
XB · Read previously loaded lists offline
1.
Lists that were loaded earlier stay readable offline.
2.
Offline or stale data is clearly marked, with the time it was last updated. Balances are never shown as live.
3.
Edit controls are disabled or clearly unavailable offline. Offline edits and queued changes are not required.
4.
How sensitive cached data is secured, and how long it is kept, is a technical proposal. Only synthetic data is cached until that is approved.
XC · Shared data store (proposed technical acceptance)
XD · Shimmer loading
App-wide pattern, decided Nov 11 interview. Comes after v9 dark mode so new screens follow it.
1.
Loading states are a skeleton of the actual page — the same cards and rows, just pulsing — so the wait feels lighter.
2.
Applies to every shipped workflow, every screen. Existing pages get the same treatment in this story.
3.
If the page is already in hand, no shimmer flashes for a split second.
4.
Empty, error and offline states are unchanged.
XE · Slide-in overlays
App-wide pattern, decided Nov 11 interview. Comes after v9 dark mode so new screens follow it, along with XD.
1.
On the phone, opening an account, a transaction, or an edit surface — and anything else that can be an overlay rather than a full page — slides in from the right. Joe can dismiss it by swiping it away or tapping X. The previous screen stays at the same scroll position.
2.
On the computer, it is a panel beside the page so Joe can still see what is underneath. He can scroll the page behind; clicking outside the panel closes it.
3.
Opening a transaction or other detail from an overlay opens inside the same panel, not a second one.
4.
Top-level tabs and navigation stay full pages. Short confirms, such as delete, stay small dialogs (Cato product call, Nov 11). Applies app-wide going forward; existing bottom sheets and full-page edits are migrated in this story.
1 · MVP
To-do and Grocery are done and live in production on Joe's real data. XA and XB are accepted. GF (live bot updates) comes later in this epic. v11 · Tasks/Grocery polish shipped Nov 11.
To-do list
Confirmed: a title is the only required field. Description or notes, due date, priority, status and project are optional. The default view shows all unfinished tasks, including ones without a due date, sorted newest first. Completed tasks are hidden from the default view, searchable for 7 days after being marked Done (and can be reopened in that window), then auto-deleted. Seeing bot-assigned tasks is selected, but an assignee field or assign control is not. Priority values match Notion To-Do: High, Medium, Low. Statuses: To do, Doing, Blocked, Done. Synthetic test tasks behave like normal tasks and persist until deleted or until go-live (no auto reset). In every story below, changes are made in synthetic test mode and must still be there after a hard reload and a new session, on both phone and computer. All of the above decided Nov 9, 2026; workflow 1 is unblocked on these points.
TA · Add a task
Figma frame: (pending from Artie)
1.
Entering a title and saving adds the task to the default view right away, and it is still there after a reload.
2.
Optional fields can be left blank, or set at creation.
3.
A blank title cannot be saved, and the title field shows an error.
4.
Cancel or Escape saves nothing.
5.
If saving fails, the input is kept, an error appears, and retrying creates exactly one task. A double-click on Save creates one task.
TB · Edit a task
Figma frame: (pending from Artie)
1.
Title, description or notes, due date, priority, status and project can each be changed, and the change is still there after a reload.
2.
A field can be cleared, except the title.
3.
Due dates use America/Detroit. A task due today counts as today's task at any hour of that day.
4.
Cancelling restores the original values. If saving fails, the stored task is unchanged and an error appears.
5.
Allowed priority values match Notion To-Do: High, Medium, Low (decided Nov 9). Allowed statuses: To do, Doing, Blocked, Done (decided Nov 9).
TC · Complete, search and reopen
Figma frame: (pending from Artie)
1.
Completing a task removes it from the default view. It remains searchable for 7 days after being marked Done, then is auto-deleted (decided Nov 9). Within that window it is still there after a reload.
2.
Search finds completed tasks by title within the 7-day window, and shows them as completed. After auto-deletion they are gone from search.
3.
Reopening a completed task within the 7-day window returns it to the default view, and that holds after a reload.
4.
Searching with no matches shows an empty state.
TD · Default view and organize by status or project
Figma frame: (pending from Artie)
1.
The default view shows every unfinished task, dated or undated. Default sort is newest first (decided Nov 9).
2.
Grouping or filtering by status or project shows exactly the matching tasks. Tasks with no project or status appear in their own group.
3.
With no unfinished tasks, an empty state appears. A filter with no results can be cleared in one step.
TE · Delete a task
Figma frame: (pending from Artie)
1.
Delete asks for confirmation. Once confirmed, the task is permanently gone, including after a reload and from search.
2.
Cancel changes nothing. If deleting fails, the task stays and an error appears.
TF · See bot-assigned tasks and progress
Figma frame: (pending from Artie)
1.
Tasks assigned to a bot show which bot has them and their progress, read-only.
2.
There is no assignee field and no assign or reassign control.
3.
When a bot changes progress, the task shows the update on its next load (live updates are proposed).
Grocery list
GF (see bot changes without refreshing / live bot updates) comes later in this epic.

| ID  | Story                              | Key acceptance (proposed)                                                                    |
| --- | ---------------------------------- | -------------------------------------------------------------------------------------------- |
| GA  | Add, rename or remove an item      | Each change holds after a reload. A blank name is rejected. Remove asks for confirmation     |
| GB  | Check or uncheck an item           | The state holds after a reload                                                               |
| GC  | Quantities and notes               | Saved with the item. An invalid quantity is rejected                                         |
| GD  | Group by store section             | Every item appears in exactly one section, and items without a section get their own group   |
| GE  | Clear purchased items              | After confirmation, removes only checked items. Unchecked items stay                         |
| GF  | See bot changes without refreshing | A bot's change appears without a manual refresh. A conflict with an unsaved edit is surfaced |

There are no store, cart or purchase features.
v11 · Tasks/Grocery polish (Joe, Nov 11 3:09 PM ET)
Shipped Nov 11. Acceptance details were proposed at the time.

| ID  | Story                                                | Key acceptance (proposed)                                                                                                                                              |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TG  | Rename Project to List                               | The Project field is renamed List. It is a dropdown select of the lists that exist. The change holds after a reload                                                    |
| GG  | Section as a dropdown                                | Grocery Section is a dropdown select of existing sections, not free text. Every item still appears in exactly one section; items without a section get their own group |
| TH  | Colored cards when a Status or List filter is active | When the Status or List filter is active, cards take on that status's or list's color for visual separation                                                            |
| TI  | Date created on each task                            | Each task shows a small Date created, to make cleanup easier. Whether existing tasks have createdAt for backfill is still open                                         |

2 · Finance
All money stories, in this delivery order: a. Category budgets and transactions (FA–FD; Artie's v5 design is done as PNGs); b. Accounts (AA–AD); c. Bills and subscriptions (BA–BC); d. Debts, savings and goals (SA–SD); e. Investments (VA–VD, read-only, Archer-owned; plus unranked future story Investments · Archer investment playbook); f. Later finance stories (FE, FF, FH, FI, FJ, FK, FL, unranked within this group; FG cashflow forecast after Accounts and Bills).
Category budgets and transactions
Artie's v5 design is done as PNGs.
Weekly budget periods run Monday through Sunday in America/Detroit (decided Nov 9). Monthly periods use calendar months in America/Detroit.

| ID  | Story                             | Key acceptance (proposed)                                                                                                                                                                                                                                                                                                                                      |
| --- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FA  | Category budgets                  | A weekly or monthly limit per category. Weekly weeks start Monday. Shows spent, remaining and days left, with days left correct on a period's first and last day (Monday and Sunday for weekly). Opening a category lists transactions that add up to its spent amount. Moving budget between categories keeps the total the same, and over-moves are rejected |
| FB  | Safe-to-spend per category        | Remaining equals limit minus spent for the period. Going over shows a negative amount, clearly marked. Periods use America/Detroit boundaries with Monday-start weeks, so 11:59 PM Sunday ends the week and Monday midnight starts the next                                                                                                                    |
| FC  | Transactions                      | Manual entry of expenses and income (income never counts as spending). Recategorizing updates both categories. Marking a transaction as a transfer removes it from spending. All of these hold after a reload, and cancel or a failed save changes nothing. Period attribution follows Monday-start weeks and calendar months in America/Detroit               |
| FD  | Corrections beat Ledger refreshes | A correction stays in place through a simulated refresh until Joe explicitly resets it, with confirmation. The original imported value can be seen. Manual entries are never overwritten                                                                                                                                                                       |

Weekly dining-out spending is one use of FA. Rollover was not requested, and that is not a permanent exclusion.
Accounts

| ID  | Story                                  | Key acceptance (proposed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AA  | See balances by account and group      | Individual account balances are shown, grouped by type (Banking, Investments, Cards, Loans, and so on). Each balance shows when it was last updated. Stale or offline figures are marked and never shown as live (see XB). Nov 11: this grouping is covered by the in-flight Accounts work, PR #33 from Artie's v6                                                                                                                                                                                                                                                                                                                               |
| AB  | See net worth trend                    | Joe can see how net worth has changed over time, from recorded balances only. Missing points are never filled in or guessed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| AC  | See available vs set-aside cash        | Joe can see how much cash is available to spend versus set aside (earmarked vs spendable). The figures hold after a reload and are never shown as live if stale                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| AD  | Account detail and recent transactions | Opening an account shows its recent transactions and last-updated time. The list is still there after a reload                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| AE  | Group and hide accounts                | Joe can pick accounts and group them himself. A group shows as a parent with the combined balance, and the individual accounts expand and collapse. The student loans start already grouped. Joe can hide any group in one action; hiding takes those accounts out of net worth and the Overview chart, and Overview shows that some accounts are excluded. Showing the group again restores them to the list, net worth, and the chart. The preference holds after a reload. Individual account detail (AD) still opens from a sub-row. Decided Nov 11 interview. Later Finance story, after the in-flight Finance work and v9 dark |

Bills and subscriptions
Paid, unpaid and overdue bill tracking stays not selected. Auto-cancel remains excluded. FN also adds a bill automatically when Joe marks a transaction as recurring (weekly, monthly, or annually).

| ID  | Story                                     | Key acceptance (proposed)                                                                                                                                                          |
| --- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BA  | See upcoming bills and recurring cost     | Upcoming amounts and due dates are shown, along with monthly and yearly recurring cost. Dates use America/Detroit. With none, an empty state appears                               |
| BB  | Add or edit a recurring bill              | Joe can add or edit a recurring bill, including the paying account. Changes hold after a reload. Cancel or a failed save changes nothing. Changed Dec 7 (Joe): a recurring payment or subscription can be put on a simple schedule by hand: weekly, every 2 weeks, monthly or yearly, and optionally ends after N payments or on a date (installments). An installment can link to an Owed debt so each paid installment lowers what is owed. |
| BC  | Track renewal and cancellation intentions | Joe can record a renewal or cancellation intention for a bill. This is tracking only: it never cancels, pays or messages a provider automatically. The record holds after a reload |

Debts, savings and goals

| ID  | Story                                         | Key acceptance (proposed)                                                                                                                                                                                                                                                                                                 |
| --- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SA  | See debt balances, rates and minimum payments | A Debts tab lists all debts, including student loans, cards, and other debts (Nov 11). Each debt shows its balance, rate and minimum payment, with a last-updated time. Stale figures are marked and never shown as live. Changed Dec 7 (Joe): no separate Debts tab. The Debt side of Accounts splits into three groups: Loans, Cards, and Owed (money still owed on a payment or to a person, entered by hand with an amount left and an optional due date). Tapping a debt shows balance, rate, minimum and due or payoff date, with last-updated time. Owed counts in the debt total and in the cashflow forecast. The hidden Debts page is retired. |
| SB  | Compare payoff plans and debt-free dates      | Joe can compare payoff plans and their debt-free dates. Every assumption is listed. Missing inputs are marked unknown, never invented. Changed Dec 7 (Joe): payoff plans open from the Debt total on Accounts (and the Debt card on Overview), not a Debts tab. |
| SC  | Savings goals, progress and contributions     | A goal has a target and date, plus progress and contributions. Changes hold after a reload. Cancel or a failed save changes nothing. Nov 11: production Goals is empty; populate from Joe's real data. A Notion source exists: the Goals / Funds database under CATO's Hub / Databases, and the Goals page under Finances |
| SD  | Set aside money per payday                    | Joe can set aside an amount per payday. That set-aside is reflected in the available vs set-aside view (AC). Changes hold after a reload                                                                                                                                                                                  |

Investments
Read-only. No trading. Archer keeps ownership of the plan and any trades.

| ID  | Story                                   | Key acceptance (proposed)                                                                                                                 |
| --- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| VA  | Holdings and allocation across accounts | Holdings are shown across accounts, with allocation. Figures show when they were last updated and are never shown as live if stale        |
| VB  | Performance, contributions vs gains     | Joe can see performance history and contributions versus gains, from recorded figures only. Missing points are never filled in or guessed |
| VC  | Dividends and income                    | Dividends and income are shown from recorded figures only, with a last-updated time                                                       |
| VD  | Archer plan and progress                | Joe can see Archer's plan and its progress, read-only. There is no control to trade, change the plan or message Archer                    |

Investments · Archer investment playbook
Future feature, unranked. Exact scope and data path to be defined with Joe and Archer.
1.
Archer, Joe's Robinhood portfolio-manager bot, provides a per-investment or portfolio playbook: thesis, target allocation, buy/hold/trim rules, and review cadence.
2.
The playbook is shown read-only in joehub. Only Archer may trade; joehub never trades.
Later finance stories
FE, FF, FH, FI, FJ, FK, FL, FM and FN are unranked within this group. FO (calm Finance screens) is in progress as of Nov 30. FI follows the FA–FD slice (transactions and corrections). FG (cashflow forecast) comes after Accounts and Bills (decided Nov 10). FM and AE were added Nov 11 from Joe. FN was added Nov 12 and comes after XD and XE so new screens follow those patterns.

| ID  | Story                                   | Key acceptance (proposed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FE  | Search and filter transactions          | Search and filter find the matching transactions. A search or filter with no results shows an empty state that can be cleared in one step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| FF  | Compare periods                         | Joe can compare spending or budget totals across Monday–Sunday weeks and calendar months in America/Detroit (decided Nov 10). Figures are shown side by side, with no invented values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| FG  | Cashflow forecast and upcoming balances | Depends on Accounts and Bills existing first (decided Nov 10). Shows a forecast and upcoming balances from known inputs only. Missing inputs are marked unknown, never invented. Stale balances are never shown as live (see XB)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| FG-2 | Recurring income for the forecast | Joe can record recurring income, such as a paycheck (example: Paycheck, $1,500, every 2 weeks, into Everyday checking): name, amount, next date, how often it repeats (weekly, every 2 weeks, monthly or yearly) and the cash account it lands in. He can add, edit and delete it, deleting asks for confirmation, and saved income is still there after a reload. The 30-day forecast adds each income on its dates and labels it as income. Income that lands in a non-cash account, or has no amount, is listed under Not counted. The forecast footnote says it counts the recurring income Joe entered. With no income entered the forecast behaves as before. Income is not on the Overview headline cards |
| FH  | Export records                          | Joe can export records as a CSV file (decided Nov 10). A failed export changes nothing and shows an error                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| FI  | Swipe-review transactions               | A queue of new or unreviewed transactions is shown one card at a time. With none, an empty state appears. Swipe right or tap Looks good marks the current transaction reviewed as-is; that holds after a reload. Swipe left or tap Fix opens the recategorize/correction sheet (see FC and FD). Undo restores the last swipe. At 1280, keyboard and button equivalents do the same as the swipes. A correction made here stays through a simulated Ledger refresh until Joe explicitly uses Reset to Ledger, with confirmation; the original imported value can be seen. Cancel on the sheet changes nothing. In-UI copy stays minimal. Spec note: proposed button labels are Looks good and Fix. Polish (Dec 7, Joe): the swipe must track the finger smoothly with no lag; while dragging, the card shows which way it will go (Looks good / Fix); after release, a brief confirmation says what happened with Undo; first use shows a one-line hint, visible buttons, and a 'N of M' count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| FJ  | Categories tab shows monthly budgets    | Folded into FN Dec 9: done, since Spending shows each bucket\'s monthly budget. Original: the Categories tab shows each category's monthly budget, not weekly spend (Nov 11). Weekly period rules in FA–FD are otherwise unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| FK  | Polish the finance chart                | Merged into FO Dec 9; build it as part of the Finance polish pass. The finance chart animates when the timeframe changes and shows the percent increase or decrease for the selected period. Figures come from recorded history only; missing history is marked, never invented. Spec note: YTD history was not imported and is needed for this. Built on the Overview headline (Dec 9): period morph, amount and percent with a period label, "since <day>" where history starts mid-period; other Finance screens are follow-ups                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| FL  | Monthly income vs spent chart           | A monthly bar chart compares total income against total spent for each month. Figures come from recorded history only; missing months are marked, never invented. Joe's reference is Rocket Money's Spending screen: month cards each hold an income bar and a total-spend bar, with Week/Month/Quarter/Year pills, the current month highlighted, and a legend                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| FM  | Swipeable Overview headline         | Changed Dec 1 by Joe (replaces the Nov 11 settings picker; net worth is no longer the fixed headline). The Overview headline is a row of five cards Joe swipes through, Robinhood style: Net worth, Cash, Debt (loans and cards), Spent this month, and Income. Every card has the same layout: a big number, a muted change line, and a line chart with the shared period pills. Dragging a finger along the chart reads the value on that day. Dots show the position, and Overview reopens on the last card viewed. The five rows below stay. Spending and income charts come from transactions. Net worth, cash and debt charts come from a daily balance snapshot that this story starts recording; until there is history, the card shows the number and a quiet note saying when history starts. Figures come from recorded history only, never invented. Built after XL, on its motion and depth tokens |
| FN  | Spending                                | The Categories tab is renamed to Spending. On that page Joe can hide, rename, add, and remove buckets; a hidden bucket drops out of the list and out of spend totals everywhere, including Overview income-vs-spent, and those figures always match. Showing a hidden bucket again restores it to the list and the totals. On a transaction Joe can rename it, add a note and tags, exclude it from variable spending, and mark it as recurring (weekly, monthly, or annually); a transaction marked recurring appears on the Bills page. Recurring and exclude are independent switches — neither flips the other. A history-by-name view shows a spend chart and the list of transactions under that merchant or name. Changes hold after a reload. Cancel or a failed save changes nothing. Split, rules, and a reviewed mark are out of this story. Joe's Rocket Money transaction pages are the reference for organizing a transaction, in joehub's own design. Decided Nov 12 interview. Later Finance story, after XD and XE. The first slice went live Nov 18. FN-6 (PR #68) folded Categories into a single Spending tab and is live: bars fill against the estimate, and over-budget shows in brick red. FN-7 Buckets is live (PR #82, merged Nov 25). FN-8 part 1 (rename, note and tags) is live (PR #84); part 2 (exclude, and recurring as a bill made from the transaction) is in review. Still to build: history-by-name |
| FO  | Calm Finance screens                    | Dec 9: now the Finance polish pass and includes FK (chart animation and percent change). Every Finance screen answers one question, leads with the one figure that matters, and keeps detail one tap away in the existing panels and sheets. Rows share one pattern (label, figure, one muted line, chevron). Color marks only what needs attention. Totals on a screen visibly add up and match the screen a row opens. Same data and endpoints; loading, empty, error and offline states, dark mode, and the production gates are unchanged. Works at 390 and 1280. Direction in docs/FINANCE_DESIGN.md. One screen per PR: Overview first (Nov 30), then Spending, Accounts, Bills, Goals, Caps, Transactions. Raised by Joe Nov 29: Finance shows too much at once. Open question for Joe: FM names net worth as the default headline, and Overview keeps it; say if spending this month should lead instead Dec 2, from Joe: Bills is a list of recurring autopay bills (what he has and when they typically autopay), with no manual paid tracking; it leads with the monthly cost and the next autopay |
| FP  | Overview overhaul                      | Added Dec 16 from Joe: "finance overview page needs an overhaul, especially the chart." Acceptance: (1) the chart is taller (160px phone, 200px desktop), balance lines are spaced by real dates, and the line is colored by the change line's tone (gain good way, warn bad way, ink otherwise) with a dotted start-of-period line, a today dot, and start and end dates under it; (2) period pills only list periods that draw something different from All, and mark All when the chosen one is left out; (3) spent and income draw this month against last month (dashed) by day of the month, with a key instead of pills, and scrubbing shows last month's figure on the same day; (4) Overview rows are grouped under This month and Ahead; (5) loading skeleton, dark mode, offline, production gates and the existing scrub and swipe behavior are unchanged. Direction in docs/FINANCE_DESIGN.md |
| FQ  | Finance check-in                        | Added Dec 17 from Joe: Finance "needs to be more guided … not fun to look at and not super intuitive." The top of Overview, above the swipeable cards, says in one plain sentence how the month is going ("On pace: $412 spent of $1,430, with 14 days left") and lists up to three things worth doing now, each one tap from where it gets done: sort new transactions (opens swipe review, FI), balances not updated in a week (opens Accounts), a bill autopaying in the next 3 days, a bucket over its cap this week. (A goal with no money added this month is left out: goals don't record when money was added.) Each item says why in one line and can be dismissed for today. When there is nothing to do it says so ("All caught up") with the next thing coming up. Tone follows the color roles: warn only for over a cap or plan, gain for good news. Works at 390 and 1280, light and dark, with a loading skeleton |
| FR  | Every Finance screen says what it means | Superseded Dec 18 by FU (joehub redesign). Added Dec 17 from Joe (same feedback). Each Finance screen gets one plain-language line under its headline that turns the figures into a verdict, and confusing labels get plain words. Spending week: "$78 left this week, about $26 a day" (or "$40 over"). Spending month: on pace, ahead of pace or behind, against the plan through today. Accounts: debt and net worth change since the first recorded day ("Debt down $1,200 since Nov"). Bills: what autopays before the next payday or this week. Goals: "On track for 3 of 4" with the one that is behind named. Overview rows: "Income − spending" becomes "Left over this month", "Next 30 days" shows its figure, and "Available to spend" says what it means or stays hidden until it is live. Empty states say what will show up and how (for example who fills it, Ledger or Joe). Figures still reconcile with the rows (FO rule 7) |
| FS  | Make Finance fun to look at             | Superseded Dec 18 by FU (joehub redesign). Added Dec 17 from Joe (same feedback). Bring back warmth without the clutter FO removed: each bucket and goal gets an icon in its own soft color (the data palette, never the role colors), goals show a colored progress ring on the list, and Spending's month shows a simple colored breakdown bar of where the money went. Small wins get a moment: a goal crossing 25/50/75/100%, a week that ended under caps, a debt paid off; each is a short animation and one line, shown once, and none under reduced motion. A streak line on Spending's week ("3 weeks under caps"). Green data-palette colors are swapped so they never read as gain. Dark mode, loading, offline and production gates unchanged |
| FT  | Explain the numbers                      | Superseded Dec 18 by FU (joehub redesign). Added Dec 17 from Joe (same feedback). Any headline figure on a Finance screen can be tapped (or long-pressed on the label) to show a short "What is this?" sheet: what it counts, what it leaves out (hidden buckets, excluded transactions, hidden accounts), and the sum that makes it, using the live figures. First visit to each Finance tab shows a one-time, dismissible tip line about what the screen is for. Nothing here changes figures |
| FU  | joehub redesign (epic)                   | Dec 18 from Joe: Finance "needs to be rethought, re-laid out, redesigned"; then Joe adopted his own Claude Design system as the direction for the whole app (artifact "joehub design system": README, 01-structure, 02-build-notes, tokens.json, components). A scoreboard feel: one number, one picture, one next move per screen. Signatures: the cut-corner HeroCard (the notch holds the clock or count), slanted Ticks, FillTile. No emoji; the app's own line icons. Supersedes FR (PR #159 closed unmerged; its per-day, goal on-track and first-balance math is reused as numbers), FS (covered by the palette, icons, FillTile and Moment) and FT (dropped; tapping a hero opens its breakdown). The FQ check-in is retired when Now ships. One PR per step, in the order DS, FV, FW, FX, FY, FZ, TD, TG2, JJ |
| DS  | Design system foundation                 | New tokens from tokens.json (well, on-ink, muted-strong merged with muted-aa, hero set, data-blue/gold/cyan/pink/violet/slate replacing the green-bearing category palette, line-strong) in globals.css and Tailwind, light and dark. Shared components: HeroCard (with the notch), Ticks, ProgressBar, StackBar, FillTile, ListRow (60px rows), Legend, Icon (24px line set, 1.8 stroke) and Moment. The new square mark with the larger notch (Joe, Dec 18) replaces MARK_PATH, and the tab, home-screen and manifest icons are redrawn. docs/DESIGN_SYSTEM.md and docs/FINANCE_DESIGN.md are rewritten to the new rules. No screen changes yet beyond the mark |
| FV  | Finance Now                              | Replaces Overview. Finance's header becomes one row of four names: Now, Plan, Activity, Wealth. Hero: Safe to spend until payday, with the per-day figure; cash is checking plus wallet only, savings stay out (Joe, Dec 18); less bills due before the next paycheck and set-asides. The notch holds days to payday. Then the one next move (from the check-in's triggers: over a cap, a bill due soon, old balances), the Sort card when the review queue has items, this week's buckets as FillTiles, and a calendar strip to payday. Retires the FQ check-in. Old Overview links land here |
| SD2 | Sort deck                                | The swipe review (FI) becomes the shared deck: each card guesses the bucket used last time for that name (from history by name); right keeps, left skips, tap a bucket to change it; Later leaves it queued; Undo in the corner; the finish shows the count and the time taken. Moment on "All sorted". Built Dec 18: left swipe and Later are one action (nothing saved, the card is back next time), as in Joe's design files; a kept bucket that differs is saved as a Ledger correction, and Undo takes it back; the pencil on the card still opens the full edit sheet |
| FW  | Finance Plan and Edit plan               | One monthly plan replacing Spending, Bills and goal monthly amounts: Left to spend hero with a StackBar of income into bills, goals, spent and left; Flexible buckets with colored bars (warn when over), Bills with paid state, Goals with monthly amounts; Month and Week. Edit plan sets budgets, caps and bills in one sheet; a first plan arrives drafted from the last three months of spending, and going over income holds Save. Build note (Dec 18): Plan lives at /finance/plan, read in one request (/api/finance/plan) and saved in one write (PATCH /api/finance/plan: bucket budgets and goal monthly amounts together). Weekly caps show on Week and in Edit plan but are still changed on Spending (the caps envelope keeps its total). Bills are added and edited on the Bills page; Plan marks one paid when it is due later this month. Spending and Bills stay one tap in from Plan |
| FX  | Finance Activity                         | Transactions as a tab: week bars, the Sort card, bucket chips and search, rows by day (icon, name, amount; an unsorted row shows a dashed icon). The transaction sheet keeps edit, recurring, exclude and Ledger corrections. Build note (Dec 18): the bars are the last 7 days ending today (as in the design files), read from the one or two calendar weeks they touch; arrows step back 7 days, and an old week link shows that week. The figure is the bars' sum in cents; each bar label is its own day rounded to dollars. Tap a bar or a chip to filter, search still covers all time, they combine, and Clear resets all. A row opens one sheet (kind, bucket, Repeats, Leave out of spending, note, tags, name, amount, date, From Ledger and Reset); Save closes it and marks an unsorted Ledger row sorted. No delete: transactions have no delete today, so SwipeRow is not used. The Kind filter of the old search is gone (chips are buckets) |
| FY  | Finance Wealth and Forecast              | Wealth: net worth with history and change since the first recorded day, Have and Owe (accounts one tap in), goal progress (behind in warn with a word), debt payoff with a lever for the extra payment that moves the debt-free month. Forecast "Can I buy it?": enter a price and it answers yes today or the date to wait for, over a 30-day line of bills and paydays only (no guessed spending). Build note (Dec 18): Wealth is its own screen at /finance/wealth (the Wealth tab; Accounts and Goals sit one tap in and keep it selected, so the quiet Accounts/Goals row is gone). One request: /api/finance/overview?wealth=1&range=All. The hero line is the daily balance snapshot; the change is since the first recorded day; the dotted pace is the average daily change over the last 90 days of history (at least 14 days), carried forward, and dates the month net worth reaches zero when it is negative and rising. A goal is behind when its monthly amount, paid from next month through its target month, does not reach the target (no target date, no judgment). Debt-free is the avalanche plan (lib/payoff.mjs) re-run in the page as the extra slider moves; Plans opens the existing payoff panel on Accounts. Forecast stays the panel behind Now's arrow, now "Can I buy it?": the same cash as Safe to spend (checking and wallet, savings out), set-asides kept whole on every day, and a bill due on payday is paid before the deposit. Buying on day d fits when that day's end and every later day's pre-payday balance stay at or above the set-asides through day 30. Dev only: JOEHUB_SEED_HISTORY=1 seeds a fictional 120-day history in the in-memory store |
| TD  | Today and the new tab bar                | The tab bar becomes Today, Finance, Add, Jobs, Journal. Add is the mark with a plus and opens one sheet for a task, grocery item, journal entry or job. Today's hero is one task at a time with Done; tiles for money (safe to spend), groceries, the next interview and the journal streak open their areas. Settings and the bot tables move to Today's corner. Needs a scheduled interview date on jobs (small new field). In review (Dec 20): the bar is Today, Finance, Add, Jobs, Journal everywhere, production included; Tasks, Grocery and Settings keep Today selected. Add saves through each area's own API (a job asks for company and role); Cancel saves nothing and a failed save keeps the text. Today reads one request (/api/today); the hero has Done with Undo and Next, an empty list shows a Moment, and at desktop width the task list sits beside the hero. Settings is the corner button (Settings → Data holds the bot tables). Jobs get an optional interview date and time (`interviewAt`, in the job document, no migration) set and cleared in the job form; the tile shows the soonest one ahead. Gated pages now send you to Today instead of Tasks. The connector has no job read or edit tool, so `interviewAt` is not exposed there yet |
| TG2 | Tasks and Grocery in the new system      | Restyle Tasks and Grocery with the new components; reached from Today (and the desktop rail). Build note (Dec 20): both screens have a back arrow to Today and a round plus in the header for adding (the floating add buttons are gone). Tasks: the All view groups open tasks by due date, Late first (in warn, oldest due first), then Today, Coming up and No date; Status and List groupings keep late tasks on top inside each group; Newest/Oldest first still orders inside groups; search, lists, edit, offline, overlays and Completed are unchanged. Rows sit in one card with a square check (tap to finish, a Done note with Undo reopens it), one line under the name (status, list, when, note), a flag for High priority; a swipe left (past a third of the row, at most 120px, the existing gesture rule) deletes with Undo and Delete stays in the task's panel or sheet. A bot task gets the Tangerine wash, its bot line and ticks for its progress. Grocery: a To get hero (count left, the notch says how many are in the cart, ticks fill as items go in), then the list by store section; the whole row is the checkbox, the quantity sits on the right, and a small button at the row's end opens the item (edit, delete). Checked items stay in their section, struck through, instead of moving to a Checked group. Clear N appears in the header only once something is checked and still confirms first (the clear can't be undone). Today's hero uses the same late-first order (lib/tasks-view.mjs). No desktop rail exists yet, so on desktop they are still reached from Today; at 1280 the list is a 600px column with a 360px side panel |
| JJ  | Jobs and Journal in the new system       | Restyle Jobs (board, inbox review uses the sort deck) and Journal (streak as a FillTile). In review (Dec 20): Jobs is the next interview as the hero (the soonest `interviewAt` ahead on an open job, the same rule as Today), a Scout card with the To review count that opens the inbox, and the pipeline as one bar per stage; tapping a stage filters the board and the list. Board and List are a switch (remembered on the device); a list row shows ticks for how far the job got (one per stage; slate once closed). The Jobs section tabs are gone. The inbox's To review is a deck: right saves (JB's "save", saved for later), left passes, Interested and Snooze sit on the card, Undo takes back the last decision; the other lists keep the row buttons. Nothing is applied or sent. Journal: the composer is first, then Streak and Longest as FillTiles, the last 28 Detroit days as a grid (darker means more written that day), then the entries with edit and delete. At 1280 the look back sits beside the writing. No habits row (there is no habit data) |

3 · Development forecasting
Removed Dec 9: Joe dropped this epic (DA–DF). It is no longer planned.

4 · Jobs
JA · Blockers and requests needing my attention (merged into JB on Dec 9)
1.
Each blocked item shows the job, why it is blocked and what is needed. With none, an empty state appears.
2.
Answering Scout or providing missing info saves the reply with the item, and it holds after a reload.
3.
Approving or declining a proposed next step records a decision for that one step. It is not standing permission to send or apply, and it never acts automatically.
4.
Snooze until a date hides the item until that day in America/Detroit. The date must be in the future, and cancelling changes nothing.
Later Jobs stories in this epic, including Interviews and offers (IA, IB) (decided Nov 10). Follow-up dates, overdue flags, a calendar view, resume versions and a separate pros and cons tool stay not selected.

| ID  | Story                                   | Key acceptance (proposed)                                                                                                                                                                                                                                                                                             |
| --- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BR  | Roles, not bot names                    | In review with JB (docs/BOTS.md has the steps). Decided Dec 9 by Joe. The hub grants write access by role (for example task-writer, role-finder, investments-feed), not by bot name. Each ingest token is made for a role and carries a display name, and the UI shows that name. Swapping or renaming a bot, or moving to another service, is a new token for the same role plus revoking the old one, with no code change. Existing Cato (tasks) and Archer (investments) tokens keep working. A short guide, docs/BOTS.md, lists each role and what it can write, and gives the steps to switch a bot or service: make a token for the role, give it to the new bot, check its first write shows up, revoke the old token. Built with JB (the Scout inbox uses the role-finder role) |
| NR  | Bot tables from Notion                  | Done Dec 15 (#141). Dec 14 (Joe): Notion is being retired, and five Notion databases with no home in JoeHub become their own tables that the bots use: open loops (things Joe owes his bots), items to sell, dream list, idea bank, and budget limits (monthly and yearly limits by category, with a parent category). Bots read and write them by role (one `records` role, docs/BOTS.md); Joe's signed-in session can too. No screen of their own. Acceptance: GET lists every row of a table; POST adds, changes and deletes rows, up to 100 per post, all saved together or not at all; money is whole cents and dates are YYYY-MM-DD; unknown fields, missing required fields and unknown tables are refused with field names only, never values; each row records when it was made and changed and the display name of who changed it; another role gets 403 and no token 401. Budget limits are not wired into Spending. Importing the Notion data is a later step |
| DV  | Data viewer in Settings                 | In review (Settings → Data at `/more/settings/data`). A read-only page in Settings lists every table in the hub with its row count, and Joe can open one and browse its rows, so tables without their own screen (the NR bot tables first) can still be seen. Secrets never show: token hashes and similar columns are hidden. Works on a phone and a computer, with loading, empty and error states. No editing |
| JB  | Review Scout roles and decide           | In review (Jobs, Inbox tab). Dec 9: now the Scout inbox and absorbs JA. Roles Scout finds and blocked jobs share one list where Joe decides (interested, pass, save) or snoozes; answering Scout and approving a next step come with Scout's write path. Joe can review a Scout-found role and mark interested, pass or save. Asking Scout to pursue records the request and keeps that status separate from submitted applications. It is not permission to send or apply, and it never acts automatically                                                                    |
| JC  | Add, edit and permanently delete jobs   | Done (live Dec 9). A job can be added or edited, and permanently deleted after confirmation. Changes hold after a reload. Cancel changes nothing. A failed save or delete leaves the record unchanged and shows an error                                                                                                                 |
| JD  | Track stages and outcomes               | Done (live Dec 9). A job's stage and outcome can be set and updated, and the change holds after a reload                                                                                                                                                                                                                                 |
| JE  | Job detail                              | Built (#120); interested, pass and save are on the page in the JB pull request (in review). The detail page shows description and the original listing link, pay, location, work arrangement, fit, notes and questions, and blockers (blockers are also covered in JA). From the page, Joe can mark interested, pass or save, and ask Scout to pursue, with that status kept separate from submitted applications |
| JF  | Board, searchable list and filters      | Done (live Dec 9). Jobs can be viewed as a board and as a searchable list. Filters show exactly the matching jobs. A search or filter with no results shows an empty state that can be cleared in one step                                                                                                                               |
| JG  | Dated history                           | Done (live Dec 9). A dated history of changes or events for a job is visible. History is never invented                                                                                                                                                                                                                                  |
| JH  | Recruiter contacts and messages         | Done (live Dec 9). Recruiter contacts and messages can be viewed and recorded with the job, and they hold after a reload                                                                                                                                                                                                                 |
| IA  | Interview prep, feedback and next steps | Dec 9: lighter. A notes field on each interview event in the job's history holds prep, questions, feedback and next steps; no separate screen. Joe can keep prep notes and questions per interview, plus feedback and next steps. Changes hold after a reload. Cancel or a failed save changes nothing                                                                                                                                                               |
| IB  | Compare offers                          | Dec 9: moved to Later; build when there are two or more offers to weigh. Joe can compare salary, bonus, equity and benefits, and compare commute, relocation and work arrangement. Missing inputs are marked unknown, never invented                                                                                                                                                           |

5 · Journal
LA · Existing logs as a blog-style feed
1.
Entries appear newest first by entry date in America/Detroit, showing wins, fails and streaks as recorded.
2.
Missing days are never filled in or guessed.
3.
Each streak links to the entries it is based on.
4.
Cato reflections and summaries are labeled and kept separate from Joe's own entries, and never count toward streaks.
5.
An empty journal shows an empty state.
Later journal stories in this epic. Dec 17: Joe asked for editing and deleting past entries (LD below); filtering stays not selected. With LD, Journal went live Dec 17 on Joe's OK.

| ID  | Story                           | Key acceptance (proposed)                                                                                                                                                                               |
| --- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LB  | Write a free-form entry         | Joe can write a free-form entry in the app. It is kept separate from nightly check-ins and never affects their streak. The entry is still there after a reload. Cancel or a failed save changes nothing |
| LC  | Habit trends and streak history | Joe can see habit trends and streak history from recorded entries only. Missing days are never filled in or guessed. Each streak links to the entries it is based on                                    |
| LD  | Edit and delete past entries    | Dec 17 (Joe). Joe can open any entry, his own or a bot's, edit its text and save; other saved fields are kept and the edit holds after a reload. Cancel or a failed save changes nothing. Delete is set apart, asks first, and removes the entry and its day from the streak. The sample feed is gone: the page shows only saved entries |

Later / undecided
Unranked. Home and any other remaining items that are not in an epic. The dark mode option (UX) has shipped as v9 dark mode. Brand (joehub branding) was approved Nov 30 and is queued with RL, LS and XL.
Home
Still open; can wait. Initial preference (kept): Home shows today's tasks and open loops, not a mashup of every area. Current lean (Nov 9, not decided): a navigation hub with some quick views or quick-access pages. Those two notes may both end up true (hub plus today's tasks/open loops as the first things shown); finalize later. Home has no spec yet and is not ranked.
UX · Dark mode option in Settings
Shipped as v9 dark mode and is live in production.
1.
Settings has a Light, Dark, or System theme toggle.
2.
A full dark token set is used across every screen.
3.
Contrast meets AA.
4.
The choice is remembered per device.
Brand · joehub branding
Approved by Joe Nov 30, 2026. Owner: Claude. Artie's package files are not in the repo, so build from this spec. Order: RL (releases) first, then Brand with LS (launch screen), then XL (loading and depth). Joe's goal for all three is cohesion: one look and one feel across the app.
1.
Joe picked the V1 Cut tile mark rotated 180° (notch top-left), with the rounded-square wordmark 'o', in Tangerine.
2.
Light/dark colors: fill #FF7A00 / #FFB03A; accent text #A84E00 / #FFC14A; warn is true red #C4161C / #FF4D4D; gains stay green #0B7A52 / #5EECBC.
3.
Build: the icon set (favicon, apple-touch, PWA, maskable, dark variants, manifest), the wordmark/lockup, and the brand tokens in web/tailwind.config.cjs. Recheck every live screen in light and dark.
4.
The empty state stays exploratory. The launch screen is LS below.
RL · Versioned releases
Added Nov 30 from Joe.
1.
Every deploy to production gets a version number and a GitHub release whose notes list what changed, in plain words.
2.
A workflow on main does it, so no step depends on someone remembering.
3.
The build stamps the version into the app, so the launch screen (LS) and Settings show the version that is actually running.
4.
Settings has a short "What's new" for the current version.
LS · Launch screen
Added Nov 30 from Joe. Built with Brand.
1.
The first frame when joehub opens (from the iPhone home-screen shortcut or a browser) is a branded launch screen: the v10 tile mark and wordmark on a plain background, with the version number small at the bottom.
2.
It hands off smoothly to the first page instead of cutting to skeletons.
3.
It works in light and dark, and never shows real data.
TG · Tasks and Grocery polish
Added Dec 1 from Joe, from his iPhone: managing a task works well but is very plain, and Grocery is similar. Queued after FM.
1.
The task edit sheet and the task panel group their fields into clear sections instead of one long run of inputs.
2.
Commonly used actions and facts (Mark done, Save, due date, list, status) get visual weight; Delete is quieter and set apart.
3.
Grocery's item sheet and panel get the same treatment.
4.
It follows docs/DESIGN_SYSTEM.md so it reads as one app with Finance. Works at 390 and 1280, light and dark.
XL · Loading and depth
Added Nov 30 from Joe: joehub feels flat and the loading is dull. His reference is the sense of depth in the iPhone Duo's unfolding glass effect, without going full transparency.
1.
Timing: each screen arrives together instead of popping in piece by piece.
2.
Skeletons match the shape of the real content and shimmer consistently on every screen.
3.
Continuity: moving between screens, panels and sheets is smooth and keeps context.
4.
Depth: layered surfaces, soft shadows and light translucency on the tab bar and sheets, defined once as shared tokens.
5.
Reduced motion is respected. Everything stays fast on a phone.
6.
Follow-ups from the Brand review (Dec 1): taps can't pass through the launch screen to hidden controls; a same-site full reload (e.g. after saving caps) skips the launch screen; the middleware icon bypass matches exact file names only; Overview's net worth chart below zero isn't drawn in alarm red; the weekly-spend fallback chart isn't drawn in gain green; and DESIGN_SYSTEM.md lists every use of the brand fill, including the pace bar.
Wishlist mapping
Nothing was dropped.
Every item from the former Later wishlist is listed here, with the story it was written into. Items that were already not selected stay in Not selected and exclusions.

| Area                    | Item                                                                                                                                             | Went to                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Accounts                | Individual balances                                                                                                                              | AA                                            |
| Accounts                | Cash, investments and debts grouped                                                                                                              | AA                                            |
| Accounts                | Net worth trend                                                                                                                                  | AB                                            |
| Accounts                | Available vs set-aside cash                                                                                                                      | AC                                            |
| Accounts                | Account detail with recent transactions                                                                                                          | AD                                            |
| Accounts                | Last updated                                                                                                                                     | AA and AD                                     |
| Bills and subscriptions | Upcoming amounts and due dates                                                                                                                   | BA                                            |
| Bills and subscriptions | Monthly and yearly recurring cost                                                                                                                | BA                                            |
| Bills and subscriptions | Add or edit a recurring bill                                                                                                                     | BB                                            |
| Bills and subscriptions | Paying account                                                                                                                                   | BB                                            |
| Bills and subscriptions | Renewal and cancellation intentions (tracking only, never auto-cancel)                                                                           | BC                                            |
| Debt and savings        | Balances, rates and minimum payments                                                                                                             | SA                                            |
| Debt and savings        | Comparing payoff plans and debt-free dates                                                                                                       | SB                                            |
| Debt and savings        | Goal targets and dates                                                                                                                           | SC                                            |
| Debt and savings        | Progress and contributions                                                                                                                       | SC                                            |
| Debt and savings        | Set-aside per payday                                                                                                                             | SD                                            |
| Debt and savings        | Earmarked vs spendable                                                                                                                           | AC (same view as available vs set-aside cash) |
| Investments             | Holdings across accounts                                                                                                                         | VA                                            |
| Investments             | Performance history                                                                                                                              | VB                                            |
| Investments             | Contributions vs gains                                                                                                                           | VB                                            |
| Investments             | Allocation                                                                                                                                       | VA                                            |
| Investments             | Dividends and income                                                                                                                             | VC                                            |
| Investments             | Archer plan and progress                                                                                                                         | VD                                            |
| Investments             | Read-only, no trading, Archer keeps ownership                                                                                                    | Investments intro; applies to VA–VD           |
| More finance            | Transaction search and filter                                                                                                                    | FE                                            |
| More finance            | Comparing periods                                                                                                                                | FF                                            |
| More finance            | Cashflow forecast and upcoming balances                                                                                                          | FG                                            |
| More finance            | Record export                                                                                                                                    | FH                                            |
| Jobs                    | Review Scout roles and decide                                                                                                                    | JB                                            |
| Jobs                    | Add, edit and permanently delete jobs after confirmation                                                                                         | JC                                            |
| Jobs                    | Stages and outcomes                                                                                                                              | JD                                            |
| Jobs                    | Detail page (description and original link, pay, location, work arrangement, fit, notes and questions, blockers)                                 | JE (blockers also in JA)                      |
| Jobs                    | Interested, pass or save; ask Scout to pursue with status kept separate from submitted applications                                              | JB and JE                                     |
| Jobs                    | Board and searchable list                                                                                                                        | JF                                            |
| Jobs                    | Filters                                                                                                                                          | JF                                            |
| Jobs                    | Dated history                                                                                                                                    | JG                                            |
| Jobs                    | Recruiter contacts and messages                                                                                                                  | JH                                            |
| Interviews and offers   | Prep notes and questions per interview                                                                                                           | IA (later Jobs story)                         |
| Interviews and offers   | Feedback and next steps                                                                                                                          | IA (later Jobs story)                         |
| Interviews and offers   | Comparing salary, bonus, equity and benefits                                                                                                     | IB (later Jobs story)                         |
| Interviews and offers   | Comparing commute, relocation and work arrangement                                                                                               | IB (later Jobs story)                         |
| Journal                 | Writing free-form entries, kept separate from nightly check-ins and never affecting their streak                                                 | LB                                            |
| Journal                 | Habit trends and streak history                                                                                                                  | LC                                            |
| Journal                 | Cato reflections and summaries                                                                                                                   | LA (existing criterion extended)              |
| Accounts                | Group the student loans as a parent account with expandable individual loans, and hide the whole group                                   | AE                                            |
| More finance            | Overview headline and chart switch among a short list of metrics, set in Finance settings; all use the same forecast chart                       | FM                                            |
| App-wide                | Shimmer loading placeholders                                                                                                                     | XD                                            |
| App-wide                | Slide-in overlays for account, transaction, and edit surfaces; swipe or X to close, previous scroll position kept                                | XE                                            |
| More finance            | Rename Categories to Spending; hide, rename, add, and remove buckets; hidden buckets drop out of spend totals everywhere                         | FN                                            |
| More finance            | Exclude a transaction from variable spending; mark it recurring so it appears on Bills; rename, note, and tags on a transaction; history-by-name | FN                                            |

Not selected and exclusions
Not selected for now (not ruled out):
1.
Paid, unpaid and overdue bill tracking.
2.
Budget rollover.
3.
Résumé versions and a separate pros and cons tool.
4.
Setting follow-up dates on jobs, overdue flags and a calendar view.
5.
Filtering past journal entries (editing and deleting were picked up Dec 17 as LD).
6.
A task assignee field.
7.
Split, rules, and a reviewed mark on transactions (out of FN; not ruled out later).
8.
Offline editing.
9.
Other app areas.
Excluded:
1.
joehub's own notifications or reminders. Outside notifications stay with the existing bots.
2.
Store, cart, purchase and trading features.
3.
Automatic sending or applying.
4.
Direct bank import.
5.
Live data and paid services without separate approval.
Decided Nov 9
1.
Synthetic test tasks behave like normal tasks: they persist until the user deletes them or until joehub goes live. No automatic reset. Workflow 1 is unblocked on storage/reset.
2.
Priority values match Notion To-Do: High, Medium, Low.
3.
Statuses: To do, Doing, Blocked, Done.
4.
Default sort for unfinished tasks: newest first.
5.
Done tasks stay hidden from the default view, searchable for 7 days after completion, then auto-deleted. Notion nightly cleanup is unchanged.
6.
Workflow 3: weekly budget periods start Monday (Monday through Sunday, America/Detroit). Applied to FA–FD.
7.
Process: Joe and Cato define stories; Artie designs each page in the existing joehub Figma file (style, UX/UI and functionality); Tinker implements from that design; Cato accepts.
8.
Definition of done order: (1) the user task the story exists for is accomplished end to end; (2) frontend is shown to match the corresponding Figma design (side-by-side at 390 and 1280, deviations listed).
9.
Workflow 1 (to-do) unpaused and in progress; workflows 2–6 remain queued.
Updated Nov 10
Later wishlist features were written into existing or new stories. Nothing was dropped. See Wishlist mapping. Those stories were then ordered into epics. To-do stories TA–TF were not expanded. Acceptance details on the new stories remain proposed unless noted.
Decided later on Nov 10:
1.
Interviews and offers (IA, IB) are later Jobs stories, not a separate workflow.
2.
Cashflow forecast (FG) waits until Accounts and Bills exist.
3.
Comparing periods (FF) uses Monday–Sunday weeks and calendar months in America/Detroit.
4.
Record export (FH) is CSV.
5.
Work is ordered into five epics: 1 MVP (To-do and Grocery, with GF later in that epic); 2 Finance (FA–FD, then Accounts, Bills, Debts, savings and goals, Investments, then later finance stories, with FG after Accounts and Bills); 3 Development forecasting (dropped Dec 9); 4 Jobs (including IA, IB); 5 Journal. Home and remaining items are in Later / undecided, which is unranked.
6.
FI (swipe-review transactions) added as a later Finance story, unranked within later finance stories; it follows the FA–FD slice.
Updated Nov 11
Finance feedback after production began using real data:
1.
A Debts tab lists all debts, including student loans, cards, and other debts. Merged into SA.
2.
The Categories tab shows each category's monthly budget, not weekly spend. Added as FJ.
3.
Production Goals is empty; populate from real data. A Notion Goals / Funds source exists. Merged into SC.
4.
Accounts grouped by type (Banking, Investments, Cards, Loans, and so on) is covered by the in-flight Accounts story, PR #33 from Artie's v6. Noted on AA.
5.
The finance chart should animate when the timeframe changes and show the percent increase or decrease for the selected period. Needs real history (YTD was not imported). Added as FK.
6.
A monthly bar chart compares total income against total spent for each month. Added as FL. Joe's reference is Rocket Money's Spending screen: month cards each hold an income bar and a total-spend bar, with Week/Month/Quarter/Year pills, the current month highlighted, and a legend.
7.
UX (dark mode option in Settings) added as an unranked story; design pending from Artie.
8.
Brand (joehub branding) added as an unranked design story, owned by Artie; design pending.
9.
Investments · Archer investment playbook added as an unranked future feature under Investments. Read-only in joehub; only Archer may trade. Exact scope and data path to be defined with Joe and Archer.
Updates as of 2:50 PM ET:
1.
Brand: Joe picked the V1 Cut tile mark rotated 180° (notch top-left), with the rounded-square wordmark 'o', in Tangerine, plus the light/dark token set. Artie's v10-brand package is ready for build and on hold until Joe gives final approval.
2.
#39 production nav gate is live (2b084ec): production shows only Tasks, Grocery and Finance.
3.
#40 hotfix is live (4f5ff6c): Spent this month shows the amount spent only until monthly budgets ship.
4.
#36 Debts is accepted pending a one-line green-underline fix, merging when CI is green; Debts stays hidden in production.
5.
#37 PR B Categories is in progress: budgets prefilled from monthlyCapCents (utilities and school as weekly × 52/12 or blank), labeled as estimates and editable; ETA around 5 PM ET.
6.
Process improvement candidates were added; they are not decided.
Updates as of 3:09 PM ET:
1.
v11 · Tasks/Grocery polish added, ordered after PR B Categories and before Goals. In design with Artie, then Tinker builds. Stories: TG rename Project to List (dropdown), GG Section as a dropdown, TH colored cards when a Status or List filter is active, TI Date created on each task.
Updates as of 10:15 PM ET:
1.
As of this evening: v11, the Goals UI, the net worth chart (#45), and Income vs spent (#46) have been accepted and merged. Goals and Debts stay hidden in production. v9 dark mode is in progress.
2.
AE (group and hide accounts) added under Accounts as a later Finance story. Nov 11 interview: Joe picks accounts and groups them; the student loans start already grouped; hiding any group takes those accounts out of net worth and the chart; Overview shows that some accounts are excluded.
3.
FM (configurable Overview metric) added as a later Finance story. Nov 11 interview: six metrics (Net worth default, Total cash, Total debt, Monthly spend, Monthly income, Monthly cash flow); same existing chart with different data, no forward projection; switch only in Finance settings.
4.
XD and XE added as app-wide patterns, queued after v9 dark mode. Nov 11 interview: XD is a skeleton of the actual page, with no flash on already-loaded pages. XE slides in from the right on the phone; on the computer it is a panel beside the page; scroll behind is allowed, clicking outside closes it; nested details open inside the same panel.
Updated Nov 12
Spending story locked from Joe's interview, 11:50 AM–2:04 PM ET:
1.
FN (Spending) added as a later Finance story, after XD shimmer and XE overlays. The Categories tab is renamed to Spending. On that page Joe can hide, rename, add, and remove buckets; hiding a bucket drops it from spend totals everywhere, including Overview, and those figures always match.
2.
On a transaction Joe can rename it, add a note and tags, exclude it from variable spending, and mark it as recurring (weekly, monthly, or annually) so it appears on the Bills page. Recurring and exclude are two independent switches.
3.
History-by-name is in: a spend chart and the list of transactions under that merchant or name. Joe's Rocket Money transaction pages are the reference, in joehub's own design. Split, rules, and a reviewed mark are out of this story.
Updated Nov 18
1.
XE side panels are done (#51–#61) and turned on in production (#62). Debts, Goals, Jobs and Journal stay hidden.
2.
FN slice 1 (Spending) shipped as #63–#67 and went live with Joe's OK. It was built from existing Finance and XE patterns, with no Artie frames. It shows spend only until category budgets are saved.
3.
Gap: what shipped covers only part of the locked FN story. Categories and Spending currently sit side by side. The rest of FN is listed as item 1 in Proposed next.
4.
Backlog polish filed: the Accounts panel's cold fill, Escape on Categories while loading, and a Spending month endpoint.
Updated Nov 19–25
1.
Joe approved turning on Goals. Goals went live Nov 19 (PR #72). Joe will adjust a few goal statuses himself in the Goals UI; bots write no real data.
2.
Speed polish (PR #71) and No estimate copy (PR #78) are live. FN-6 (PR #68) folded Categories into a single Spending tab and is live.
3.
Joe chose Turso as joehub's source of truth on Nov 18. The code side of the move is merged: S1–S5, S7 Grocery, S9 Finance reads, and S11 Finance writes, as PRs #73–#81 (there is no S10). Production main is 1bfc2433 (the S11 merge). All backend flags are unset, so production still runs on Upstash. The Turso database has not been created, and no real data has been moved.
4.
FN-7 Buckets (PR #82) merged Nov 25. Cato's three fixes (Remove as a small centered dialog; an 'N bucket hidden' line; a visible tappable entry point) were all in at 190bfddb. Review fixes added live buckets in the transaction picker, a retry-safe Upstash remove, and the full moved amount in the remove dialog. Bills still uses a fixed category list.
5.
On Nov 24, 2026, at 7:30 PM ET, Joe asked to pause development. All joehub work stopped. Nothing has been pushed, merged or deployed since. Work resumes only when Joe says so.
Open decisions
1.
Joe chose Turso (Nov 18). The cutovers are done (Dec 14). Open: whether to retire the Upstash area code (S14).
2.
Home: still open. Lean (not decided): navigation hub with quick views / quick-access pages; also keep today's tasks and open loops as what Joe wanted to see first. Finalize later.
3.
Security and retention for any cached sensitive data (Joe not sure yet).
4.
Exact scope and data path for the Archer investment playbook, to be defined with Joe and Archer.
5.
Brand (v10) build is on hold until Joe gives final approval.
6.
Whether existing tasks have createdAt for backfill (TI).
7.
Goals is live (Nov 19). Joe will adjust a few goal statuses himself in the Goals UI. Debts stays hidden until the figures are refreshed and Joe approves.
8.
When Journal goes live. Jobs went live Dec 9. Decided Dec 17: Journal went live on Joe's yes, built on real entries with edit and delete (LD).
9.
FN-6 and FN-7 were built from existing patterns, with no new Artie frames. Whether history-by-name needs Artie frames first is still open.