# Docker self-hosting (WP1: deployment & API trust)

> **TL;DR** — `cp .env.docker.example .env`, set `POSTGRES_PASSWORD`,
> `docker compose up -d` → **http://localhost:3000**. Migrations apply
> automatically on boot; the 366-template library syncs itself from
> code. There is no seed step, no Node toolchain, no build on the host.
>
> ```bash
> git clone https://github.com/mir-ashiq/canvix.git
> cd canvix
> cp .env.docker.example .env
> # edit .env: POSTGRES_PASSWORD=$(openssl rand -hex 24)
> docker compose up -d
> curl http://localhost:3000/api/health   # {"ok":true,...}
> ```

This is the single most-requested self-hoster path made one command:
a multi-stage image built from the same standalone artifact every
self-hosted Node deploy already uses, wired to a Postgres 17
container. The CI wall includes a **docker job on every PR** that
builds the image, brings the stack up, and asserts health +
registration through the real routes — the promise in this document
is enforced, not aspirational.

## What the two containers do

| Container | Image | Role |
|---|---|---|
| `db` | `postgres:17` | The only state — designs, versions, accounts, sessions, media (bytea columns; Canvix stores no files, so there is **no app volume**) |
| `app` | built from `./Dockerfile` | The Next.js standalone server + the migrate-on-boot entrypoint |

Only `db` has a volume (`canvix-db`). Losing and recreating the `app`
container loses nothing; upgrade = `git pull && docker compose up -d
--build`, and the entrypoint applies pending migrations before the
server starts (idempotent — "No pending migrations" on an up-to-date
database).

## The boot sequence (what you'll see in `docker compose logs app`)

```
[entrypoint] applying database migrations…
[entrypoint] migrations: ok
[entrypoint] starting canvix on 0.0.0.0:3000
▲ Next.js 16.4.6 …
```

1. **Wait for the database** (up to 60 s; `docker compose up --wait`
   normally makes this a no-op via the `db` healthcheck).
2. **`prisma migrate deploy`** — migrations baked into the image. A
   database with tables but no migration history (pre-migration
   databases) is auto-baselined against `0001_init`, the same
   recovery `npm run db:setup` has used since v0.8.
3. **The standalone server** starts as the entrypoint's exec'd child
   (PID 1 via dumb-init, so `docker stop` drains in-flight requests).
   Its instrumentation hook syncs the built-in template library from
   code — new templates appear on every version upgrade, idempotent
   forever, nothing is ever deleted.

`/api/health` reports the whole story with exact fixes when something
is wrong: env → connect → migrate → seed, each step with its own
error and remedy. Point a browser there first whenever anything
misbehaves.

## Configuration

Everything is environment-driven; compose reads `.env` next to it
(`.env.docker.example` documents every variable). The app **degrades
honestly** without optional keys — no AI keys means the AI features
hide, no stock keys means those rails hide, everything else works.

| Variable | Required | What it does |
|---|---|---|
| `POSTGRES_PASSWORD` | **yes** (compose refuses without it) | Password for the compose Postgres |
| `DATABASE_URL` | no | Override to point at your own Postgres/Supabase/Neon — comment out the `db` service and the app's `depends_on` in `docker-compose.yml`. Hosted URLs work as-is (TLS/pooler flags auto-applied by `src/lib/db-url.ts`) |
| `CANVIX_PORT` | no (3000) | Host port for the app |
| `ZAI_BASE_URL` / `ZAI_API_KEY` | no | AI provider — Magic Layers, Assistant, image gen… |
| `PEXELS_API_KEY` / `PIXABAY_API_KEY` | no | Stock-video search |
| `FREESOUND_API_KEY` | no | Freesound search |
| `CANVIX_MCP_TOKEN` | no | Enables the `/api/mcp` AI-agent endpoint |
| `CANVIX_PLUGINS` | no (`1` to enable) | Third-party sandboxed plugins |
| `CANVIX_ADMIN_USERS` | no | Bootstrap admins (see [`docs/ADMIN.md`](ADMIN.md)) |
| `CANVIX_RATE_LIMITS` | no | `off` when a proxy in front already throttles |
| `CANVIX_RUN_MIGRATIONS` | no (`0` to skip) | Multi-replica deploys where a separate job owns migrations |
| `CANVIX_TEMPLATE_SYNC` | no (`0` to skip) | Operators who curate the template library by hand |
| `CANVIX_CUSTOM_FONTS` | no | Directory of operator-registered site fonts (see below) |

