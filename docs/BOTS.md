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

`--role` is one of `task-writer`, `investments-feed`, `role-finder`, `records`. `--name` is the display name: 1 to 40 letters, numbers, spaces, dashes or underscores, starting with a letter.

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

Bots that live in a Grok chat can't send web requests themselves, so the hub also serves a connector: a small remote MCP server at `/api/mcp`. Add it in Grok as a custom connector, the same way Notion was added. It uses the same role tokens as the endpoints above, the same 60-requests-a-minute limit per token, and a missing, wrong or revoked token answers 401.

- **URL:** `https://<hub-host>/api/mcp`, with the header `Authorization: Bearer <token>`. This is the preferred setup.
- **URL only:** if the connector screen has no header field, use `https://<hub-host>/api/mcp/<token>`. The token is then part of the URL, so it shows in Vercel's request logs and in the bot's connector settings. Rotate it if either is shared.

It speaks MCP over streamable HTTP in the stateless form: one JSON-RPC message per POST, a plain JSON reply, no sessions. `tools/list` shows only the tools the token's role allows. Calling any other tool answers "not allowed".

| Role | Tools |
| --- | --- |
| `task-writer` | `add_task` (title and sourceId required; notes, dueDate as YYYY-MM-DD, priority High/Medium/Low, status To do/Doing/Blocked, project as a list name). The same sourceId again updates that task instead of adding a second. `update_task` changes a task found by its sourceId; Done is left for Joe. `list_tasks` lists up to 100 open tasks, optionally `due_by` a date. |

Task tools need `JOEHUB_BACKEND_TASKS=sqlite`; until then they answer "tasks not on the hub database yet". Every write is logged in `bot_activity` under the token's display name. New roles and tools are added in one table, `MCP_ROLE_TOOLS` in `web/lib/mcp.mjs`.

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

## Notes

- `--principal ledger|scout|cato|archer` still works and makes the older kind of token. Prefer `--role`.
- Revoking leaves the row in the database (write history points at it) and empties its role. Making a token for that name again with `--role` restores access.
- Tests use `--test` with a `file:` or `:memory:` URL. Never point that at production.
