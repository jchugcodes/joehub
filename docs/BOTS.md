# Bots and services: roles and tokens

The hub grants write access by **role**, not by bot name. A token is made for one role and carries a display name. The display name is what the hub shows (for example "Found by Scout"). Moving to a different bot or service is a new token for the same role plus revoking the old one. There is no code change.

Tokens are checked against the libSQL (Turso) database, so none of this works until Joe has created the database and run the migrations (`node scripts/libsql-migrate.mjs`). Writes for found roles and investments land in whichever store the app uses for that area.

## Roles

| Role | Endpoint | What it can write |
| --- | --- | --- |
| `task-writer` | `POST /api/ingest/tasks` | New tasks. Needs an `Idempotency-Key` header. Requires `JOEHUB_BACKEND_TASKS=sqlite`. |
| `investments-feed` | `POST /api/ingest/investments` | The whole investments snapshot, replaced each time. |
| `role-finder` | `POST /api/ingest/roles` | Found job roles for the Jobs inbox: `{ "roles": [ { company, title, link, location?, pay?, arrangement?, fit?, description?, notes? } ] }`, up to 50 per post. A listing link is required. A listing already in the hub is skipped and counted as a duplicate. |
| `records` | `GET` and `POST /api/records/<table>` | Reads and writes the bot tables moved off Notion: `open_loops`, `sell_items`, `dream_items`, `ideas`, `budget_limits`. See "Bot tables" below. |

A token can write only its own role's endpoint (the `records` role can also read its tables). Any other endpoint answers 403. A missing, wrong or revoked token answers 401.

Today: Cato holds `task-writer`, Archer holds `investments-feed`, Scout is the `role-finder`. Tokens made before roles existed (Cato and Archer) still work: the hub maps those two names to their roles, so nothing is reissued or migrated.

## Make a token

From `web/`, with the database URL and token in the environment (never put them in a file in the repo):

```
JOEHUB_LIBSQL_URL=libsql://<database>.turso.io JOEHUB_LIBSQL_AUTH_TOKEN=<database token> \
  node scripts/ingest-token.mjs --role role-finder --name Scout
```

The script prints the bot token once (it starts with `jht_`). Only its hash is stored, so a lost token can't be read back, only replaced. Run the same command again with the same name to rotate it.

`--role` is one of `task-writer`, `investments-feed`, `role-finder`, `finance-writer`, `records`. `finance-writer` (Ledger) has no endpoint above; it writes only through the connector below. `records` reads and writes the bot tables below. `--name` is the display name: 1 to 40 letters, numbers, spaces, dashes or underscores, starting with a letter.

## Bot tables

Five tables that used to live in Notion. They have no screen of their own; a read-only data viewer in Settings comes next. One role, `records`, reads and writes all five. Give each bot its own token under its own name (for example `--role records --name Ledger`), so each row's `updated_by` says who last changed it. Joe's signed-in session can use the same endpoints and is recorded as "Joe". A token holds one role, so a bot that already has another role (Scout is the `role-finder`) needs a second token under a second name, such as `--name "Scout Records"`; making a `records` token under the name Scout would move Scout's token off `role-finder`.