Full variable reference with defaults and interplay:
[`.env.example`](../.env.example) (the non-Docker path's annotated
reference — same variables).

### Custom site fonts (`CANVIX_CUSTOM_FONTS`)

Self-hosted operators can register locally hosted fonts — brand
families, licensed faces, air-gapped-foundry files — with one
container-mount and a manifest. Registered families:

- appear in the editor font dropdown under a **site** section and
  render on the canvas,
- are listed by the `list_fonts` MCP tool (so agents can design
  with them),
- **embed into vector PDF exports** (`.ttf` files — the PDF
  subsetter is a TrueType engine; `.otf`/`.woff`/`.woff2` render in
  the editor but export falls back honestly to the standard-14
  faces).

```yaml
# docker-compose.yml — mount the directory and point the env at it
services:
  app:
    environment:
      CANVIX_CUSTOM_FONTS: /app/site-fonts
    volumes:
      - ./site-fonts:/app/site-fonts:ro
```

The directory holds a `fonts.json` manifest and the files it names:

```json
[
  {
    "family": "Acme Corp Sans",
    "category": "sans",
    "weights": { "400": "acme-regular.ttf", "700": "acme-bold.ttf" }
  }
]
```

`category` is one of `sans | serif | display | handwriting | mono`
(defaults to `sans`). File names must be plain
`[A-Za-z0-9._-]` basenames — only files named in the manifest are
ever served (`/api/fonts/site/<file>`, immutable cache headers).
Malformed manifest entries are skipped with a server-side warning;
touch `fonts.json` or restart to pick up changes. Only register
fonts you are licensed to serve.

### Using your own database

Compose-internal Postgres is the default; bring your own in three
edits:

```yaml
# docker-compose.yml
# 1. delete/comment the db: service
# 2. delete the app's depends_on: block
# 3. set DATABASE_URL in .env:
#    DATABASE_URL=postgresql://user:pass@host:5432/canvix
```

Supabase **transaction pooler** URLs (port 6543) work for the app,
but `migrate deploy` needs the session pooler — `scripts/db-setup.sh`
rewrites the URL for migrations on the Node path. Inside Docker, set
`DATABASE_URL` to the **session/direct** URL (port 5432 style) so both
the migrations and the app run against the same database; Supabase's
IPv4-friendly pooler on 5432 is the practical choice.

### Behind a reverse proxy

Set `PORT`/`CANVIX_PORT` as needed and terminate TLS in your proxy.
The security headers (CSP, HSTS, X-Frame-Options…) ship from
`next.config.ts` on every route. HSTS only starts counting once the
host is served over TLS. Nothing Canvix-side needs changing.

**Streaming endpoints (real-time collaboration, the AI agent):** the
collab SSE stream and the agent run stream already send
`X-Accel-Buffering: no`, which disables response buffering on nginx
and most nginx-based proxies (Caddy, Traefik and plain `proxy_pass`
setups do not buffer by default). If you use a custom nginx config
with `proxy_buffering on` forced globally, live agent steps and
collaboration cursors will arrive in one lump when the request
finishes — either honor `X-Accel-Buffering` (the default) or add
`proxy_buffering off` for `/api/ai/agent` and `/api/collab/`. If you
clamp proxy timeouts, keep the agent's read timeout at **120 s or
more** (its runs are capped at 90 s server-side).

