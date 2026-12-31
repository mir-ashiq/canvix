# PROD-COHORTS-SNAPSHOT — production analytics snapshot (2026-12-31)

**What:** anonymous, aggregate-only production metrics for the 2026-12 strategy sprint,
captured from the live canvix.app database on the Oracle VPS (132.226.127.65, canvix-pg / postgres:17).

**How it was run (read-only by construction):**

- Source: `scripts/analytics-cohorts.sql` (sprint branch, Agent 2), 45 statements / 22 result sets,
  every result a COUNT / DISTINCT COUNT / DATE_TRUNC / percentile — no email, username, token,
  API key, author id, design content or per-user row is ever selected.
- Executed via psql **inside `BEGIN TRANSACTION READ ONLY` … `ROLLBACK`** with
  `statement_timeout = 15min`, UTC. Exit code 0, zero statement errors, transaction rolled back
  (verified `ROLLBACK` + `EXIT:0` in the captured output).
- Window: **[2026-10-02, 2026-12-31) UTC** (90 days, end exclusive — 2026-12-30 is the last complete day).
- PII scan of the captured output before committing this document: 0 emails, 0 credential-shaped
  strings (`cvx_`/`sk-`/`ghp_`/`AKIA`/`postgres://`/`Bearer`), 0 cuid-like row ids, 0 guest/user/agent
  author ids. The only matches were column-name false positives (`p50_ms`, `session_returners`).
- One prod-only patch was required (see "Schema drift" below): the S7d plugin-adoption statement
  references `PluginInstall."userId"` (the repo/migration shape) but live prod has `ownerId`.

## S0 — data coverage

| source | first_day | last_day | rows_in_window |
| --- | --- | --- | --- |
| AIUsage (retained 90d) | 2026-10-28 | 2026-12-30 | 14,017 |
| DailyActive (activity, v0.16+) | 2026-11-07 | 2026-12-30 | 9,354 |
| Design (all owners incl. anonymous) | 2026-10-28 | 2026-12-30 | 23,598 |
| DesignEvent (collab edit ops) | 2026-10-28 | 2026-12-30 | 259,562 |
| DesignVersion (explicit saves) | 2026-11-01 | 2026-12-30 | **2** |
| TrafficStat (retained 90d, hits) | 2026-11-07 | 2026-12-30 | 5,857,969 |
| User (signups) | 2026-10-28 | 2026-12-30 | 876 |

Reading: production traffic starts **2026-10-28** (the dataset begins then; DAU/traffic series are
zero before it). `DailyActive`/`TrafficStat` only exist from 2026-11-07 (v0.16 observability).
DesignVersion has 2 rows in 90 days — the explicit-save / version history feature is effectively unused.

## S1 — engagement headline (as of 2026-12-30)

| metric | value |
| --- | --- |
| DAU (all actors) | 133 |
| DAU (signed-in) | 17 |
| avg DAU 7d (all / signed) | 125.6 / 17.4 |
| WAU 7d (all / signed) | 710 / 97 |
| MAU 30d (all / signed) | 4,471 / 531 |
| accounts total | 883 |
| signups last 7d | 69 |
| stickiness DAU/WAU (signed) | 17.5% |
| stickiness DAU/MAU (signed) | 3.2% |
| signed-in share of WAU | 13.7% |
| WAU-signed creating designs | 68.0% (66/97) |
| WAU-signed multi-day | 15.5% |

Peak day: 2026-11-28 (DAU 523, signups 48). The Dec trend is a slow decay from the late-Nov peak
(WAU all 2,236 on Nov 30 → 710 on Dec 30) with a stable ~10–30 signed-in DAU.

## S2 — signup retention (fully observed cohorts in window)

| day_n | cohort | session return (exact / on-or-after) | creator return (exact / on-or-after) |
| --- | --- | --- | --- |
| D1 | 866 | 6.9% / 18.6% | 5.0% / 14.0% |
| D7 | 807 | 1.9% / 9.7% | 1.5% / 6.9% |

D1 retention ≈ 18.6% (any session) / 14.0% (created a design again) — the creation habit retains
slightly less than the session habit, and both fall to single digits by D7.

## S4 — creation depth

- 662 accounts own ≥1 design; **47.9% own 2+ designs**; 14.7% create on 2+ different days.
- 876 window signups → 656 (74.9%) ever create a design.

## S5 — traffic anatomy (the polling tax)

| traffic_class | hits (90d) | share |
| --- | --- | --- |
| background_poll | 4,837,787 | **82.6%** |
| edit_sync | 424,497 | 7.3% |
| page_load_read | 318,193 | 5.4% |
| user_initiated | 221,234 | 3.8% |
| browser_automatic | 30,908 | 0.5% |
| asset_fetch | 21,600 | 0.4% |
| operator_console | 3,428 | 0.1% |

