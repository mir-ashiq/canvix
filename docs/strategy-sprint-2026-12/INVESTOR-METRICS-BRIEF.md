# Canvix — Investor Metrics Brief (pre-seed readiness)

**Audience:** Vee / Vahid Fakhr (Evalyze) · **Scope:** the two pre-seed checkpoints — (1) WAU with D7/D30 cohorts that separate *repeat creators* from one-offs, (2) an open-core monetization narrative.
**Status:** every number below is **TO_RUN_ON_PROD** — nothing in this brief is a measured value. The SQL that produces each slot ships in `scripts/analytics-cohorts.sql` (read-only, aggregate-only) and has not yet been executed against production.

> Why no numbers: the sprint sandbox has no production database. Inventing values would be worse than an empty slot; the definitions, queries and hygiene rules below are what make the first real run trustworthy.

---

## 0. How the numbers are produced

| Item | Where |
|---|---|
| Query file (22 result sets, S0–S7) | `scripts/analytics-cohorts.sql` |
| Runner without psql (READ ONLY transaction) | `scripts/analytics-cohorts.mjs` |
| Window convention | `[start, end)` in UTC calendar days, **end exclusive**; WAU / MAU / AI-30d are measured back from `end` |
| Recommended window | `end` = day after the last complete UTC day, `start` = `end − 90` (the retention horizon of `TrafficStat` and `AIUsage`, `src/lib/admin/traffic.ts:47`, `src/lib/admin/logs.ts:17`) |

```bash
# psql — dedicated read-only role only (least-privilege grants are in the SQL header)
PGOPTIONS="-c default_transaction_read_only=on" \
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v start=2026-09-01 -v end=2026-12-01 \
  -f scripts/analytics-cohorts.sql

# or, where psql is not installed
DATABASE_URL=… node scripts/analytics-cohorts.mjs --start 2026-09-01 --end 2026-12-01
```

Run **S0 first** and paste its coverage table next to any metric you quote: it shows the first day each table has data (e.g. `DailyActive` only exists since the v0.16 admin console; `TrafficStat`/`AIUsage` are swept at 90 days), which is the honest framing for "since when".

---

## 1. Checkpoint 1 — WAU + D7/D30 cohorts proving repeat creators (not one-offs)

### 1.1 Definitions (what "active" and "creator" mean)

- **Active (session return)** — a `DailyActive` row for the account on that UTC day. Written when an account opens the dashboard (`src/app/api/designs/route.ts:83`), the editor (`src/app/api/designs/[id]/route.ts:43`) or the REST rail (`src/app/api/v1/designs/route.ts:47`, `src/app/api/v1/designs/[id]/route.ts:57`). Anonymous browsers are counted in the "all actors" variant only; the investor number is the **signed-in** variant (actor joins `User`).
- **Meaningful creator action (creator return)** — on a design the account owns: created a design (`Design.createdAt`), saved after creation (autosave, `Design.updatedAt` beyond a 60 s guard; debounce `src/components/editor/Editor.tsx:299`), saved a version (`DesignVersion.createdAt`), or edited in the editor (`DesignEvent` on an owned design — owner-only writes, `src/lib/auth/design-guard.ts:38`). **Export is not included** — see §4.
- **Cohort** — accounts whose signup (`User.createdAt`) falls on UTC day *C*. **D_n = share of the cohort with that activity on exactly C+n**; the "on-or-after" columns are the unbounded variant. Only cohorts with C+n < `end` are counted as observed (S2 excludes the rest from pooled figures).
- **Stickiness** — DAU/WAU and DAU/MAU on the same signed-in population (S1a daily series; S1b headline).

### 1.2 Metric sheet