**Existing databases / migration errors:** migrations apply
automatically on boot (see `docker-entrypoint.sh`). A database that
predates the migration system (created via the old `prisma db push`
flow) is detected and baselined automatically. If boot logs show
`migrate deploy failed`, open `/api/health` — it names the exact
missing tables and the fix. To run migrations as a separate job
instead of on boot (multi-replica setups), set `CANVIX_RUN_MIGRATIONS=0`
and run `docker compose exec app /opt/migrate/node_modules/.bin/prisma
migrate deploy --schema /app/prisma/schema.prisma` once per upgrade.

### Pull the prebuilt image (no local build)

Every release publishes official images to GHCR, built and
**smoke-tested on the native hardware** for both architectures
before anything user-visible is published. The pipeline is
staging → verify → promote: each architecture builds to an internal
staging tag, the **exact pushed digest** is pulled back from the
registry and runs the full stack test (postgres, migrate-on-boot,
the 366-template sync, health JSON, register + session, restart
persistence, funding files; `scripts/docker-smoke-test.sh`) on an
amd64 runner AND a real arm64 runner (`ubuntu-24.04-arm`) — and
only after both digests pass is the unified index assembled — under
an internal staging tag first, where its manifest structure is
asserted, every artifact is signed and signature-verified, and the
full install path is exercised — and only then are the release
tags, the stable aliases and the official manifest published
(pointing at those exact verified digests; official version tags are
immutable once published, and the `latest*` aliases only ever move
forward). The plain tags serve the unified
manifest, so the same line works on x64 and arm64 hosts — Docker
picks your architecture automatically:

```
ghcr.io/mir-ashiq/canvix:latest          # newest non-prerelease (multi-arch)
ghcr.io/mir-ashiq/canvix:v0.34.3         # a pinned release (multi-arch, immutable)
ghcr.io/mir-ashiq/canvix:latest-amd64    # arch-specific aliases
ghcr.io/mir-ashiq/canvix:latest-arm64
ghcr.io/mir-ashiq/canvix:v0.34.3-arm64
```

The `-arm64` tags are the ones introduced with the original native
ARM64 publishing (PR #100, issue #99 — credited to @wayangm, who
root-caused the arm64 build failure and verified the fix on real
hardware); they keep working exactly as before.

#### The no-build compose file

[`docker-compose.prebuilt.yml`](../docker-compose.prebuilt.yml) is
the one-command version of this — postgres + the pulled image,
nothing compiled on your host:

```bash
cp .env.docker.prebuilt.example .env
$EDITOR .env                      # set POSTGRES_PASSWORD (openssl rand -hex 24)
docker compose -f docker-compose.prebuilt.yml up -d
```

Pin a version for production by setting `CANVIX_IMAGE` in `.env`
(e.g. `ghcr.io/mir-ashiq/canvix:v0.34.3`) — see the comments in
`.env.docker.prebuilt.example`.

#### Upgrades without rebuilding

```bash
docker compose -f docker-compose.prebuilt.yml pull
docker compose -f docker-compose.prebuilt.yml up -d
```

The new image's entrypoint applies pending migrations on boot
(idempotent — "No pending migrations" on an up-to-date database),
so an upgrade is pull + restart. Prefer being explicit? The
equivalent on a checkout of this repo is
`docker compose up -d --no-build` (uses the prebuilt image via the
override above instead of building).

#### Verified per architecture — not just built

Each published image carries SBOM + provenance attestations and
cosign keyless signatures — on the per-architecture images AND the
unified multi-arch index. The promote stage creates the unified
`latest`/`v<version>` manifest only after BOTH architectures passed
their native smoke tests on the exact pushed digests, and it
re-verifies the manifest structure (one linux/amd64 + one
linux/arm64 entry, each mapping to a verified digest, plus an
attestation manifest per arch) before finishing. To verify what
you pulled:

```bash
docker buildx imagetools inspect ghcr.io/mir-ashiq/canvix:latest   # both platforms listed
docker inspect ghcr.io/mir-ashiq/canvix:latest --format '{{.Architecture}}'  # your arch
# signatures are keyless — verify anonymously, no keys needed:
cosign verify ghcr.io/mir-ashiq/canvix:latest 2>/dev/null || \
  echo "cosign not installed — attestation verification optional"
```

