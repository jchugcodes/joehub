# Bots and services: roles and tokens

The hub grants write access by **role**, not by bot name. A token is made for one role and carries a display name. The display name is what the hub shows (for example "Found by Scout"). Moving to a different bot or service is a new token for the same role plus revoking the old one. There is no code change.

Tokens are checked against the libSQL (Turso) database, so none of this works until Joe has created the database and run the migrations (`node scripts/libsql-migrate.mjs`). Writes for found roles and investments land in whichever store the app uses for that area.

## Roles

| Role | Endpoint | What it can write |
| --- | --- | --- |
| `task-writer` | `POST /api/ingest/tasks` | New tasks. Needs an `Idempotency-Key` header. Requires `JOEHUB_BACKEND_TASKS=sqlite`. |
| `investments-feed` | `POST /api/ingest/investments` | The whole investments snapshot, replaced each time. |
| `role-finder` | `POST /api/ingest/roles` | Found job roles for the Jobs inbox: `{ "roles": [ { company, title, link, location?, pay?, arrangement?, fit?, description?, notes? } ] }`, up to 50 per post. A listing link is required. A listing already in the hub is skipped and counted as a duplicate. |

A token can write only its own role's endpoint. Any other endpoint answers 403. A missing, wrong or revoked token answers 401.

Today: Cato holds `task-writer`, Archer holds `investments-feed`, Scout is the `role-finder`. Tokens made before roles existed (Cato and Archer) still work: the hub maps those two names to their roles, so nothing is reissued or migrated.

## Make a token

From `web/`, with the database URL and token in the environment (never put them in a file in the repo):

```
JOEHUB_LIBSQL_URL=libsql://<database>.turso.io JOEHUB_LIBSQL_AUTH_TOKEN=<database token> \
  node scripts/ingest-token.mjs --role role-finder --name Scout
```

The script prints the bot token once (it starts with `jht_`). Only its hash is stored, so a lost token can't be read back, only replaced. Run the same command again with the same name to rotate it.

`--role` is one of `task-writer`, `investments-feed`, `role-finder`. `--name` is the display name: 1 to 40 letters, numbers, spaces, dashes or underscores, starting with a letter.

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

## Notes

- `--principal ledger|scout|cato|archer` still works and makes the older kind of token. Prefer `--role`.
- Revoking leaves the row in the database (write history points at it) and empties its role. Making a token for that name again with `--role` restores access.
- Tests use `--test` with a `file:` or `:memory:` URL. Never point that at production.
