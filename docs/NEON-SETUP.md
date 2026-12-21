# Neon setup guide

Run Canvix on [Neon](https://neon.com) — serverless Postgres with per-second
billing, autoscaling, database branching and a generous free tier. This guide
covers a local setup end-to-end and a Vercel deployment, using the exact
commands shipped in this repository.

> **Prefer copy-paste speed?** The short version: create a Neon project,
> clone and `npm install`, `export DATABASE_URL` with the **direct**
> connection string, `npm run db:setup`, `npm run dev`. The rest of this
> page is the same steps with the reasoning, verification and
> troubleshooting attached.

---

## 1. Create a Neon account and project

1. Sign up at **[console.neon.tech](https://console.neon.tech)** (free — a
   GitHub or Google account works; no credit card for the free plan).
2. On the **Projects** page (`console.neon.tech/app/projects`) click
   **New Project**.
3. Name it (e.g. `canvix`), and pick a Postgres version — the default is fine.

**Region:** the region you pick here is where your data lives, and latency
from your app to the database is dominated by that choice:

- Running Canvix locally? Any region near you works.
- Deploying to Vercel? Vercel's default region is Washington, D.C.
  (`iad1`) — choose a Neon region that matches, e.g. `aws-us-east-1`,
  or change your Vercel function region to match your Neon region.
  Co-locating app and database avoids paying cross-region round-trip
  latency on every query; Neon's own deployment guide recommends the
  same for Vercel-hosted apps.

## 2. Get your connection strings

Open your project in the Neon Console and click the **Connect** button
(project page or sidebar). The **Connect** modal shows both strings:

- **Pooled connection** — host contains `-pooler`, e.g.
  `ep-cool-name-pooler.aws-us-east-1.aws.neon.tech`. Routes through Neon's
  PgBouncer: many client connections multiplexed onto few Postgres backends.
  This is what a **serverless app** should use at runtime.
- **Direct connection** — no `-pooler`, e.g.
  `ep-cool-name.aws-us-east-1.aws.neon.tech`. A real, dedicated Postgres
  connection. This is what **migrations** must use (Prisma Migrate takes
  session-level advisory locks, which PgBouncer's transaction mode does not
  support).

Both look like:

```text
postgresql://<user>:<password>@<host>/<dbname>?sslmode=require&channel_binding=require
```

The password is the one shown in the Connect modal (or the one you set at
project creation). TLS (`sslmode=require`) is mandatory on Neon.

> **Which string where?** The rule of thumb: **use the direct connection
> for `db:setup` (migration + seed) and initial verification**. The pooled
> URL is the better runtime default for deployed apps (§ 6) — swap it in
> once your setup is verified working.

## 3. Clone and install Canvix

```bash
git clone https://github.com/mir-ashiq/canvix.git
cd canvix
npm install            # or: bun install
```

`npm install` must come **before** `npm run db:setup`. It runs
`postinstall` → `prisma generate`, which builds the WASM Prisma client
Canvix uses (more on that in § 8 — Canvix is Prisma 6, not Prisma 7). And
`db:setup` invokes the CLI as `npx prisma …` — with `node_modules` absent,
`npx` resolves the CLI from the registry, which currently serves a Prisma 8
prerelease whose `generate` command is incompatible. The repo's own
`prisma@^6.16` dev dependency is what `npx` picks up once installed.

> **If you skipped `npm install` and saw a Prisma 7/8 command error from
> `db:setup`: that is this exact issue. `npm install`, then re-run.**


## 4. Configure `DATABASE_URL` — the environment, not just the file

Canvix reads `DATABASE_URL` in two different places, and only one of them
reads `.env`:

- The **Next.js app** loads `.env` itself, so a `.env` file is enough for
  `npm run dev`.
- `npm run db:setup` runs `scripts/db-setup.sh`, a **bash script** — it
  requires `DATABASE_URL` to be **exported in the process environment**.
  Merely creating `.env` is not sufficient for that script: it fails fast
  with `ERROR: DATABASE_URL is not set.` before touching anything.

So do both:

```bash
# 1. the .env file (for the app, `npm run dev`)
cp .env.example .env
# edit .env and set DATABASE_URL to the DIRECT connection string

# 2. the exported variable (for db:setup, the migration+seed script)
export DATABASE_URL='postgresql://user:password@ep-cool-name.aws-us-east-1.aws.neon.tech/neondb?sslmode=require'
```

Tips:

- Quote the URL — `&` in the query string would otherwise split the command.
- `.env` is gitignored; never commit it, never paste the real string into
  issues or screenshots.
- **The exported variable wins.** While it stays exported in your shell,
  the app reads `DATABASE_URL` from the process environment — editing
  `.env` alone does not change which database you hit. To point
  somewhere else (say, a restore-verification branch), `export
  DATABASE_URL='<new url>'` again or `unset DATABASE_URL` first, then
  re-run. After any switch, confirm the target in `/api/health`'s
  `database.host` field before trusting a green check.
- Both strings arrive as `?sslmode=require&channel_binding=require` —
  exactly as Neon prints them. Keep them: they are correct, and Canvix
  normalizes both for its driver layer (details in § 7 under *SSL*).
  Short version: `sslmode=require` is what gets you encrypted
  connections; `channel_binding` demands extra MITM hardening for
  libpq-based clients (`psql`, `pg_dump`). Canvix's Node driver does
  not honor the parameter, but its TLS connections already use SCRAM
  channel binding natively — see § 7 under *SSL*.

## 5. Migrate, seed, run

Prerequisites done: repo cloned, `npm install` run (§ 3), and
`DATABASE_URL` exported with the direct string (§ 4). Then:

```bash
npm run db:setup
```

One command, three steps (exactly what the script does, in order):

1. `prisma generate` — makes sure the WASM client exists.
2. `prisma migrate deploy` — applies all 18 shipped migrations. It is
   forward-only, but note: **Prisma does not wrap a migration in a
   transaction** (Prisma's documented behavior), so a migration that
   fails partway through can leave partial changes applied — see
   *Migrations* in § 7 for the recovery path. On a fresh Neon database
   this creates every table. (If you point it at a database that already
   has tables but no migration history — e.g. an old `db push` setup —
   Prisma exits with P3005. The script's recovery is exit-code-based,
   not P3005-specific — a `migrate deploy` failure exiting 5 or 1
   triggers it — and it **baselines by assumption**:
   `prisma migrate resolve --applied 0001_init` marks the initial
   migration as applied without checking that your existing schema
   actually matches `0001_init`, then `migrate deploy` runs again to
   apply only what is genuinely missing.
   **Before you let it baseline a database you did not watch being
   created: verify the schema.** Baselining is only safe when
   `0001_init`'s tables genuinely exist as written — i.e. the database
   is a known pre-migration Canvix schema (the documented adoption
   path). Point the catch at a partial or foreign schema (a half-built
   experiment, a different app's tables) and it will happily mark
   `0001_init` applied, then fail later — leaving the database marked
   migrated but structurally wrong. For any unverified database, the
   safe route is manual: inspect the schema yourself, then run
   `prisma migrate resolve` deliberately — or start from a fresh empty
   database and let `migrate deploy` build everything.)
3. `npx tsx prisma/seed.ts` — seeds the built-in template library. Idempotent
   upserts: safe to re-run any time, and it refreshes templates after
   upgrades. The script's completion message says "110 templates" — a
   stale string from v0.8; the library is 366 templates today and
   `/api/health` reports the true count.

Then:

```bash
npm run dev            # → http://localhost:3000
```

**Developing against a disposable copy instead of your mainline
database?** Create a Neon *branch* — a copy-on-write clone of your
database that shares none of your data writes: Neon Console → your
project → **Branches** → **Create branch** (or `neon branches create`
in the Neon CLI). Point `DATABASE_URL` at the branch's direct
connection string, run `npm run db:setup` against it, and your main
database is never touched — schema experiments, seed refreshes, and
anything else you would rather not rehearse on real data. Drop the
branch when done (Console or `neon branches delete <name-or-id>`).
The same pattern is the right one for Vercel *preview* deployments —
see § 6.2.

Open **http://localhost:3000/api/health**. It runs the whole stack in order —
environment → connectivity → migrations → seed — and on success you get:

```json
{ "v": 1, "ok": true, "database": { "kind": "neon", "host": "ep-cool-name.aws-us-east-1.aws.neon.tech", "database": "neondb" }, "templates": 366 }
```

`"kind": "neon"` comes straight from Canvix's URL classifier — proof it is
talking to the database you think it is. `?v=2` on the same URL adds
aggregate counts, a latency probe and the app version.

> The other npm scripts stay available: `npm run db:migrate` (dev-mode
> migrations), `db:seed` (seed alone), `db:push` (schema push, no history —
> avoid on databases you care about). `db:reset` **drops all data** — never
> run it against a database with real content.

## 6. Deploy to Vercel with Neon

Canvix runs on Vercel like any Next.js app; the only Neon-specific decision
is which connection string the *deployed* app uses.

### 6.1 Import the repo

Vercel dashboard → **Add New… → Project** → import the `canvix` repository.
Default build settings (detected from `package.json`: `npm run build`) work
as-is — no overrides needed.

### 6.2 Set the environment variables

During import (or later under **Settings → Environment Variables**), add:

| Variable | Value | Environments |
|---|---|---|
| `DATABASE_URL` | the **pooled** connection string (`…-pooler…aws.neon.tech…`) | Production |

The row above is for **Production only** — do not scope it to Preview or
Development. **Preview** environments get their own isolated database
(the preview guidance below). **Development** (the Vercel CLI's local
`vercel dev` flow, if you use it) needs its own URL too: § 4's direct
string is what initialized the **production** database — pointing
`vercel dev` at it means development writes hit production data.
Instead, create a development Neon branch (§ 5's disposable-branch tip),
put its direct URL in your local `.env`, `export DATABASE_URL` to match,
and keep production untouched. Nothing extra to configure in the table
for either environment.

The pooled URL is the right default for Vercel: every serverless function
invocation is its own short-lived client, and Neon's pooler multiplexes them
onto few real backends — the same reason Canvix caps each client at one
connection. Verify your setup end-to-end with the direct string first
(§ 5), then switch the deployed `DATABASE_URL` to the pooled string.

Optional: `ZAI_BASE_URL` / `ZAI_API_KEY` for AI features (BYOK — the app is
fully functional without them).

**Vercel preview deployments:** do not point previews at your production
database — every preview PR deploy would be writing to real data. The
clean options:

- **Create a dedicated Neon branch for development/preview work** (same
  copy-on-write clone as § 5's local-dev tip), set the **Preview**
  environment's `DATABASE_URL` to its pooled string, run `npm run
  db:setup` against it once from your machine, and drop the branch when
  the work ships. Your mainline database stays untouched. **When a later
  commit adds a migration, the Vercel build will not apply it** —
  builds never run migrations — so re-run `npm run db:setup` against the
  preview branch (export its direct connection string first) whenever
  the schema changes.
- **The Neon Vercel integrations automate the same isolation:** the
  Vercel Marketplace "Neon Postgres" (Vercel-Managed) and "Neon"
  (Neon-Managed) integrations can create a database branch per preview
  deployment and set its `DATABASE_URL` automatically. For the
  Vercel-Managed integration this is **opt-in, not automatic**: select
  **Preview** under **Create database branch for deployment** when
  connecting the project (the Neon-Managed integration works similarly).
  Cleanup then follows the Git branch's deletion (Neon-Managed) or
  Vercel's deployment retention policy (Vercel-Managed). Preview
  branches still need migrations applied manually when the schema
  changes — same caveat as the bullet above.

The manual env-var path above is what this guide documents because it
matches any CI/CD shape and keeps preview databases explicit; if you use
an integration, confirm the production `DATABASE_URL` it set before your
first deploy. Either way: production data and preview data live in
different databases.

### 6.3 Initialize the database (once per schema change)

The deployed app does not run migrations. From your machine — a **clone
of the repository with `npm install` already run** (§ 3; `db:setup`
needs the locally installed `prisma` CLI and generated client) — with
the **direct** string exported (§ 4):

```bash
export DATABASE_URL='postgresql://user:password@ep-cool-name.aws-us-east-1.aws.neon.tech/neondb?sslmode=require'
npm run db:setup
```

Then **redeploy** (or just deploy — first deploy after the DB is ready is
fine): Vercel → Deployments → latest → **Redeploy**. Repeat this step any
time a later commit ships a new migration — Vercel builds never run
migrations, so new schema reaches the database only when you do.

### 6.4 Verify

Open `https://<your-app>.vercel.app/api/health` — expect the same
`{"ok":true,"database":{"kind":"neon",…},"templates":366}` shape as locally
(the host will be the pooler host). Then create an account and open a design
to confirm writes work — health is read-only by design.

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `ERROR: DATABASE_URL is not set.` from `db:setup` | The script needs it exported in the shell, `.env` alone is not read | `export DATABASE_URL='…'` in the same shell, re-run |
| Prisma hangs on `migrate deploy`, then `P1002` (advisory-lock timeout) | Migrations were run through the **pooled** URL — PgBouncer cannot take the session locks Prisma Migrate needs | Use the **direct** string for `db:setup` (the pooled one only for the deployed app) |
| `P1001: Can't reach database server` | Typo'd host, or the branch was deleted/suspended in a way that dropped the endpoint | Re-copy the Connect string; verify the endpoint exists in the Neon Console |
| `Authentication failed` / `28000` | Wrong password, or user mismatch between the two strings | Re-copy both strings from the same Connect modal; the user is per-project |
| Templates count is 0 on `/api/health` | Migrations ran but the seed did not | `npm run db:seed` (idempotent) |
| First request after idle takes seconds | **Neon autosuspend cold start** — the compute scales to zero between bursts and restarts on first connection | Expected on the free tier; Canvix's pool tuning (10 s connect timeout, 30 s idle recycle) is built for it. Production keeps compute always-on if you want |
| Local dev fine, Vercel 500s on DB | Deployed app is using the direct (IPv4-terminated) string or a stale env var | Re-check the Production `DATABASE_URL` is the pooled string; redeploy |
| Health says `kind: "remote"` not `"neon"` | Host does not end in `.neon.tech` (older endpoint, custom domain, or a different host entirely) | Harmless classification difference; the URL still works — but double-check you are pointing where you intend |

**SSL — encryption vs. certificate verification:** keep these two concepts
apart:

- **Encryption** — every Neon connection is TLS, full stop. There is no
  plaintext option; Neon rejects unencrypted connections.
- **Certificate verification** — *who signed the server's certificate*.
  libpq (psql, `pg_dump`) treats `sslmode=require` as "encrypt, don't
  verify". node-postgres's parser (`pg-connection-string` ≤ 2.x) is
  deliberately stricter: `require`, `prefer` and `verify-ca` are treated
  as aliases of `verify-full`, i.e. encrypt **and** verify against the CA
  chain. That fails against hosted poolers whose provider CAs are not in
  the system trust store.

What Canvix does about it (`src/lib/db-url.ts`, `driverConnectionString`):
the URL is rewritten from `sslmode=require` to `sslmode=no-verify` for the
`pg` driver — node-postgres's explicit "encrypt, do not verify"
(`rejectUnauthorized: false`). In effect, Canvix restores the same
guarantees libpq gives you: **the connection is encrypted, but the
server certificate is not verified** — the documented behavior every
Canvix deployment is built on. A user-pinned `sslmode=verify-full` or
`verify-ca` passes through untouched if you want strict verification
(prepare a CA bundle accordingly).

`channel_binding=require` — also in Neon's strings — is a libpq
parameter (RFC 5929) that demands TLS channel binding. Split the
parameter from the protection:

- **The protection exists in Canvix's driver.** node-postgres implements
  SCRAM channel binding natively: on a TLS connection its SASL layer
  prefers `SCRAM-SHA-256-PLUS` with `tls-server-end-point` binding
  (verifiable in `pg`'s `lib/crypto/sasl.js`), which ties the
  authentication exchange to the server certificate.
- **The URL parameter is what node-postgres does not honor.**
  `pg-connection-string` parses it into the config object, but
  node-postgres's SCRAM implementation never reads it — there is no
  "refuse to connect if binding is unavailable" check like libpq's.
  On Neon's TLS connections you get `SCRAM-SHA-256-PLUS` anyway, so the
  parameter demands nothing you weren't already getting.

Net effect for Canvix: the parameter is redundant, not load-bearing —
keep Neon's strings as they are; removing it changes nothing.

**Migrations:** `migrate deploy` is forward-only — it never runs a
down-migration. **Prisma does not wrap migrations in a transaction**
(official behavior; it also permits non-transactional statements like
`CREATE INDEX CONCURRENTLY`), so a migration that dies partway through
can leave partial DDL applied. Recovery, per Prisma's own docs:

1. `npx prisma migrate status` — shows which migration failed and how
   the `_prisma_migrations` table records it.
2. Fix the underlying cause (network, credentials, the SQL itself).
   If the failed migration left partial changes, revert them by hand
   first.
3. Tell Prisma how to record the failed migration:
   `npx prisma migrate resolve --rolled-back <name>` if you reverted it
   (so it re-runs later), or `--applied <name>` only if the schema ended
   up correct (the changes were actually applied). `resolve` accepts
   only failed migrations.
4. Re-run `npm run db:setup` to continue from where it stopped.

Never run `prisma migrate reset` on a database with real content — it
drops all data and replays every migration from zero (it is for
development databases only).

## 8. Canvix's Prisma 6 architecture (why this guide is not Neon's Prisma 7 guide)

Neon's current Prisma documentation targets **Prisma 7** (`@prisma/adapter-neon`,
`prisma.config.ts`, Node 22.12+ for the WebSocket driver). **Canvix is
Prisma 6.16** and none of that applies:

- `prisma/schema.prisma` uses the `prisma-client` generator with
  `engineType = "client"` — the TypeScript/WASM query-compiler client.
- The client is wired through **`@prisma/adapter-pg`** (`src/lib/db.ts`):
  a real `pg` driver, one connection per isolate, explicit pool timeouts.
- The datasource URL is the plain `env("DATABASE_URL")` in `schema.prisma`
  — no `prisma.config.ts`, no `DATABASE_URL_UNPOOLED` split.

Consequences for Neon specifically:

- No WebSocket/`@prisma/adapter-neon` involved — plain TCP + TLS via `pg`,
  so none of the Node-version constraints from the Prisma 7 guide apply.
- The `pgbouncer=true&connection_limit=1` flags from Supabase setups are
  Prisma-engine-only parameters — Canvix strips them for the driver layer,
  so a pooled Neon URL works as-is.
- `db:setup`'s direct-for-migrations rule exists because Prisma Migrate needs
  session locks — identical reasoning to Neon's own docs, just expressed by
  the shell script instead of two env vars.

If Canvix ever moves to Prisma 7, this guide and `scripts/db-setup.sh` will
change with it — until then, **do not copy Prisma 7 instructions into this
repository**.

## 9. Backup and recovery

Canvix's general backup guide is
[`docs/BACKUP-AND-RESTORE.md`](BACKUP-AND-RESTORE.md) — the `pg_dump` /
`pg_restore` commands there work against Neon unchanged. Neon specifics:

```bash
# one filename for the whole drill (set once, used by every command)
DUMP="canvix-backup-$(date +%Y%m%d).dump"

# dump (direct connection — pg_dump wants a session, not the pooler)
pg_dump "$DATABASE_URL" -Fc -f "$DUMP"

# inspect before restoring (and check the restore's exit status after)
pg_restore --list "$DUMP" | head
```

- Use the **direct** string for both commands — `pg_dump` needs
  session-level access the pooler does not provide (same reason as
  migrations).
- **Restore into an empty database — and an empty one.** `pg_restore`
  does not merge into existing objects: restoring into a database that
  already has the schema produces duplicate-object errors partway
  through, and because `pg_restore` continues after errors by default,
  you can end up with a partly restored database that still looks
  alive. Create the target database empty before restoring into it:
  ```bash
  # create an empty database to restore into (direct connection).
  # createdb does not take a URL — pass host/port/user options and a name
  # (PostgreSQL's documented syntax; same shape as docs/BACKUP-AND-RESTORE.md)
  createdb -h <host> -p 5432 -U <user> canvix_restore

  # then restore — passing the full URL — and check the exit status
  pg_restore -d "$NEW_DATABASE_URL" --no-owner "$DUMP" \
    && echo "restore OK" || echo "restore FAILED — inspect $DUMP"
  ```
  On Neon, the Console path is often easier: your project → **Databases**
  → **Create database** (or create a branch first, then a database in
  it). Whichever route you take, verify the target is empty before the
  restore.
  `--no-owner` avoids role-mismatch failures between hosts. **Do not
  restore into a freshly created Neon *branch* expecting it to be
  empty** — a branch starts as a copy-on-write clone of its parent
  *including all existing data*, so it is not a valid empty restore
  target; an empty database *created inside* a branch works fine.
- Neon additionally offers **point-in-time restore** via branches (on the
  Free plan the restore history window is 6 hours with history capped at
  1 GB; paid plans extend it — see Neon's
  [history window docs](https://neon.com/docs/postgres/backup-restore/history-window)
  and [plans page](https://neon.com/pricing)) and **database branching**:
  a branch is a copy-on-write clone of your database in seconds —
  `neon branches create` in the Neon CLI or **Branches** in the Console.
  The safe recovery drill is "restore to a new branch *and an empty
  database in it*, verify, then decide": branch → create an empty
  database in it → `pg_restore` into that (see the exit-status check
  above) → point a local instance at that database's connection string
  → `/api/health` → only then decide. Branch creation itself (from a
  past state) is already Neon's point-in-time-restore mechanism — no
  `pg_restore` needed for that path.
- Verify a restore the Canvix way: row counts + `pg_restore --list`
  inspection (the BACKUP-AND-RESTORE.md drill), then `/api/health` green
  against the restored database.
- Autosuspend is not a backup story — it suspends compute, your data
  persists. Backups are still your job; Neon's PITR is the floor.

## 10. Official documentation

- Neon — Prisma guide: <https://neon.com/docs/guides/prisma>
  *(Prisma 7-targeted; the sections this guide deliberately diverges from
  are covered in § 8)*
- Neon — Vercel integration overview: <https://neon.com/docs/guides/vercel-overview>
- Neon — Connection pooling: <https://neon.com/docs/connect/connection-pooling>
- Neon — Backup & restore (incl. point-in-time restore): <https://neon.com/docs/guides/backup-restore>
  and the history-window reference: <https://neon.com/docs/postgres/backup-restore/history-window>
- Neon — Branching: <https://neon.com/docs/introduction/branching>
- Neon docs home: <https://neon.com/docs>
- Canvix — general backup guide: [`docs/BACKUP-AND-RESTORE.md`](BACKUP-AND-RESTORE.md)
- Canvix — Docker self-hosting: [`docs/DOCKER.md`](DOCKER.md)
- Canvix — upgrade & rollback paths: [`docs/UPGRADING.md`](UPGRADING.md)

---

*Verification status of this guide (branch `sponsor/neon-logo-and-setup`;
the PR carries the full evidence):*

- *Tested live against a fresh, isolated PostgreSQL database: the exact
  `db:setup` pipeline (all 18 migrations applied, 366 templates seeded),
  app boot, `/api/health` returning `{ok:true, templates:366}` (and the
  `?v=2` payload), registration + login (201/200). No live Neon database
  was used — the Neon-specific steps (Console flow, Connect modal strings,
  Vercel env-var screens, PITR/branching) are verified against Neon's
  official documentation linked above, not against a live account.*
- *The commands, file paths, script behavior (including the exported-env
  requirement and the `npm install`-before-`db:setup` ordering), health
  endpoint shape and Prisma architecture were verified against the actual
  repository source.*
- *One repo quirk documented rather than fixed: `db-setup.sh`'s completion
  message and some README lines still say "110 templates"; the real count
  is 366 and `/api/health` reports the true number.*