#### Which hosts, and what they need

- **Oracle Cloud Ampere A1** (the free 4 OCPU / 24 GB tier is
  plenty), **Hetzner ARM (CAX)**, **AWS Graviton** (t4g/c6g/…):
  plain `linux/arm64` — pull and run, no configuration. The image
  resolves Prisma's arm64 engine at boot (`linux-arm64-openssl-3.0.x`
  — the fix from issue #99 is baked into every published image).
- **Apple Silicon (M1–M4)**: `linux/arm64` natively in Docker
  Desktop / OrbStack / colima — no Rosetta needed. Canvix self-hosts
  fine on a 8 GB MacBook for personal/family use.
- **Raspberry Pi 5 (8 GB)**: works for light personal use — the
  stack idles well under 1 GB RAM — but expect slow first-render
  latency and avoid multi-user loads; Pi 4 (4 GB) is below the
  comfortable line and Pi 3/Zero are not supported (the arm64
  image targets armv8 with ≥ 4 GB RAM as the practical floor).
  Use a Pi 5 with SSD boot; the postgres volume on SD cards is the
  first thing to wear out.
- **Any x64 VPS** (2 vCPU / 4 GB is a comfortable floor for a small
  team; the stack itself needs ~1 GB): `linux/amd64` via the same
  multi-arch tag.