Top routes: `POST /api/collab/[designId]/presence` 2,953,532 hits (**50.4% of all API traffic**),
`GET /api/designs/[id]/comments` 1,570,576 (26.8%), `GET /api/collab/[designId]/stream` (SSE) 304,349.
Noise multiplier per editor open: **372 presence posts** and **197 comment polls** — presence and
comment polling (not SSE) carry ~77% of all API load. This is the single biggest infra finding of
the snapshot and matches the strategy memo's polling→push migration item.

## S6 — AI reliability (last 30d, by feature × provider)

| feature | provider | requests | success% (excl. unconfigured) | note |
| --- | --- | --- | --- | --- |
| video | VibesAI (instance) | 4,184 | **2.9%** | HTTP 200 with `failed` flag (4,039) — effectively broken |
| image-edit | VibesAI (instance) | 1,113 | **0.1%** | 982× HTTP 422 + 130× 502 |
| magic-layers | NVIDIA NIM (instance) | 404 | **0.0%** | every request HTTP 404 — endpoint/route mismatch |
| assistant | NVIDIA NIM | 422 | 100% | p50 8 ms |
| notes | NVIDIA NIM | 132 | 100% | p50 1.2 s |
| image | VibesAI | 36 | 88.9% | 4 timeouts |
| assistant | zai / Gemini / BYOK | 33 / 6 / 15 | 100% | — |
| translate | NVIDIA NIM | 8 | 100% | — |
| alt-text, vision_ground | NVIDIA NIM | 2 / 1 | 0% | 404 / other |

Video polling: 4,122 status-poll GETs vs 134 generation POSTs (≈30:1) — each poll also writes an
AIUsage row. The three broken lanes (video, image-edit, magic-layers, both origins) account for
**5,708 of 6,363 requests (89.7%)** in the last 30d, while every working lane (assistant/notes/
translate/image) is 100%-ish. Fixing or disabling the three broken lanes is the highest-leverage
AI reliability action.

## S7 — adoption & funnel

**BYOK:** 23/883 accounts (2.6%) have a BYOK provider; 5/97 signed WAU (5.2%); 21/876 window
signups added a key within 7d of signup. **API keys:** 103 accounts hold a live key, 139 keys
created in window, but only **6 accounts used one in-window** — key creation is a power-user
gesture that doesn't convert to API usage yet.

Feature adoption (of 97 signed WAU): media upload 21.6%, live API key 10.3%, BYOK 5.2%, brand kit
3.1%, AI agent run 2.1%, own template 2.1%, plugin install 0%, AI-generated design 0%.

Funnel (876 window signups): opened app 794 (90.6%) → created design 656 (74.9%) → edited 483
(55.1%) → used Canvix AI 36 (**4.1%**) → BYOK 22 → API key 104.

Design starts (23,598 in window): blank 76.5%, template 22.6%, resize 0.8%, duplicate 0.1%.

## Production state (captured same visit, all read-only)

- canvix.service healthy: auto-deploy (cron */5) is tracking `main`; running **8a37738**
  (v0.36.4, next-server 16.5.3, :3010 behind Caddy). `https://canvix.app` → 200.
  The earlier "unknown :3010 process" is **canvix.service itself**; `:3000` is a different,
  unrelated app on the same host (not proxied for canvix).
- RAM 11 Gi total / 1.3 Gi used / 10 Gi available; swap 97 Mi of 4 Gi used. Disk 68%.
- Top tables: Media 9,104 MB · Design 4,233 MB · DesignEvent 2,181 MB · Presence 43 MB
  (everything else < 14 MB). Presence carries 22,468 live rows for 43 MB of churn.
- canvix-pg up 8 weeks; legion-memory (chromadb 0.6.3) also running.

### Schema drift found (needs an owner decision — nothing was changed)

Live `PluginInstall` has columns `id, ownerId, anonKey, pluginId, version, manifest, enabled,
createdAt`, but the repo (migration 0006 + prisma/schema.prisma) defines `userId` (+ `updatedAt`,
no `anonKey`). The table has **0 rows** in prod. Any future plugin feature that queries through
the current Prisma client will fail against prod until the table is aligned (a one-time `ALTER
TABLE` migration, safe to do while the table is empty). The analytics run patched this one
reference locally (userId→ownerId) and reported it here instead of working around it silently.

## Caveats

- DAU/WAU/MAU "all actors" includes anonymous visitors; "signed" is session-based.
- `DailyActive` exists only from 2026-11-07 (v0.16+); before that only signup/design rows exist.
- The 90-day window matches the TrafficStat/AIUsage retention sweep; older rows don't exist.
- Numbers are aggregates at run time (2026-12-31 ~11:00 UTC); they will drift with usage.

*Raw psql output (102,909 bytes, PII-scanned) is retained outside the repo in the sprint working
files; re-run any time with `node scripts/analytics-cohorts.mjs --start 2026-10-02 --end 2026-12-31`
(or the psql bundle) — it is read-only and safe to repeat.*