| Table | Required | Other columns |
| --- | --- | --- |
| `open_loops` | `item` | `status`, `type` (Do, Answer, Decide), `bot`, `priority`, `due` (date), `notes` |
| `sell_items` | `item` | `category`, `status`, `platform`, `asking_cents`, `floor_cents`, `listing_link`, `sold_date` (date), `sold_cents`, `notes` |
| `dream_items` | `item` | `group_name`, `status`, `est_cost_cents`, `est_range` (free text such as "$2K–$4K pp"), `notes` |
| `ideas` | `idea` | `category`, `status`, `summary`, `open_questions`, `verdict`, `added` (date) |
| `budget_limits` | `category` (unique) | `group_name`, `parent` (another row's category), `monthly_limit_cents`, `yearly_limit_cents`, `weekly_cap_cents`, `notes` |

Every row also has `id`, `created_at` and `updated_at` (epoch milliseconds) and `updated_by`. Money is whole cents (an integer, 0 or more). Dates are `YYYY-MM-DD`. Other fields are free text (up to 500 characters; notes-like fields up to 20,000).

- `GET /api/records/<table>` answers `{ "rows": [ { ... }, ... ] }` with every row.
- `POST /api/records/<table>` takes `{ "upsert": [ { ... } ], "delete": [ "id", ... ] }`. Either key may be left out; up to 100 items in all. An upsert with an `id` that exists changes only the fields sent (`null` or `""` clears one, except the required field). Without an `id`, or with a new one, it adds a row and needs the required field. Everything in one post is saved together or not at all. It answers `{ "saved": [ { "id", "created" } ], "deleted": [ ids that existed ] }`.
- A bad field answers 400 with `{ "fields": ["upsert[0].due", ...] }` (names only, never values). Unknown fields are refused. A repeated `budget_limits` category answers 409. An unknown table answers 404.

```
curl -X POST https://<hub-host>/api/records/open_loops \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{"upsert":[{"item":"Pick a paint color","type":"Decide","bot":"Cela","due":"2026-12-20"}]}'
```

The tables come from migration `012_bot_tables.sql`. Run `node scripts/libsql-migrate.mjs` against Turso before the endpoints work in production.

## Switch a bot or service

Example: the role-finder moves from Scout to a new service called "Finder 2".

1. Make a token for the role under the new name:
   `node scripts/ingest-token.mjs --role role-finder --name "Finder 2"`
2. Give the printed token to the new bot or service, as `Authorization: Bearer <token>`. Hand it over through a secret store or the service's secret setting, not chat or the repo.
3. Check its first write shows. Post one role as the new bot, then open Jobs, Inbox. The row should say "Found by Finder 2". For a quick test:
   ```
   curl -X POST https://<hub-host>/api/ingest/roles \
     -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
     -d '{"roles":[{"company":"Example Co","title":"Analyst","link":"https://example.com/jobs/1"}]}'
   ```
   A good write answers `{"added":1,"duplicates":0}`.
4. Revoke the old token: `node scripts/ingest-token.mjs --revoke --name Scout`. The old bot gets 401 from then on. Roles it already posted stay, still marked "Found by Scout".

To keep the same display name and only replace the token (a new service taking over the name), skip steps 1 and 4 and run the make-a-token command with the existing name. That rotates the token in one step.

## Connector (MCP)

**One token for every bot (Grok).** Grok's custom connector is shared by all of Joe's bots, so they share one token: `node scripts/ingest-token.mjs --role bots --name Bots`. In Grok's form, one header row: Key `Authorization`, Value `Bearer <token>`. `tools/list` then shows every bot's tools, each with a required `bot` argument (Cato, Ledger, Scout, Archer, Cela, Sella, Bustler or Posty; Sella is the older spelling of Cela and still works). A call runs with that bot's own role and name, so lanes and "Found by …" still work, but which bot is calling is the bot's own word. `SHARED_BOTS` in `web/lib/mcp.mjs` maps each name to its role. Per-bot tokens below still work for anything that can hold its own token.


Bots that live in a Grok chat can't send web requests themselves, so the hub also serves a connector: a small remote MCP server at `/api/mcp`. Add it in Grok as a custom connector, the same way Notion was added. It uses the same role tokens as the endpoints above, the same 60-requests-a-minute limit per token, and a missing, wrong or revoked token answers 401.

- **URL:** `https://<hub-host>/api/mcp`, with the header `Authorization: Bearer <token>`. This is the preferred setup.
- **URL only:** if the connector screen has no header field, use `https://<hub-host>/api/mcp/<token>`. The token is then part of the URL, so it shows in Vercel's request logs and in the bot's connector settings. Rotate it if either is shared.

It speaks MCP over streamable HTTP in the stateless form: one JSON-RPC message per POST, a plain JSON reply, no sessions. `tools/list` shows only the tools the token's role allows. Calling any other tool answers "not allowed".

| Role | Tools |
| --- | --- |
| `task-writer` | `add_task` (title and sourceId required; notes, dueDate as YYYY-MM-DD, priority High/Medium/Low, status To do/Doing/Blocked, project as a list name). The same sourceId again updates that task instead of adding a second. `update_task` changes a task found by its sourceId; Done is left for Joe. `list_tasks` lists up to 100 open tasks, optionally `due_by` a date. `list_grocery` lists up to 200 unchecked grocery items (`id`, `name`, `quantity`, `section`, `sourceId`). `add_grocery_item` adds one: `name` required, optional `quantity`, `section`, `notes`, `sourceId` (the same sourceId again updates that item and puts it back on the list if it was checked off); a new item whose name is already on the list unchecked is refused. `check_grocery_item` checks one off by `id`. `add_journal_entry` saves a check-in `{text}` (up to 5000 characters) to Journal under the bot's name; Journal stays hidden in the app. |
| `finance-writer` | `save_balances` saves up to 100 accounts from Plaid: `id` (Plaid account_id), `name`, `type` (checking, savings, credit card, loan, student, brokerage, retirement, investment, or a Plaid type; others save as other), optional `institution`, `mask` (last 4 digits), `balance` in dollars or `balanceCents`, `asOf`. Cards and loans send the amount owed as a positive number. `save_transactions` saves up to 200 transactions: `id` (Plaid transaction_id), `accountId` (Plaid account_id), `date` YYYY-MM-DD, `name`, `amount` in dollars with Plaid's sign (positive is money out), optional `pending`, `merchant`, `category`, `replaces` (the pending_transaction_id a posted transaction replaces), and `transfer` (true for moves between Joe's accounts and card or loan payments; Plaid categories starting TRANSFER or LOAN_PAYMENTS count too). Save the accounts first. Both answer with `{added, updated, unchanged}`. `get_balances` lists open accounts (`id`, `name`, `type`, `balanceCents`, `balanceAsOf`, `source`, and `hiddenFromNetWorth` when set); closed accounts are left out, as on the Accounts screen. `list_transactions` lists the last 30 days (`days` up to 90, counting today), newest first, up to 300 rows: `id`, `date`, `payee`, `amountCents` (negative is money out), `type`, `category`, `accountId`, `pending`, `corrected`. Values are the ones Joe sees, his corrections included. |
| `role-finder` | `post_roles` takes the same body as `POST /api/ingest/roles`: `{ "roles": [ { company, title, link, location?, pay?, arrangement?, fit?, description?, notes? } ] }`, up to 50. A listing already in the hub is skipped. Answers `{added, duplicates}`; the token's display name is the source. |
| `investments-feed` | `save_investments` takes the same snapshot as `POST /api/ingest/investments` (`asOf`, `positions`, `history`, `dividends`, `plan` or null) and replaces the saved one whole. `get_balances` is the same read as Ledger's. |
| `records` | `list_records` and `save_records` for every bot table. |