| # | Metric | SQL | Value |
|---|---|---|---|
| 1.1 | Signed-in WAU (7 days to `end`) | S1b `wau_7d_signed` | TO_RUN_ON_PROD |
| 1.2 | Signed-in MAU (30 days) | S1b `mau_30d_signed` | TO_RUN_ON_PROD |
| 1.3 | Stickiness DAU/WAU (last day) and avg-DAU(7d)/WAU | S1b `stickiness_*` | TO_RUN_ON_PROD |
| 1.4 | Share of WAU that **created something** in the same 7 days ("creating WAU") | S1b `creating_share_of_wau_signed_pct` | TO_RUN_ON_PROD |
| 1.5 | Share of WAU active on ≥2 days in the week (habit, not a single open) | S1b `multi_day_share_of_wau_signed_pct` | TO_RUN_ON_PROD |
| 1.6 | Share of WAU that both creates and is multi-day | S1b `creating_multi_day_share_of_wau_signed_pct` | TO_RUN_ON_PROD |
| 1.7 | **D1 / D7 / D30 session-return retention** (pooled, fully observed cohorts) | S2c `session_d_pct` | TO_RUN_ON_PROD |
| 1.8 | **D1 / D7 / D30 creator-return retention** (pooled) | S2c `creator_d_pct` | TO_RUN_ON_PROD |
| 1.9 | D1 / D7 / D30 creator-return, unbounded ("came back on or after day n") | S2c `creator_on_or_after_pct` | TO_RUN_ON_PROD |
| 1.10 | Weekly cohort triangle (signup week × D1/D7/D30, both definitions) | S2b (weekly), S2a (daily) | TO_RUN_ON_PROD |
| 1.11 | Week-1 repeat-creator rate (≥2 creator days in first 7 days) by signup week | S3 `repeat_creator_w1_pct` | TO_RUN_ON_PROD |
| 1.12 | Month-1 repeat-creator rate (≥2 creator days in first 30 days) | S3 `repeat_creator_m1_pct` | TO_RUN_ON_PROD |
| 1.13 | Accounts with ≥2 designs created on ≥2 distinct days (all creators / window signups) | S4 rows A and B, `pct_2plus_designs_on_2plus_days` | TO_RUN_ON_PROD |
| 1.14 | Share of window signups who created anything (creator conversion) | S7e `pct_created_design`, S4 row C | TO_RUN_ON_PROD |

**How to read it to Vee:** the pair (1.7 vs 1.8) is the point — if creator-return tracks session-return, WAU is real editing, not dashboard opens. (1.5 × 1.4) is the "repeat creator" share of WAU; (1.11) is the same idea for new cohorts. Quote (1.10) as a triangle so trend direction is visible, and always next to S0's coverage dates.

**Known biases to disclose:** share-link *view-only* opens count as session-active (not creator-active); API-key reads count as active and cannot be split out; activity written fire-and-forget can be dropped on serverless runtimes (`src/lib/admin/traffic.ts:16-18`) — self-hosted Node is exact. Accounts that sign up after weeks of anonymous use enter the cohort at signup, so D1/D7 measure *post-signup* habit only.

---

## 2. Checkpoint 2 — Open-core narrative, with the evidence each claim needs

Canvix is MIT-licensed and self-hostable (free forever, no email/OAuth, `prisma/schema.prisma:30-33`); the managed offer monetizes hosting, AI, API access and support. The database can evidence the *demand side* of each layer from the hosted instance only.

| Layer | Claim to evidence | Metric | SQL | Value |
|---|---|---|---|---|
| **Free MIT editor** | People create, repeatedly | WAU, creator-return D7/D30, multi-day creators | §1 (1.1–1.14) | TO_RUN_ON_PROD |
| | Template ecosystem pulls starts | Design start types (template / duplicate / resize / blank) | S7f | TO_RUN_ON_PROD |
| **Managed cloud hosting** | Users want the server side (sync, versions, uploads, brand kits) rather than a local-only tool | Feature adoption among WAU: media library, saved templates, brand kits, plugins | S7d | TO_RUN_ON_PROD |
| | Collaboration is used | Designs with ≥1 edit event; accounts editing on ≥2 days | S4 `users_editing_on_2plus_days` | TO_RUN_ON_PROD |
| **Usage-based AI credits** | AI demand exists | AI requests 7d/30d by endpoint | S6a `requests` | TO_RUN_ON_PROD |
| | Demand currently *blocked* for lack of a key = credit upsell surface | `unconfigured` requests and share | S6a `unconfigured`, `unconfigured_pct` | TO_RUN_ON_PROD |
| | Reliability of the managed path is a selling point vs BYOK | success % excl. unconfigured, p50/p95 latency, instance vs BYOK 4xx, timeout/5xx | S6a, S6b | TO_RUN_ON_PROD |
| | Users already bring keys = willingness to pay for AI | BYOK accounts (% of all, % of WAU), BYOK within 7/30 days of signup, slot coverage | S7a, S7b | TO_RUN_ON_PROD |
| | AI features are used on real work | WAU using Canvix AI agent / AI-generated designs | S7d | TO_RUN_ON_PROD |
| **API access** | Programmatic use exists | Accounts with live API keys; keys created and used in window | S7c; adoption among WAU in S7d | TO_RUN_ON_PROD |
| | API traffic share | `/api/v1` hits and share of user-initiated traffic | S5a/S5b (`user_initiated`, filter `/api/v1`) | TO_RUN_ON_PROD |
| **Enterprise support / self-hosted** | Operator surface is real | Operator-console traffic and health-probe hits (self-ops signal on the hosted instance) | S5a `operator_console`, `infrastructure_probe` | TO_RUN_ON_PROD |

**What this database cannot show (source it elsewhere):** self-hosted install count, GitHub clones/Docker pulls, enterprise support intent. Those need the GitHub traffic API / Docker Hub / the funding inbox — flag for the lead, not derivable from Postgres.

---

## 3. Data-hygiene note (read before quoting any traffic or AI number)

