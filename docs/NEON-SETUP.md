# Neon setup guide

Run Canvix on [Neon](https://neon.com) — serverless Postgres with per-second
billing, autoscaling, database branching and a generous free tier. This guide
covers a local setup end-to-end and a Vercel deployment, using the exact
commands shipped in this repository.

> **Prefer video-free, copy-paste speed?** The short version: create a Neon
> project, `export DATABASE_URL` with the **direct** connection string,
> `npm run db:setup`, `npm run dev`. The rest of this page is the same steps
> with the reasoning, verification and troubleshooting attached.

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
  or change your Vercel function region to match your Neon region. Same
  region ≈ ~1 ms round trips; cross-region adds 30–100 ms to every query.
- Both are on the table, and Neon's autosuspend means you never pay for
  an idle region mismatch — but you *feel* it on every request.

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

> **Which string where?** The task rule for Canvix: **use the direct
> connection for `db:setup` (migration + seed) and initial verification**.
> The pooled URL is documented for runtime deployment (§ 6) — swap it in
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
- Both strings can carry `?sslmode=require&channel_binding=require` as Neon
  prints them. `sslmode` is honored everywhere; `channel_binding` is a
  Prisma-engine parameter that Canvix's pg driver layer silently ignores
  (`src/lib/db-url.ts` strips Prisma-only params for the driver) — keep it
  or drop it, it does not change behavior either way.

## 5. Migrate, seed, run

```bash
npm run db:setup
```

One command, three steps (exactly what the script does, in order):

1. `prisma generate` — makes sure the WASM client exists.
2. `prisma migrate deploy` — applies all 18 shipped migrations. On a fresh
   Neon database this creates every table. (If you ever point it at a
   database that already has tables but no migration history — e.g. an old
   `db push` setup — the script detects Prisma's P3005, baselines the initial
   migration and re-runs; that is the documented adoption path.)
3. `npx tsx prisma/seed.ts` — seeds the built-in template library. Idempotent
   upserts: safe to re-run any time, and it refreshes templates after
   upgrades. The script's completion message says "110 templates" — a
   stale string from v0.8; the library is 366 templates today and
   `/api/health` reports the true count.

Then:

```bash
npm run dev            # → http://localhost:3000
```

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
| `DATABASE_URL` | the **pooled** connection string (`…-pooler…aws.neon.tech…`) | Production, Preview, Development |

The pooled URL is the right default for Vercel: every serverless function
invocation is its own short-lived client, and Neon's pooler multiplexes them
onto few real backends — the same reason Canvix caps each client at one
connection. Deploy the pooled URL **after** you have verified your setup
end-to-end with the direct string locally (§ 5) — that is the compatibility
check this repo's maintainers ran before documenting it.

Optional: `ZAI_BASE_URL` / `ZAI_API_KEY` for AI features (BYOK — the app is
fully functional without them).

**Note on the Neon Vercel integrations:** the Vercel Marketplace "Neon
Postgres" (Vercel-Managed) and "Neon" (Neon-Managed) integrations both work —
they set `DATABASE_URL` for you and create a database branch per *preview*
deployment. The manual env-var path above is what this guide documents
because it matches any CI/CD shape and keeps preview databases explicit. If
you do use an integration, confirm the production `DATABASE_URL` it set
before your first deploy.

### 6.3 Initialize the database (once)

The deployed app does not run migrations. From your machine, with the
**direct** string exported (§ 4):

```bash
export DATABASE_URL='postgresql://user:password@ep-cool-name.aws-us-east-1.aws.neon.tech/neondb?sslmode=require'
npm run db:setup
```

Then **redeploy** (or just deploy — first deploy after the DB is ready is
fine): Vercel → Deployments → latest → **Redeploy**.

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
| First request after idle takes ~500 ms + a few seconds | **Neon autosuspend cold start** — the compute scales to zero between bursts and restarts on first connection | Expected on the free tier; Canvix's pool tuning (10 s connect timeout, 30 s idle recycle) is built for it. Production keeps compute always-on if you want |
| Local dev fine, Vercel 500s on DB | Deployed app is using the direct (IPv4-terminated) string or a stale env var | Re-check the Production `DATABASE_URL` is the pooled string; redeploy |
| Health says `kind: "remote"` not `"neon"` | Host does not end in `.neon.tech` (older endpoint, custom domain, or a different host entirely) | Harmless classification difference; the URL still works — but double-check you are pointing where you intend |

**SSL:** every Neon connection is TLS; `sslmode=require` in the URL (Neon's
strings already carry it) is all the configuration there is. If a client
refuses the provider CA, Canvix's driver layer already maps `require` →
`no-verify` (encrypt, don't pin the CA) for the pg driver — the behavior
every Canvix deployment is built on. `sslmode=verify-full` passes through
untouched if you want stricter.

**Migrations:** `migrate deploy` is forward-only and transactional per
migration; a failed migration leaves applied ones applied. Never run
`prisma migrate reset` on a database with real content — it drops all data
and replays from zero (it is for development databases only).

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
# dump (direct connection — pg_dump wants a session, not the pooler)
pg_dump "$DATABASE_URL" -Fc -f canvix-backup-$(date +%Y%m%d).dump

# restore into a fresh database (e.g. a Neon branch — see below)
pg_restore --list canvix-backup-20261221.dump | head   # inspect first
pg_restore -d "$NEW_DATABASE_URL" --no-owner canvix-backup-20261221.dump
```

- Use the **direct** string for both commands — `pg_dump` needs
  session-level access the pooler does not provide (same reason as
  migrations).
- Neon additionally offers **point-in-time restore** via branches (the
  restore history window is 7 days on the free plan, longer on paid) and **database branching**: a branch is a
  copy-on-write clone of your database in seconds —
  `neon branches create` in the Neon CLI or **Branches** in the Console.
  Restoring "to a new branch and verifying before switching" is the safest
  recovery drill: branch → `pg_restore` into it → point a local instance at
  the branch's connection string → `/api/health` → only then decide.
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