Bot tables on the connector: `list_records {table}` returns a table's rows; `save_records {table, upsert}` adds rows (no `id`) or changes the fields sent for an existing `id`, up to 100 at a time, all or nothing, with the same checks as `POST /api/records/<table>`. Rows can't be deleted through the connector; bots set a status instead. Which role reaches which table is `MCP_ROLE_TABLES` in `web/lib/mcp.mjs`: `task-writer` (Cato) has every table, `finance-writer` (Ledger) has `budget_limits` and `open_loops`, `role-finder` (Scout) has `open_loops`, Posty (role `mail`, shared connector only) has `open_loops`, and a `records` token (for example Cela or Bustler) has every table. `task-writer`, `finance-writer` and `role-finder` also list these two tools. Open loops are how a routine leaves Joe something for Cato's morning brief instead of messaging him.

Task tools need `JOEHUB_BACKEND_TASKS=sqlite`; until then they answer "tasks not on the hub database yet". `add_journal_entry` likewise needs `JOEHUB_BACKEND_JOURNAL=sqlite` and otherwise answers "journal not on the hub database yet". Finance, grocery, roles and investments tools read and write wherever that area lives today (Upstash, or libSQL with its `JOEHUB_BACKEND_*` flag). Reads answer only the fields listed and are never logged. Every write is logged in `bot_activity` under the token's display name, with ids or counts only, never the content. New roles and tools are added in one table, `MCP_ROLE_TOOLS` in `web/lib/mcp.mjs`.

How Ledger's data lands in Finance:

- Plaid account `X` is the account `acct-plaid-X`; Plaid transaction `Y` is the row `fin-plaid-Y` with sourceId `plaid:Y`. Sending the same id again updates that row or account, never a second one. Send Plaid's own ids only: a hub id (`acct-...`, `fin-...`) is refused, because the hub would prefix it again and save a second copy. Accounts Joe entered by hand are his to update.
- Amounts become whole cents. Money out is an expense. Money in is a refund when its category matches one of Joe's categories, otherwise income. A category that matches none is left empty for Joe to pick.
- Ledger's first values stay on the row and each later save goes to `ledger.latest`, which shows until Joe corrects the row. Once he does, his values show and Ledger's keep landing in `ledger.latest` (FD). Manual rows and accounts are never changed, and debt terms Joe typed stay over Ledger's figures.
- A posted transaction sent with `replaces` takes over its pending row instead of adding a new one, including a pending row already linked to a bill payment Joe recorded.
- Transfers are saved as transfers, so they never count as spending or income.
- A balance with an older `asOf` than the one already saved is ignored.
- The daily balance history picks up Ledger's balances the same way it picks up any balance: the next Overview read of the day writes that day's row.

To try it by hand (fictional token and task):

```
curl -s https://<hub-host>/api/mcp -H "Authorization: Bearer jht_example" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'

curl -s https://<hub-host>/api/mcp -H "Authorization: Bearer jht_example" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

curl -s https://<hub-host>/api/mcp -H "Authorization: Bearer jht_example" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"add_task","arguments":{"title":"Pick up the sample parcel","dueDate":"2026-12-20","sourceId":"cato:parcel-1"}}}'
```

The last one answers with a result whose text starts "Added the task" (or "Updated the task" when the sourceId is already in the hub).

Ledger's calls look like this (fictional ids and amounts):

```
curl -s https://<hub-host>/api/mcp -H "Authorization: Bearer jht_example" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"save_balances","arguments":{"accounts":[{"id":"exampleAcct1","name":"Sample checking","type":"checking","mask":"0042","balance":1234.56}]}}}'

curl -s https://<hub-host>/api/mcp -H "Authorization: Bearer jht_example" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"save_transactions","arguments":{"transactions":[{"id":"exampleTxn1","accountId":"exampleAcct1","date":"2026-12-08","name":"Sample Market","amount":12.34}]}}}'
```

Each answers "Saved accounts: 1 added, 0 updated, 0 unchanged." (or transactions) followed by the counts as JSON. A bad field is named by position, for example `transactions[3].date`, and nothing in that call is saved.

## Notes

- `--principal ledger|scout|cato|archer` still works and makes the older kind of token. Prefer `--role`.
- Revoking leaves the row in the database (write history points at it) and empties its role. Making a token for that name again with `--role` restores access.
- Tests use `--test` with a `file:` or `:memory:` URL. Never point that at production.