Measured reference points: the app image is ~1 GB pulled (see the
release workflow's step summary for the exact per-release size);
the running stack settles around 700 MB–1 GB RSS for the app +
postgres combined with the 366-template library synced. First boot
applies all migrations and syncs templates (~1–2 min on a small
VPS; seconds on subsequent boots).

#### Troubleshooting the prebuilt path

- **`pull access denied` / 403 on the first hours after a release**:
  the GHCR package record can lag its first publish — retry in a
  few minutes. Persistent 403 means the package visibility is off;
  it is supposed to be public (the release workflow sets it), so
  file an issue.
- **`no matching manifest for linux/arm64`**: you are on an arm64
  host pulling an arch-specific `-amd64` tag by mistake — use the
  plain tag or the `-arm64` alias.
- **`exec format error`** on boot: the image architecture doesn't
  match the host (e.g. an amd64 image forced onto an arm64 host via
  `platform:`). Check `docker inspect <image> --format '{{.Architecture}}'`.
- **App container restart-loops after a version jump**: check
  `docker compose logs app` — the entrypoint logs the exact
  migrate-on-boot failure; `/api/health` reports the same state as
  JSON (its `counts` and `templates` fields tell you how far boot
  got).
- **Rolling back**: `CANVIX_IMAGE=ghcr.io/mir-ashiq/canvix:<previous-version>`
  in `.env`, `docker compose -f docker-compose.prebuilt.yml up -d`.
  Migrations are forward-only — rolling the binary back past a
  migration requires restoring the dump taken before the upgrade
  (see [BACKUP-AND-RESTORE.md](BACKUP-AND-RESTORE.md)); rolling
  back one patch release that shipped no migration is safe.

#### Backup / rollback quick reference (prebuilt stack)

```bash
# backup (all state lives in the canvix-db volume)
docker compose -f docker-compose.prebuilt.yml exec db \
  pg_dump -U canvix canvix > backup-$(date +%F).sql

# restore into a fresh volume
docker compose -f docker-compose.prebuilt.yml down
docker volume rm canvix_canvix-db 2>/dev/null || true
docker compose -f docker-compose.prebuilt.yml up -d db --wait
cat backup-2026-11-29.sql | docker compose -f docker-compose.prebuilt.yml exec -T db \
  psql -U canvix -d canvix
docker compose -f docker-compose.prebuilt.yml up -d
```

On-demand test builds can be triggered from the Actions tab:
**Release images → Run workflow**. Manual runs publish ONLY into the
`test-`/`dev-` namespace (e.g. `test-rc1` → `test-rc1-amd64`,
`test-rc1-arm64` and the unified `test-rc1`) — by construction they
can never touch a version tag, `latest` or the arch aliases, even
by asking for one (the rules live in `scripts/release-tags.sh`,
regression-tested in `scripts/test-release-pipeline.sh` and the
unit suite). Anything the build jobs push lands on internal
`*-staging-*` tags first; user-visible tags are written once, at
the end, from the digests that passed both native smoke tests.

## Operations

- **Backup / restore** — the one-command `pg_dump` story, restore
  drill, and media GC: [`docs/BACKUP-AND-RESTORE.md`](BACKUP-AND-RESTORE.md).
  Docker equivalent: `docker compose exec db pg_dump -U canvix canvix > backup.sql`
- **Upgrades** — building from a checkout: `git pull && docker
  compose up -d --build`; running the prebuilt image:
  `docker compose -f docker-compose.prebuilt.yml pull && docker
  compose -f docker-compose.prebuilt.yml up -d` (see § "Pull the
  prebuilt image" above). The entrypoint's migrate-on-boot makes
  every upgrade a rolling one; the honest rollback caveat
  (forward-only migrations) is in
  [`docs/UPGRADING.md`](UPGRADING.md).
- **Logs** — `docker compose logs -f app`. `CANVIX_LOG=requests`
  adds one JSON line per API request; everything is off by default
  (a design tool's logs are the self-hoster's to read).
- **Health** — `curl http://localhost:3000/api/health` (liveness) or
  `?v=2` (aggregate counts + DB latency probe). The container
  healthcheck uses the same route.

## Image architecture (for contributors)

Three stages, no build toolchain in the final image (~350 MB):

```
deps    npm ci → prisma generate + patch-prisma-wasm (postinstall,
        exactly like a contributor machine); fails LOUDLY if the
        generated client or the wasm patch did not land
builder `npm run build` → .next/standalone (the same artifact every
        self-hosted Node deploy uses — build.mjs already places
        .next/static + public/ inside it)
runner  node:22-slim + the standalone tree + prisma/ (schema +
        migrations) + /opt/migrate (the prisma CLI for the
        entrypoint) — non-root (uid 1001), dumb-init PID 1
```

The Prisma split is the interesting part. The app is rust-free
(`engineType="client"`: the generated client compiles queries to WASM
at runtime — see `prisma/schema.prisma`), so the request path carries
no native binaries at all. Only `prisma migrate deploy` runs one (the
schema-engine, ~40 MB, prebuilt per arch — `debian-openssl-3.0.x` on
x64, `linux-arm64-openssl-3.0.x` on aarch64), and only at boot —
which is why it lives in `/opt/migrate`, isolated from the app's
traced `node_modules`. The runner image installs the `openssl` CLI
so Prisma's own libssl detection picks the right engine per arch,
and the toolchain guard accepts whichever per-arch binary was
downloaded (issue #99 — both were needed for aarch64 hosts).

The migrate toolchain carries the same `effect` override as the app
(`^3.22.1`, Dependabot #9 / GHSA-7589-6fvf-x4pw): `@prisma/config`
pins `effect` exactly, and the image's install-time assertion makes a
regression a **build error**, not a silently vulnerable container.

Two Docker-specific traps the entrypoint handles, for the record:

- **`HOSTNAME`**: Docker injects `HOSTNAME=<container-id>` into every
  container, and the standalone `server.js` binds
  `process.env.HOSTNAME || '0.0.0.0'` — un-overridden, the server
  would try to bind the container id as a hostname and die. The
  entrypoint (and the image `ENV`) pin it to `0.0.0.0`.
- **TLS-forcing**: `src/lib/db-url.ts` forces `sslmode=require` for
  any non-localhost host — including the compose-internal `db`
  hostname, which speaks plaintext. The compose default URL pins
  `?sslmode=disable` (user-pinned values pass through untouched).

**Local verification without a daemon** (the sandbox has no Docker):
`scripts/test-migrate-toolchain.sh` replays the `/opt/migrate` install
and its assertions; the full container proof is the CI `docker` job.