1. **API hit counts are heavily inflated by background traffic.** `TrafficStat` counts every API request (`src/lib/observability.ts:174`). The editor generates, with zero user action: a presence heartbeat every 15 s plus cursor posts ≤ every 300 ms (`src/lib/collab/client.ts:102`, `:331`), a comments poll every 15 s (`src/hooks/use-comments.ts:76`), one SSE connect per open design (`src/lib/collab/client.ts:153`), and a 3 s video-status poll (`src/components/editor/panels/AIVideoCard.tsx:9-10`). Editing adds machine-paced writes: collab op flush every 400 ms (`src/lib/collab/client.ts:99`) and a 1.6 s debounced autosave (`src/components/editor/Editor.tsx:299`). S5 classifies hits into `background_poll`, `edit_sync`, `page_load_read`, `asset_fetch`, `operator_console`, `infrastructure_probe`, `browser_automatic`, `user_initiated`; **quote "user-initiated" (S5a/S5c) and the background share**, never the raw total. S5d gives the intuitive multiplier (presence posts per editor open).
2. **`TrafficStat` is API-only** — page loads are not counted, so it is not a page-view metric. `CANVIX_TRAFFIC=0` opts an instance out entirely.
3. **90-day retention** on `TrafficStat` and `AIUsage`; `DailyActive`, `Design`, `DesignEvent` are never swept. Wider windows silently truncate (S0 shows it).
4. **Attribution rules used:** `DesignEvent.actorId` is a browser participant id, not a user (`src/lib/collab/identity.ts:32-34`) — events are attributed through design ownership, which is sound because owned designs accept ops from the owner only (`src/lib/auth/design-guard.ts:38`). `Design.updatedAt` also moves on adopt/move, so the "saved after creation" signal carries a small over-count for adopted anonymous designs.
5. **AIUsage caveats:** no user id (request-level only); the `video` feature mixes generation POSTs with status polls (S6c sizes it); `POST /api/ai/agent/vision` writes no usage row; the feature-disabled/CSRF/rate-limit guard exits (`src/lib/ai/provider.ts:741-758`) are not logged in `AIUsage` — cross-check `/api/ai/*` status codes in S5. For BYOK requests `AIUsage.provider` holds the *user's own label* (`src/lib/ai/byok.ts:161`, `src/lib/ai/provider.ts:783`); the SQL groups those rows as `byok` and never prints the label.
6. **Privacy posture of the queries:** counts, distinct counts, date truncs and percentiles only. No username, password hash, session/API token, stored key, user label, design content, prompt, actor id or per-user row is selected. Run them with the column-level read-only role in the SQL header, never with the owner role.

---

## 4. Known measurement gaps and recommended follow-ups (not implemented here)

| Gap | Impact | Suggested fix (owner: lead / product) |
|---|---|---|
| Exports (PNG/SVG/PDF/PPTX/GIF/video) run fully client-side (`src/lib/pdf-export.ts:43`, `src/lib/svg-export.ts:863`, `src/lib/pptx-export.ts:178`, `src/lib/gif-export.ts:81`) — no server trace | The creator→export funnel step in §2 cannot be computed | Fire an aggregate `POST /api/events/export` (format only, no ids) or a per-day counter table; then add the step to S7e |
| `AIUsage` has no user reference | AI usage cannot enter per-user funnels or cohort retention | Add a nullable `userKey` (sha256 of user id with a server pepper) to `AIUsage`; keep aggregates only in analytics |
| `POST /api/ai/agent/vision` records no usage row | Vision critique volume invisible | Call `recordUsage` in that route like the others |
| `DailyActive` cannot separate programmatic (API-key) activity | WAU may include integrations | Record the surface (`dashboard` / `editor` / `v1`) alongside `actor` |
| Video status polls write `AIUsage` rows | Inflates `video` request counts and success rates | Record usage only on generation and terminal poll outcomes |

---

## 5. Verification status of the query pack

- Identifiers cross-checked against `prisma/migrations/*/migration.sql`: 22 tables, 454 alias-qualified column references and 685 identifier references resolve; no secret/content column is referenced. The schema has **no `@@map`/`@map`** — tables are PascalCase (`"User"`, `"DesignEvent"`, `"DailyActive"`) and columns camelCase, and the SQL quotes them exactly as the migrations do.
- `node --check scripts/analytics-cohorts.mjs` passes; `--dry-run` splits the file into 45 statements (1 `SET`, 22 section banners, 22 result sets) with both date variables substituted; argument validation, read-only transaction path and `ROLLBACK`-only exit are in place.
- **Not executed against PostgreSQL in this sandbox** (no server). The first production run should be done by the lead on a read-only role with `end` = yesterday+1, S0 inspected, and any planner slowness addressed by narrowing `start` — S2–S4 scan `DesignEvent`/`DesignVersion`.
