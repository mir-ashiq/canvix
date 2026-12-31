-- ─────────────────────────────────────────────────────────────────────────────
-- Canvix · analytics-cohorts.sql · READ-ONLY PostgreSQL analytics for the
-- 2026-12 strategy sprint (Agent 2: WAU, signup cohorts, clean traffic, AI
-- reliability, BYOK / funnel). Target: v0.36.4 schema (prisma/schema.prisma,
-- migrations 0001–0016).
--
-- WHAT THIS IS
--   A sequence of independent aggregate SELECT statements. Every result is a
--   COUNT / DISTINCT COUNT / DATE_TRUNC / percentile. No email, username,
--   password hash, session token, API key, user-authored label, design
--   content, prompt, actor id or per-user row is ever selected or printed.
--   User ids are joined on internally and only ever counted.
--
-- HOW TO RUN (preferred: psql on a replica / off-peak, with a READ-ONLY role)
--
--   PGOPTIONS="-c default_transaction_read_only=on" \
--   psql "$DATABASE_URL" \
--     -v ON_ERROR_STOP=1 \
--     -v start=2026-09-01 \
--     -v end=2026-12-01 \
--     -f scripts/analytics-cohorts.sql
--
--   · start / end are UTC calendar dates (YYYY-MM-DD). The window is
--     [start, end) — end is EXCLUSIVE, so end = "today" includes yesterday
--     and nothing of today. WAU/MAU/AI-30d are always measured back from
--     `end`, so pick end = the day after the last complete UTC day.
--   · A 90-day window (end − 90) matches the retention of TrafficStat and
--     AIUsage (both are swept after 90 days — src/lib/admin/traffic.ts:47,
--     src/lib/admin/logs.ts:17). Wider windows are fine for S1–S4/S7 (those
--   tables are never swept) but S5/S6 simply have no older rows (S0 shows
--     the real coverage).
--   · Without psql:  node scripts/analytics-cohorts.mjs --start 2026-09-01 --end 2026-12-01
--     (same file, same parameters; the wrapper opens a READ ONLY transaction).
--
-- EXPECTED RUNTIME
--   Seconds on a small instance; the DesignEvent / DesignVersion scans in
--   S2–S4 dominate — expect tens of seconds to a few minutes once
--   DesignEvent reaches millions of rows. Each statement is independent, so
--   you can run sections separately (wrap the CTE + statement). Run on a
--   replica or off-peak; the wrapper sets statement_timeout = 15 min.
--
-- ⚠ NEVER run this against production with a superuser, table owner or any
--   role that can write. Use a dedicated read-only role. Least-privilege
--   grants (column-level — the analytics never needs secrets or content):
--
--   CREATE ROLE canvix_analytics_ro LOGIN PASSWORD '…';
--   GRANT CONNECT ON DATABASE canvix TO canvix_analytics_ro;
--   GRANT USAGE ON SCHEMA public TO canvix_analytics_ro;
--   GRANT SELECT ON "DailyActive", "TrafficStat" TO canvix_analytics_ro;
--   GRANT SELECT ("id", "createdAt") ON "User" TO canvix_analytics_ro;
--   GRANT SELECT ("id", "ownerId", "createdAt", "updatedAt", "source", "deletedAt") ON "Design" TO canvix_analytics_ro;
--   GRANT SELECT ("designId", "createdAt") ON "DesignEvent" TO canvix_analytics_ro;
--   GRANT SELECT ("designId", "createdAt") ON "DesignVersion" TO canvix_analytics_ro;
--   GRANT SELECT ("feature", "provider", "ok", "status", "durationMs", "createdAt") ON "AIUsage" TO canvix_analytics_ro;
--   GRANT SELECT ("userId", "label", "slots", "createdAt") ON "UserAIProvider" TO canvix_analytics_ro;
--   GRANT SELECT ("userId", "createdAt", "lastUsedAt", "expiresAt", "revokedAt") ON "ApiKey" TO canvix_analytics_ro;
--   GRANT SELECT ("ownerId", "createdAt") ON "Media", "UserTemplate" TO canvix_analytics_ro;
--   GRANT SELECT ("ownerId", "createdAt", "updatedAt") ON "BrandKitRecord" TO canvix_analytics_ro;
--   GRANT SELECT ("userId", "createdAt") ON "PluginInstall" TO canvix_analytics_ro;
--   GRANT SELECT ("designId", "createdAt") ON "DesignAgentRun", "DesignProvenance" TO canvix_analytics_ro;
--
-- NAMING NOTE
--   The schema has no @@map / @map: tables are the PascalCase model names
--   ("User", "DesignEvent", "DailyActive"…) and columns camelCase
--   ("createdAt"), so every identifier below is double-quoted exactly as
--   Prisma migration SQL writes it (prisma/migrations/*/migration.sql).
--   All TIMESTAMP(3) columns are stored in UTC by Prisma; "day" columns are
--   UTC midnight (src/lib/admin/traffic.ts:29-31).
--
-- SECTIONS
--   S0  Window + data coverage (what the rest of the file can actually see)
--   S1  DAU / WAU / MAU + stickiness (DailyActive) — daily series + headline
--   S2  Signup cohorts: D1 / D7 / D30 retention, session-return AND creator-return
--   S3  Repeat creators vs one-offs: week-1 / month-1 creator days by signup week
--   S4  Accounts creating ≥2 designs across ≥2 distinct days
--   S5  Clean API traffic split (TrafficStat): user-initiated vs background
--   S6  AI reliability, last 7d / 30d (AIUsage): success / unconfigured /
--       BYOK 4xx / timeout-5xx by endpoint × provider origin
--   S7  BYOK adoption, API-key adoption, feature adoption, signup → creator
--       → AI funnel, design start types
-- ─────────────────────────────────────────────────────────────────────────────

-- Deterministic session timezone (date arithmetic on UTC timestamps never
-- depends on it, but keep the session explicit). Harmless in the wrapper.
SET TIME ZONE 'UTC';

SELECT '=== S0: window + data coverage (UTC, end-exclusive) ===' AS section;

SELECT
  :'start'::date                          AS window_start_utc,
  :'end'::date                            AS window_end_exclusive_utc,
  (:'end'::date - :'start'::date)         AS window_days;

-- Which tables actually have rows in the window. A first_day later than
-- `start` means the metric for that table is truncated (DailyActive exists
-- only since the v0.16 admin console; TrafficStat/AIUsage are swept at 90d).
SELECT 'DailyActive (activity, v0.16+)'::text      AS source,
       MIN("day")::date                            AS first_day,
       MAX("day")::date                            AS last_day,
       COUNT("actor")                              AS rows_in_window
FROM "DailyActive"
WHERE "day" >= :'start'::date AND "day" < :'end'::date
UNION ALL
SELECT 'User (signups)', MIN("createdAt")::date, MAX("createdAt")::date, COUNT("id")
FROM "User"
WHERE "createdAt" >= :'start'::date AND "createdAt" < :'end'::date
UNION ALL
SELECT 'Design (all owners incl. anonymous)', MIN("createdAt")::date, MAX("createdAt")::date, COUNT("id")
FROM "Design"
WHERE "createdAt" >= :'start'::date AND "createdAt" < :'end'::date
UNION ALL
SELECT 'DesignEvent (collab edit ops)', MIN("createdAt")::date, MAX("createdAt")::date, COUNT("designId")
FROM "DesignEvent"
WHERE "createdAt" >= :'start'::date AND "createdAt" < :'end'::date
UNION ALL
SELECT 'DesignVersion (explicit saves)', MIN("createdAt")::date, MAX("createdAt")::date, COUNT("designId")
FROM "DesignVersion"
WHERE "createdAt" >= :'start'::date AND "createdAt" < :'end'::date
UNION ALL
SELECT 'AIUsage (retained 90d)', MIN("createdAt")::date, MAX("createdAt")::date, COUNT("id")
FROM "AIUsage"
WHERE "createdAt" >= :'start'::date AND "createdAt" < :'end'::date
UNION ALL
SELECT 'TrafficStat (retained 90d, hits)', MIN("day")::date, MAX("day")::date, SUM("hits")
FROM "TrafficStat"
WHERE "day" >= :'start'::date AND "day" < :'end'::date
ORDER BY 1;

-- ─────────────────────────────────────────────────────────────────────────────
-- S1 · DAU / WAU / MAU + stickiness
--
-- Source: "DailyActive" — one row per (UTC day, actor), written from exactly
-- four surfaces: GET /api/designs (dashboard, src/app/api/designs/route.ts:83),
-- GET /api/designs/[id] (editor open, src/app/api/designs/[id]/route.ts:43),
-- GET /api/v1/designs and /api/v1/designs/[id] (REST rail,
-- src/app/api/v1/designs/route.ts:47, src/app/api/v1/designs/[id]/route.ts:57).
-- actor = userId for accounts, otherwise the sha256 of the anon cookie
-- (src/lib/auth/anon.ts:31-33). "signed-in" = the actor joins "User"."id".
--
-- Definitions: DAU(day) = distinct actors that day. WAU(day) = distinct actors
-- with ≥1 active day in [day−6, day]. MAU(day) = [day−29, day]. Stickiness =
-- DAU/WAU and DAU/MAU. "creating WAU" = signed-in WAU members with ≥1
-- meaningful creator action in the same 7 days (creator_days below).
--
-- Caveats: (1) view-only share-link opens count as active (editor open);
-- (2) API-key (programmatic) reads count as active and cannot be separated;
-- (3) fire-and-forget writes can be dropped on serverless runtimes
-- (src/lib/admin/traffic.ts:16-18) — self-hosted Node is exact.
-- ─────────────────────────────────────────────────────────────────────────────

SELECT '=== S1a: DAU / WAU / MAU daily series (UTC) ===' AS section;

WITH creator_days AS MATERIALIZED (
  -- One row per (owner, UTC day) with a meaningful creator action on a design
  -- the account owns. Export is client-side (src/lib/pdf-export.ts,
  -- svg-export.ts, pptx-export.ts, gif-export.ts, video-export.ts) and leaves
  -- no server trace, so it cannot be a step here — see the brief's gaps list.
  --  · created    Design.createdAt (POST /api/designs, ownerId set when signed in)
  --  · autosaved  Design.updatedAt  — bumped by every save (1.6 s debounce,
  --              src/components/editor/Editor.tsx:299); the 60 s guard excludes
  --              the creation write itself. Also bumped by adopt/move — see brief.
  --  · versioned  DesignVersion.createdAt (explicit "save version",
  --              src/app/api/designs/[id]/versions/route.ts:45)
  --  · edited     DesignEvent.createdAt — collab ops on an OWNED design are
  --              owner-only (src/lib/auth/design-guard.ts:38), so these are the
  --              owner's edits. DesignEvent.actorId is a browser participant
  --              id, NOT a userId (src/lib/collab/identity.ts:32-34), hence
  --              attribution through Design.ownerId.
  SELECT d."ownerId" AS user_id, d."createdAt"::date AS day
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."createdAt" >= :'start'::date - 6 AND d."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", d."updatedAt"::date
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."updatedAt" > d."createdAt" + interval '60 seconds'
    AND d."updatedAt" >= :'start'::date - 6 AND d."updatedAt" < :'end'::date
  UNION
  SELECT d."ownerId", v."createdAt"::date
  FROM "DesignVersion" v
  JOIN "Design" d ON d."id" = v."designId"
  WHERE d."ownerId" IS NOT NULL
    AND v."createdAt" >= :'start'::date - 6 AND v."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", e."createdAt"::date
  FROM "DesignEvent" e
  JOIN "Design" d ON d."id" = e."designId"
  WHERE d."ownerId" IS NOT NULL
    AND e."createdAt" >= :'start'::date - 6 AND e."createdAt" < :'end'::date
)
SELECT
  g.d::date                                                                  AS day,
  a.dau_all,
  a.dau_signed,
  w.wau_all,
  w.wau_signed,
  w.wau_signed_creating,
  m.mau_all,
  m.mau_signed,
  ROUND(100.0 * a.dau_all    / NULLIF(w.wau_all, 0), 1)                     AS dau_over_wau_pct,
  ROUND(100.0 * a.dau_signed / NULLIF(w.wau_signed, 0), 1)                   AS dau_over_wau_signed_pct,
  ROUND(100.0 * a.dau_all    / NULLIF(m.mau_all, 0), 1)                      AS dau_over_mau_pct,
  ROUND(100.0 * w.wau_signed_creating / NULLIF(w.wau_signed, 0), 1)          AS creating_share_of_wau_signed_pct,
  s.signups
FROM generate_series(:'start'::date, :'end'::date - 1, interval '1 day') AS g(d)
LEFT JOIN LATERAL (
  SELECT COUNT(DISTINCT da."actor") AS dau_all,
         COUNT(DISTINCT u."id")     AS dau_signed
  FROM "DailyActive" da
  LEFT JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" = g.d::date
) a ON true
LEFT JOIN LATERAL (
  SELECT COUNT(DISTINCT da."actor") AS wau_all,
         COUNT(DISTINCT u."id")     AS wau_signed,
         COUNT(DISTINCT u."id") FILTER (
           WHERE u."id" IN (
             SELECT cd.user_id FROM creator_days cd
             WHERE cd.day BETWEEN g.d::date - 6 AND g.d::date)
         )                         AS wau_signed_creating
  FROM "DailyActive" da
  LEFT JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" BETWEEN g.d::date - 6 AND g.d::date
) w ON true
LEFT JOIN LATERAL (
  SELECT COUNT(DISTINCT da."actor") AS mau_all,
         COUNT(DISTINCT u."id")     AS mau_signed
  FROM "DailyActive" da
  LEFT JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" BETWEEN g.d::date - 29 AND g.d::date
) m ON true
LEFT JOIN LATERAL (
  SELECT COUNT("id") AS signups
  FROM "User" x
  WHERE x."createdAt" >= g.d::date AND x."createdAt" < g.d::date + 1
) s ON true
ORDER BY day;

SELECT '=== S1b: headline — DAU / WAU / MAU + stickiness as of end-1 ===' AS section;

WITH creator_days AS MATERIALIZED (
  SELECT d."ownerId" AS user_id, d."createdAt"::date AS day
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."createdAt" >= :'end'::date - 7 AND d."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", d."updatedAt"::date
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."updatedAt" > d."createdAt" + interval '60 seconds'
    AND d."updatedAt" >= :'end'::date - 7 AND d."updatedAt" < :'end'::date
  UNION
  SELECT d."ownerId", v."createdAt"::date
  FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
  WHERE d."ownerId" IS NOT NULL
    AND v."createdAt" >= :'end'::date - 7 AND v."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", e."createdAt"::date
  FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
  WHERE d."ownerId" IS NOT NULL
    AND e."createdAt" >= :'end'::date - 7 AND e."createdAt" < :'end'::date
),
wau7 AS MATERIALIZED (
  -- signed-in WAU members with their number of active days inside the 7-day window
  SELECT u."id" AS user_id, COUNT(DISTINCT da."day") AS active_days
  FROM "DailyActive" da
  JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" >= :'end'::date - 7 AND da."day" < :'end'::date
  GROUP BY u."id"
),
headline AS (
  SELECT
    (SELECT COUNT(DISTINCT da."actor") FROM "DailyActive" da
      WHERE da."day" = :'end'::date - 1)                                     AS dau_last_day_all,
    (SELECT COUNT(DISTINCT u."id") FROM "DailyActive" da JOIN "User" u ON u."id" = da."actor"
      WHERE da."day" = :'end'::date - 1)                                     AS dau_last_day_signed,
    (SELECT ROUND(COUNT("actor") / 7.0, 1) FROM "DailyActive"
      WHERE "day" >= :'end'::date - 7 AND "day" < :'end'::date)              AS avg_dau_7d_all,
    (SELECT ROUND(COUNT(u."id") / 7.0, 1) FROM "DailyActive" da JOIN "User" u ON u."id" = da."actor"
      WHERE da."day" >= :'end'::date - 7 AND da."day" < :'end'::date)        AS avg_dau_7d_signed,
    (SELECT COUNT(DISTINCT da."actor") FROM "DailyActive" da
      WHERE "day" >= :'end'::date - 7 AND "day" < :'end'::date)              AS wau_7d_all,
    (SELECT COUNT(*) FROM wau7)                                               AS wau_7d_signed,
    (SELECT COUNT(DISTINCT da."actor") FROM "DailyActive" da
      WHERE "day" >= :'end'::date - 30 AND "day" < :'end'::date)             AS mau_30d_all,
    (SELECT COUNT(DISTINCT u."id") FROM "DailyActive" da JOIN "User" u ON u."id" = da."actor"
      WHERE da."day" >= :'end'::date - 30 AND da."day" < :'end'::date)       AS mau_30d_signed,
    (SELECT COUNT(*) FROM wau7 WHERE active_days >= 2)                        AS wau_7d_signed_multi_day,
    (SELECT COUNT(*) FROM wau7 w
      WHERE EXISTS (SELECT 1 FROM creator_days cd
                    WHERE cd.user_id = w.user_id))                           AS wau_7d_signed_creating,
    (SELECT COUNT(*) FROM wau7 w
      WHERE EXISTS (SELECT 1 FROM creator_days cd
                    WHERE cd.user_id = w.user_id)
        AND active_days >= 2)                                                 AS wau_7d_signed_creating_multi_day,
    (SELECT COUNT("id") FROM "User"
      WHERE "createdAt" >= :'end'::date - 7 AND "createdAt" < :'end'::date)   AS signups_7d,
    (SELECT COUNT("id") FROM "User")                                          AS accounts_total
)
SELECT
  *,
  ROUND(100.0 * dau_last_day_signed / NULLIF(wau_7d_signed, 0), 1)            AS stickiness_dau_over_wau_signed_pct,
  ROUND(100.0 * avg_dau_7d_signed   / NULLIF(wau_7d_signed, 0), 1)            AS stickiness_avg7d_dau_over_wau_signed_pct,
  ROUND(100.0 * dau_last_day_signed / NULLIF(mau_30d_signed, 0), 1)           AS stickiness_dau_over_mau_signed_pct,
  ROUND(100.0 * dau_last_day_all    / NULLIF(wau_7d_all, 0), 1)               AS stickiness_dau_over_wau_all_actors_pct,
  ROUND(100.0 * wau_7d_signed       / NULLIF(wau_7d_all, 0), 1)               AS signed_in_share_of_wau_pct,
  ROUND(100.0 * wau_7d_signed_multi_day      / NULLIF(wau_7d_signed, 0), 1)   AS multi_day_share_of_wau_signed_pct,
  ROUND(100.0 * wau_7d_signed_creating       / NULLIF(wau_7d_signed, 0), 1)   AS creating_share_of_wau_signed_pct,
  ROUND(100.0 * wau_7d_signed_creating_multi_day / NULLIF(wau_7d_signed, 0), 1) AS creating_multi_day_share_of_wau_signed_pct
FROM headline;

-- ─────────────────────────────────────────────────────────────────────────────
-- S2 · Signup cohorts: D1 / D7 / D30 retention
--
-- Cohort = accounts whose User.createdAt falls on UTC day C (within window).
-- For each offset n ∈ {1, 7, 30}:
--   session_return (exact day)   — DailyActive row for the account on C+n
--   creator_return (exact day)   — ≥1 meaningful creator action on C+n
--   *_on_or_after                — ≥1 such day in [C+n, end)  (unbounded variant)
-- Retention % = returners / cohort_size. Only cohorts with C+n < end are
-- fully observed (column fully_observed) — the pooled headline in S2c uses
-- only those. Anonymous use before signup is invisible here by construction
-- (no account yet); adopt-all claims earlier anonymous designs but those carry
-- pre-signup timestamps, so they never land on C+n (n ≥ 1).
-- ─────────────────────────────────────────────────────────────────────────────

SELECT '=== S2a: cohort triangle per signup day (exact-day and on-or-after, session and creator) ===' AS section;

WITH cohorts AS MATERIALIZED (
  SELECT u."id" AS user_id, u."createdAt"::date AS cohort_day
  FROM "User" u
  WHERE u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date
),
session_days AS MATERIALIZED (
  SELECT DISTINCT da."actor" AS user_id, da."day"::date AS day
  FROM "DailyActive" da
  JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" >= :'start'::date AND da."day" < :'end'::date
),
creator_days AS MATERIALIZED (
  SELECT d."ownerId" AS user_id, d."createdAt"::date AS day
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."createdAt" >= :'start'::date AND d."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", d."updatedAt"::date
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."updatedAt" > d."createdAt" + interval '60 seconds'
    AND d."updatedAt" >= :'start'::date AND d."updatedAt" < :'end'::date
  UNION
  SELECT d."ownerId", v."createdAt"::date
  FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
  WHERE d."ownerId" IS NOT NULL
    AND v."createdAt" >= :'start'::date AND v."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", e."createdAt"::date
  FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
  WHERE d."ownerId" IS NOT NULL
    AND e."createdAt" >= :'start'::date AND e."createdAt" < :'end'::date
),
offsets(n) AS (VALUES (1), (7), (30)),
per_user AS MATERIALIZED (
  SELECT
    c.cohort_day,
    o.n,
    EXISTS (SELECT 1 FROM session_days s
            WHERE s.user_id = c.user_id AND s.day = c.cohort_day + o.n)       AS s_exact,
    EXISTS (SELECT 1 FROM creator_days cr
            WHERE cr.user_id = c.user_id AND cr.day = c.cohort_day + o.n)     AS c_exact,
    EXISTS (SELECT 1 FROM session_days s
            WHERE s.user_id = c.user_id AND s.day >= c.cohort_day + o.n
              AND s.day < :'end'::date)                                       AS s_after,
    EXISTS (SELECT 1 FROM creator_days cr
            WHERE cr.user_id = c.user_id AND cr.day >= c.cohort_day + o.n
              AND cr.day < :'end'::date)                                      AS c_after
  FROM cohorts c
  CROSS JOIN offsets o
)
SELECT
  cohort_day,
  n                                                               AS day_n,
  (cohort_day + n) < :'end'::date                                 AS fully_observed,
  COUNT(*)                                                        AS cohort_size,
  COUNT(*) FILTER (WHERE s_exact)                                 AS session_return_exact_day,
  COUNT(*) FILTER (WHERE c_exact)                                 AS creator_return_exact_day,
  COUNT(*) FILTER (WHERE s_after)                                 AS session_return_on_or_after,
  COUNT(*) FILTER (WHERE c_after)                                 AS creator_return_on_or_after,
  ROUND(100.0 * COUNT(*) FILTER (WHERE s_exact) / NULLIF(COUNT(*), 0), 1)   AS session_d_pct,
  ROUND(100.0 * COUNT(*) FILTER (WHERE c_exact) / NULLIF(COUNT(*), 0), 1)   AS creator_d_pct,
  ROUND(100.0 * COUNT(*) FILTER (WHERE s_after) / NULLIF(COUNT(*), 0), 1)   AS session_on_or_after_pct,
  ROUND(100.0 * COUNT(*) FILTER (WHERE c_after) / NULLIF(COUNT(*), 0), 1)   AS creator_on_or_after_pct
FROM per_user
GROUP BY cohort_day, n
ORDER BY cohort_day, n;

SELECT '=== S2b: cohorts pooled by signup week (ISO, Monday start; fully observed only) ===' AS section;

WITH cohorts AS MATERIALIZED (
  SELECT u."id" AS user_id, u."createdAt"::date AS cohort_day
  FROM "User" u
  WHERE u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date
),
session_days AS MATERIALIZED (
  SELECT DISTINCT da."actor" AS user_id, da."day"::date AS day
  FROM "DailyActive" da
  JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" >= :'start'::date AND da."day" < :'end'::date
),
creator_days AS MATERIALIZED (
  SELECT d."ownerId" AS user_id, d."createdAt"::date AS day
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."createdAt" >= :'start'::date AND d."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", d."updatedAt"::date
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."updatedAt" > d."createdAt" + interval '60 seconds'
    AND d."updatedAt" >= :'start'::date AND d."updatedAt" < :'end'::date
  UNION
  SELECT d."ownerId", v."createdAt"::date
  FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
  WHERE d."ownerId" IS NOT NULL
    AND v."createdAt" >= :'start'::date AND v."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", e."createdAt"::date
  FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
  WHERE d."ownerId" IS NOT NULL
    AND e."createdAt" >= :'start'::date AND e."createdAt" < :'end'::date
),
offsets(n) AS (VALUES (1), (7), (30)),
per_user AS MATERIALIZED (
  SELECT c.cohort_day, o.n, c.user_id,
    EXISTS (SELECT 1 FROM session_days s
            WHERE s.user_id = c.user_id AND s.day = c.cohort_day + o.n)   AS s_exact,
    EXISTS (SELECT 1 FROM creator_days cr
            WHERE cr.user_id = c.user_id AND cr.day = c.cohort_day + o.n) AS c_exact
  FROM cohorts c CROSS JOIN offsets o
)
SELECT
  date_trunc('week', cohort_day)::date                              AS signup_week,
  n                                                                 AS day_n,
  COUNT(*)                                                          AS cohort_size,
  COUNT(*) FILTER (WHERE s_exact)                                   AS session_returners,
  ROUND(100.0 * COUNT(*) FILTER (WHERE s_exact) / NULLIF(COUNT(*), 0), 1)  AS session_d_pct,
  COUNT(*) FILTER (WHERE c_exact)                                   AS creator_returners,
  ROUND(100.0 * COUNT(*) FILTER (WHERE c_exact) / NULLIF(COUNT(*), 0), 1)  AS creator_d_pct
FROM per_user
WHERE (cohort_day + n) < :'end'::date
GROUP BY 1, 2
ORDER BY 1, 2;

SELECT '=== S2c: headline — pooled D1 / D7 / D30 across fully observed signup cohorts in window ===' AS section;

WITH cohorts AS MATERIALIZED (
  SELECT u."id" AS user_id, u."createdAt"::date AS cohort_day
  FROM "User" u
  WHERE u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date
),
session_days AS MATERIALIZED (
  SELECT DISTINCT da."actor" AS user_id, da."day"::date AS day
  FROM "DailyActive" da
  JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" >= :'start'::date AND da."day" < :'end'::date
),
creator_days AS MATERIALIZED (
  SELECT d."ownerId" AS user_id, d."createdAt"::date AS day
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."createdAt" >= :'start'::date AND d."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", d."updatedAt"::date
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."updatedAt" > d."createdAt" + interval '60 seconds'
    AND d."updatedAt" >= :'start'::date AND d."updatedAt" < :'end'::date
  UNION
  SELECT d."ownerId", v."createdAt"::date
  FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
  WHERE d."ownerId" IS NOT NULL
    AND v."createdAt" >= :'start'::date AND v."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", e."createdAt"::date
  FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
  WHERE d."ownerId" IS NOT NULL
    AND e."createdAt" >= :'start'::date AND e."createdAt" < :'end'::date
),
offsets(n) AS (VALUES (1), (7), (30)),
per_user AS MATERIALIZED (
  SELECT c.cohort_day, o.n, c.user_id,
    EXISTS (SELECT 1 FROM session_days s
            WHERE s.user_id = c.user_id AND s.day = c.cohort_day + o.n)   AS s_exact,
    EXISTS (SELECT 1 FROM creator_days cr
            WHERE cr.user_id = c.user_id AND cr.day = c.cohort_day + o.n) AS c_exact,
    EXISTS (SELECT 1 FROM session_days s
            WHERE s.user_id = c.user_id AND s.day >= c.cohort_day + o.n
              AND s.day < :'end'::date)                                   AS s_after,
    EXISTS (SELECT 1 FROM creator_days cr
            WHERE cr.user_id = c.user_id AND cr.day >= c.cohort_day + o.n
              AND cr.day < :'end'::date)                                  AS c_after
  FROM cohorts c CROSS JOIN offsets o
)
SELECT
  n                                                                        AS day_n,
  COUNT(*)                                                                 AS cohort_size_fully_observed,
  COUNT(*) FILTER (WHERE s_exact)                                          AS session_return_exact_day,
  ROUND(100.0 * COUNT(*) FILTER (WHERE s_exact) / NULLIF(COUNT(*), 0), 1)  AS session_d_pct,
  COUNT(*) FILTER (WHERE c_exact)                                          AS creator_return_exact_day,
  ROUND(100.0 * COUNT(*) FILTER (WHERE c_exact) / NULLIF(COUNT(*), 0), 1)  AS creator_d_pct,
  COUNT(*) FILTER (WHERE s_after)                                          AS session_return_on_or_after,
  ROUND(100.0 * COUNT(*) FILTER (WHERE s_after) / NULLIF(COUNT(*), 0), 1)  AS session_on_or_after_pct,
  COUNT(*) FILTER (WHERE c_after)                                          AS creator_return_on_or_after,
  ROUND(100.0 * COUNT(*) FILTER (WHERE c_after) / NULLIF(COUNT(*), 0), 1)  AS creator_on_or_after_pct
FROM per_user
WHERE (cohort_day + n) < :'end'::date
GROUP BY n
ORDER BY n;

-- ─────────────────────────────────────────────────────────────────────────────
-- S3 · Repeat creators vs one-offs (the "are signups becoming habitual
-- creators?" question). Per signup cohort: number of DISTINCT UTC days with a
-- meaningful creator action inside the first 7 days [C, C+7) and first 30
-- days [C, C+30). "repeat" = ≥2 such days. Weeks whose window is not fully
-- inside [start, end) are excluded from both numerator and denominator.
-- ─────────────────────────────────────────────────────────────────────────────

SELECT '=== S3: week-1 / month-1 repeat-creator rate by signup week (ALL WEEKS = pooled) ===' AS section;

WITH cohorts AS MATERIALIZED (
  SELECT u."id" AS user_id, u."createdAt"::date AS cohort_day
  FROM "User" u
  WHERE u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date
),
creator_days AS MATERIALIZED (
  SELECT d."ownerId" AS user_id, d."createdAt"::date AS day
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."createdAt" >= :'start'::date AND d."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", d."updatedAt"::date
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
    AND d."updatedAt" > d."createdAt" + interval '60 seconds'
    AND d."updatedAt" >= :'start'::date AND d."updatedAt" < :'end'::date
  UNION
  SELECT d."ownerId", v."createdAt"::date
  FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
  WHERE d."ownerId" IS NOT NULL
    AND v."createdAt" >= :'start'::date AND v."createdAt" < :'end'::date
  UNION
  SELECT d."ownerId", e."createdAt"::date
  FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
  WHERE d."ownerId" IS NOT NULL
    AND e."createdAt" >= :'start'::date AND e."createdAt" < :'end'::date
),
per_user AS MATERIALIZED (
  SELECT c.cohort_day, c.user_id,
    (SELECT COUNT(DISTINCT cd.day) FROM creator_days cd
      WHERE cd.user_id = c.user_id
        AND cd.day >= c.cohort_day AND cd.day < c.cohort_day + 7)        AS creator_days_w1,
    (SELECT COUNT(DISTINCT cd.day) FROM creator_days cd
      WHERE cd.user_id = c.user_id
        AND cd.day >= c.cohort_day AND cd.day < c.cohort_day + 30)       AS creator_days_m1,
    (SELECT COUNT(DISTINCT d."id") FROM "Design" d
      WHERE d."ownerId" = c.user_id
        AND d."createdAt" >= c.cohort_day
        AND d."createdAt" < c.cohort_day + interval '30 days')           AS designs_created_m1
  FROM cohorts c
)
SELECT
  COALESCE(date_trunc('week', cohort_day)::date::text, 'ALL WEEKS')      AS signup_week,
  COUNT(*) FILTER (WHERE cohort_day + 7  <= :'end'::date)                AS cohort_size_w1_observed,
  COUNT(*) FILTER (WHERE cohort_day + 7  <= :'end'::date AND creator_days_w1 >= 1) AS creators_w1,
  COUNT(*) FILTER (WHERE cohort_day + 7  <= :'end'::date AND creator_days_w1 >= 2) AS repeat_creators_w1,
  ROUND(100.0 * COUNT(*) FILTER (WHERE cohort_day + 7  <= :'end'::date AND creator_days_w1 >= 2)
        / NULLIF(COUNT(*) FILTER (WHERE cohort_day + 7  <= :'end'::date), 0), 1)  AS repeat_creator_w1_pct,
  COUNT(*) FILTER (WHERE cohort_day + 30 <= :'end'::date)                AS cohort_size_m1_observed,
  COUNT(*) FILTER (WHERE cohort_day + 30 <= :'end'::date AND creator_days_m1 >= 1) AS creators_m1,
  COUNT(*) FILTER (WHERE cohort_day + 30 <= :'end'::date AND creator_days_m1 >= 2) AS repeat_creators_m1,
  ROUND(100.0 * COUNT(*) FILTER (WHERE cohort_day + 30 <= :'end'::date AND creator_days_m1 >= 2)
        / NULLIF(COUNT(*) FILTER (WHERE cohort_day + 30 <= :'end'::date), 0), 1)  AS repeat_creator_m1_pct,
  ROUND(AVG(designs_created_m1) FILTER (WHERE cohort_day + 30 <= :'end'::date), 2) AS avg_designs_created_m1
FROM per_user
GROUP BY ROLLUP ((date_trunc('week', cohort_day)::date))
ORDER BY signup_week;

-- ─────────────────────────────────────────────────────────────────────────────
-- S4 · Accounts creating ≥2 designs across ≥2 distinct UTC days.
-- Populations: (a) every account with ≥1 owned design, (b) accounts that
-- signed up inside the window with ≥1 owned design, (c) all window signups
-- (denominator includes signups who never created a design). "created" uses
-- Design.createdAt; "edited" uses the creator_days sources (events / version
-- saves / post-creation saves). All-time — not window-filtered.
-- ─────────────────────────────────────────────────────────────────────────────

SELECT '=== S4: multi-design, multi-day creators ===' AS section;

WITH create_agg AS MATERIALIZED (
  SELECT d."ownerId" AS user_id,
         COUNT(*)                                   AS designs_created,
         COUNT(DISTINCT d."createdAt"::date)        AS create_days
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL
  GROUP BY d."ownerId"
),
edit_days AS MATERIALIZED (
  SELECT d."ownerId" AS user_id, d."id" AS design_id, d."updatedAt"::date AS day
  FROM "Design" d
  WHERE d."ownerId" IS NOT NULL AND d."updatedAt" > d."createdAt" + interval '60 seconds'
  UNION
  SELECT d."ownerId", d."id", v."createdAt"::date
  FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
  WHERE d."ownerId" IS NOT NULL
  UNION
  SELECT d."ownerId", d."id", e."createdAt"::date
  FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
  WHERE d."ownerId" IS NOT NULL
),
edit_agg AS MATERIALIZED (
  SELECT ed.user_id, COUNT(DISTINCT ed.design_id) AS designs_edited, COUNT(DISTINCT ed.day) AS edit_days
  FROM edit_days ed
  GROUP BY ed.user_id
),
per_user AS MATERIALIZED (
  SELECT u."id" AS user_id,
         (u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date)  AS signed_up_in_window,
         COALESCE(ca.designs_created, 0) AS designs_created,
         COALESCE(ca.create_days, 0)     AS create_days,
         COALESCE(ea.designs_edited, 0)  AS designs_edited,
         COALESCE(ea.edit_days, 0)       AS edit_days
  FROM "User" u
  LEFT JOIN create_agg ca ON ca.user_id = u."id"
  LEFT JOIN edit_agg   ea ON ea.user_id = u."id"
),
pop AS (
  SELECT 'A: all accounts with >=1 owned design'::text AS population, p.* FROM per_user p WHERE designs_created >= 1
  UNION ALL
  SELECT 'B: window signups with >=1 owned design', p.* FROM per_user p WHERE signed_up_in_window AND designs_created >= 1
  UNION ALL
  SELECT 'C: all window signups (incl. non-creators)', p.* FROM per_user p WHERE signed_up_in_window
)
SELECT
  population,
  COUNT(*)                                                                    AS users,
  COUNT(*) FILTER (WHERE designs_created >= 2)                                AS users_2plus_designs,
  ROUND(100.0 * COUNT(*) FILTER (WHERE designs_created >= 2) / NULLIF(COUNT(*), 0), 1)          AS pct_2plus_designs,
  COUNT(*) FILTER (WHERE create_days >= 2)                                    AS users_creating_on_2plus_days,
  ROUND(100.0 * COUNT(*) FILTER (WHERE create_days >= 2) / NULLIF(COUNT(*), 0), 1)              AS pct_creating_on_2plus_days,
  COUNT(*) FILTER (WHERE designs_created >= 2 AND create_days >= 2)           AS users_2plus_designs_on_2plus_days,
  ROUND(100.0 * COUNT(*) FILTER (WHERE designs_created >= 2 AND create_days >= 2) / NULLIF(COUNT(*), 0), 1)
                                                                              AS pct_2plus_designs_on_2plus_days,
  COUNT(*) FILTER (WHERE edit_days >= 2)                                      AS users_editing_on_2plus_days,
  ROUND(100.0 * COUNT(*) FILTER (WHERE edit_days >= 2) / NULLIF(COUNT(*), 0), 1)                AS pct_editing_on_2plus_days
FROM pop
GROUP BY population
ORDER BY population;

-- ─────────────────────────────────────────────────────────────────────────────
-- S5 · Clean API traffic split (TrafficStat)
--
-- TrafficStat = one row per (UTC day, route, method, status) with SUM(hits),
-- written by the withLogging wrapper for EVERY API request
-- (src/lib/observability.ts:174, src/lib/admin/traffic.ts:57-67). It counts
-- API requests only (page loads are not API hits) and CANVIX_TRAFFIC=0 opts
-- an instance out entirely. Route strings are the withLogging names minus the
-- method (src/lib/admin/traffic.ts:38-44), e.g. "/api/collab/[designId]/presence".
--
-- Classes (first match wins):
--   operator_console     /api/admin/* — the operator's own console (incl. its
--                        2 s live-panel self-poll, src/lib/admin/realtime.ts)
--   infrastructure_probe GET /api/health — uptime checks
--   browser_automatic    OPTIONS preflights (e.g. OPTIONS /api/mcp)
--   background_poll      machine-paced, zero user action:
--                        · POST /api/collab/[designId]/presence — heartbeat every
--                          15 s + cursor broadcast ≤ every 300 ms
--                          (src/lib/collab/client.ts:102, :331)
--                        · GET  /api/collab/[designId]/stream  — SSE connect/reconnect
--                          (src/lib/collab/client.ts:153)
--                        · GET  /api/designs/[id]/comments     — 15 s backup poll
--                          (src/hooks/use-comments.ts:76)
--                        · GET  /api/ai/video                  — 3 s status poll ×100
--                          (src/components/editor/panels/AIVideoCard.tsx:9-10, :37);
--                          also serves finished-MP4 proxying (same route)
--   edit_sync            user-driven but machine-paced write traffic:
--                        POST /api/collab/[designId]/events (400 ms flush,
--                        src/lib/collab/client.ts:99) and PUT /api/designs/[id]
--                        (1.6 s debounced autosave, src/components/editor/Editor.tsx:299)
--   asset_fetch          GET /api/media/[id], /api/plugins/[installId]/serve/[...path],
--                        /api/fonts/site/[file] — bytes for already-open content
--   page_load_read       GETs a page/panel fires on open without a user action:
--                        /api/auth/me, /api/ai/capabilities, /api/comments/whoami,
--                        /api/stock-*/available, /api/fonts/site, /api/icons,
--                        /api/templates, /api/templates/user, /api/plugins,
--                        /api/media/library, /api/folders, /api/brand-kits, /api/keys,
--                        /api/designs/[id]/versions, /api/designs/[id]/ai-provenance
--   user_initiated       everything else — explicit actions: create/delete/move/
--                        restore/adopt designs, dashboard list + editor open,
--                        comments writes, folders, uploads, template fill, AI POSTs,
--                        stock search, auth, API keys, BYOK, /api/v1, /api/mcp.
-- "Clean" product traffic = user_initiated (+ edit_sync if you want editing
-- intensity). The background_poll share is the inflation to quote.
-- ─────────────────────────────────────────────────────────────────────────────

SELECT '=== S5a: API hits by traffic class (window) ===' AS section;

WITH traffic AS MATERIALIZED (
  SELECT
    t."route",
    t."method",
    t."status",
    t."hits",
    CASE
      WHEN t."route" LIKE '/api/admin/%' THEN 'operator_console'
      WHEN t."route" = '/api/health' THEN 'infrastructure_probe'
      WHEN t."method" = 'OPTIONS' THEN 'browser_automatic'
      WHEN t."route" IN ('/api/collab/[designId]/presence',
                         '/api/collab/[designId]/stream',
                         '/api/designs/[id]/comments',
                         '/api/ai/video') THEN 'background_poll'
      WHEN t."route" = '/api/collab/[designId]/events'
        OR (t."route" = '/api/designs/[id]' AND t."method" = 'PUT') THEN 'edit_sync'
      WHEN t."route" IN ('/api/media/[id]',
                         '/api/plugins/[installId]/serve/[...path]',
                         '/api/fonts/site/[file]') THEN 'asset_fetch'
      WHEN t."method" = 'GET' AND t."route" IN (
                         '/api/auth/me', '/api/ai/capabilities', '/api/comments/whoami',
                         '/api/stock-photo/available', '/api/stock-sound/available', '/api/stock-video/available',
                         '/api/fonts/site', '/api/icons', '/api/templates', '/api/templates/user',
                         '/api/plugins', '/api/media/library', '/api/folders', '/api/brand-kits', '/api/keys',
                         '/api/designs/[id]/versions', '/api/designs/[id]/ai-provenance') THEN 'page_load_read'
      ELSE 'user_initiated'
    END AS traffic_class
  FROM "TrafficStat" t
  WHERE t."day" >= :'start'::date AND t."day" < :'end'::date
),
by_class AS (
  SELECT traffic_class, SUM(hits) AS hits FROM traffic GROUP BY traffic_class
)
SELECT
  traffic_class,
  hits,
  ROUND(100.0 * hits / NULLIF((SELECT SUM(hits) FROM by_class), 0), 1)                 AS pct_of_all_api_hits,
  ROUND(100.0 * hits / NULLIF((SELECT SUM(hits) FROM by_class
                               WHERE traffic_class NOT IN ('operator_console', 'infrastructure_probe')), 0), 1)
                                                                                       AS pct_excl_operator_and_probe
FROM by_class
ORDER BY hits DESC;

SELECT '=== S5b: top 20 (class, route, method) by hits — see what the background share is made of ===' AS section;

WITH traffic AS MATERIALIZED (
  SELECT
    t."route",
    t."method",
    t."hits",
    CASE
      WHEN t."route" LIKE '/api/admin/%' THEN 'operator_console'
      WHEN t."route" = '/api/health' THEN 'infrastructure_probe'
      WHEN t."method" = 'OPTIONS' THEN 'browser_automatic'
      WHEN t."route" IN ('/api/collab/[designId]/presence',
                         '/api/collab/[designId]/stream',
                         '/api/designs/[id]/comments',
                         '/api/ai/video') THEN 'background_poll'
      WHEN t."route" = '/api/collab/[designId]/events'
        OR (t."route" = '/api/designs/[id]' AND t."method" = 'PUT') THEN 'edit_sync'
      WHEN t."route" IN ('/api/media/[id]',
                         '/api/plugins/[installId]/serve/[...path]',
                         '/api/fonts/site/[file]') THEN 'asset_fetch'
      WHEN t."method" = 'GET' AND t."route" IN (
                         '/api/auth/me', '/api/ai/capabilities', '/api/comments/whoami',
                         '/api/stock-photo/available', '/api/stock-sound/available', '/api/stock-video/available',
                         '/api/fonts/site', '/api/icons', '/api/templates', '/api/templates/user',
                         '/api/plugins', '/api/media/library', '/api/folders', '/api/brand-kits', '/api/keys',
                         '/api/designs/[id]/versions', '/api/designs/[id]/ai-provenance') THEN 'page_load_read'
      ELSE 'user_initiated'
    END AS traffic_class
  FROM "TrafficStat" t
  WHERE t."day" >= :'start'::date AND t."day" < :'end'::date
)
SELECT
  traffic_class,
  "method",
  "route",
  SUM(hits)                                        AS hits,
  ROUND(100.0 * SUM(hits) / SUM(SUM(hits)) OVER (), 1) AS pct_of_all_api_hits
FROM traffic
GROUP BY traffic_class, "method", "route"
ORDER BY hits DESC
LIMIT 20;

SELECT '=== S5c: daily series — user-initiated hits vs background + edit-sync hits ===' AS section;

WITH traffic AS MATERIALIZED (
  SELECT
    t."day"::date AS day,
    t."hits",
    CASE
      WHEN t."route" LIKE '/api/admin/%' THEN 'operator_console'
      WHEN t."route" = '/api/health' THEN 'infrastructure_probe'
      WHEN t."method" = 'OPTIONS' THEN 'browser_automatic'
      WHEN t."route" IN ('/api/collab/[designId]/presence',
                         '/api/collab/[designId]/stream',
                         '/api/designs/[id]/comments',
                         '/api/ai/video') THEN 'background_poll'
      WHEN t."route" = '/api/collab/[designId]/events'
        OR (t."route" = '/api/designs/[id]' AND t."method" = 'PUT') THEN 'edit_sync'
      WHEN t."route" IN ('/api/media/[id]',
                         '/api/plugins/[installId]/serve/[...path]',
                         '/api/fonts/site/[file]') THEN 'asset_fetch'
      WHEN t."method" = 'GET' AND t."route" IN (
                         '/api/auth/me', '/api/ai/capabilities', '/api/comments/whoami',
                         '/api/stock-photo/available', '/api/stock-sound/available', '/api/stock-video/available',
                         '/api/fonts/site', '/api/icons', '/api/templates', '/api/templates/user',
                         '/api/plugins', '/api/media/library', '/api/folders', '/api/brand-kits', '/api/keys',
                         '/api/designs/[id]/versions', '/api/designs/[id]/ai-provenance') THEN 'page_load_read'
      ELSE 'user_initiated'
    END AS traffic_class
  FROM "TrafficStat" t
  WHERE t."day" >= :'start'::date AND t."day" < :'end'::date
)
SELECT
  day,
  SUM(hits)                                                   AS api_hits_total,
  SUM(hits) FILTER (WHERE traffic_class = 'user_initiated')   AS user_initiated,
  SUM(hits) FILTER (WHERE traffic_class = 'edit_sync')        AS edit_sync,
  SUM(hits) FILTER (WHERE traffic_class = 'background_poll')  AS background_poll,
  SUM(hits) FILTER (WHERE traffic_class = 'page_load_read')   AS page_load_read,
  SUM(hits) FILTER (WHERE traffic_class = 'asset_fetch')      AS asset_fetch,
  ROUND(100.0 * SUM(hits) FILTER (WHERE traffic_class = 'background_poll') / NULLIF(SUM(hits), 0), 1) AS background_poll_pct
FROM traffic
GROUP BY day
ORDER BY day;

SELECT '=== S5d: noise multiplier — background hits per editor open (GET /api/designs/[id]) ===' AS section;

SELECT
  SUM(hits) FILTER (WHERE "route" = '/api/designs/[id]' AND "method" = 'GET')       AS editor_opens,
  SUM(hits) FILTER (WHERE "route" = '/api/collab/[designId]/presence')              AS presence_posts,
  SUM(hits) FILTER (WHERE "route" = '/api/designs/[id]/comments' AND "method" = 'GET') AS comment_polls,
  SUM(hits) FILTER (WHERE "route" = '/api/collab/[designId]/stream' AND "method" = 'GET') AS sse_connects,
  ROUND(SUM(hits) FILTER (WHERE "route" = '/api/collab/[designId]/presence')
        / NULLIF(SUM(hits) FILTER (WHERE "route" = '/api/designs/[id]' AND "method" = 'GET'), 0), 1) AS presence_posts_per_editor_open,
  ROUND(SUM(hits) FILTER (WHERE "route" = '/api/designs/[id]/comments' AND "method" = 'GET')
        / NULLIF(SUM(hits) FILTER (WHERE "route" = '/api/designs/[id]' AND "method" = 'GET'), 0), 1) AS comment_polls_per_editor_open
FROM "TrafficStat"
WHERE "day" >= :'start'::date AND "day" < :'end'::date;

-- ─────────────────────────────────────────────────────────────────────────────
-- S6 · AI reliability (AIUsage) — last 7d and 30d before `end`
--
-- One AIUsage row per provider-backed request through withProvider
-- (src/lib/ai/provider.ts:732-810), plus the video poll/content path
-- (src/app/api/ai/video/route.ts:247-318) and MCP tool calls
-- (src/lib/mcp/tools.ts:515-554, :1319-1326). No userId is stored, so this
-- section is strictly request-level.
--
-- outcome (first match wins):
--   unconfigured      provider LIKE 'no-provider (%)' — no slot configured for
--                     the feature (instance AND the user's BYOK); status 503
--                     (src/lib/ai/provider.ts:773-778). A demand signal, not
--                     a failure of the product.
--   success           ok = true AND status 2xx (status is the route's HTTP
--                     status, src/lib/ai/provider.ts:783-787)
--   ok_flag_non_2xx   ok = true but the handler answered non-2xx (rare)
--   http_4xx          thrown error with a 4xx provider status — auth, model
--                     not found, provider rate limit (describeProviderError,
--                     src/lib/ai/provider.ts:659-667)
--   failed_other      ok = false with no/other status (MCP local paths)
--   timeout_or_5xx    status ≥ 500 — provider 5xx AND every error with no
--                     HTTP status in its message (timeouts, network, DNS),
--                     which the code records as 502 (provider.ts:792-797)
-- origin: byok = AIUsage.provider equals a UserAIProvider.label (BYOK rows
-- carry the USER's own label, src/lib/ai/byok.ts:161 + provider.ts:783 —
-- user-authored text, never printed here; a user label identical to an
-- operator label would be misclassified as byok — negligible); instance =
-- operator slot label or its source ('multi' | 'db' | 'env' | 'file');
-- local = MCP local processing, no provider call.
-- Not in AIUsage at all: the withProvider guard exits (feature disabled 503,
-- CSRF 403, rate limit 429 — provider.ts:741-758 return before recordUsage)
-- and POST /api/ai/agent/vision (no usage row). Cross-check those in
-- TrafficStat (S5) by status code.
-- ─────────────────────────────────────────────────────────────────────────────

SELECT '=== S6a: AI requests by window × endpoint (feature) × provider origin × outcome ===' AS section;

WITH windows AS (
  SELECT 'last_7d'::text  AS win, :'end'::date - 7  AS s, :'end'::date AS e
  UNION ALL
  SELECT 'last_30d',        :'end'::date - 30,       :'end'::date
),
byok_labels AS MATERIALIZED (
  SELECT DISTINCT "label" FROM "UserAIProvider"
),
scored AS MATERIALIZED (
  SELECT
    w.win,
    a."feature",
    a."durationMs",
    CASE
      WHEN a."provider" LIKE 'no-provider (%)'                 THEN 'unconfigured'
      WHEN a."provider" = 'local'                              THEN 'local'
      WHEN a."provider" IN (SELECT "label" FROM byok_labels)   THEN 'byok'
      ELSE 'instance'
    END                                                        AS origin,
    CASE WHEN a."provider" LIKE 'no-provider (%)' THEN NULL ELSE a."provider" END AS provider_label,
    CASE
      WHEN a."provider" LIKE 'no-provider (%)'                                      THEN 'unconfigured'
      WHEN a."ok" AND (a."status" IS NULL OR a."status" BETWEEN 200 AND 299)        THEN 'success'
      WHEN a."ok"                                                                   THEN 'ok_flag_non_2xx'
      WHEN a."status" BETWEEN 400 AND 499                                           THEN 'http_4xx'
      WHEN a."status" IS NULL OR a."status" < 400                                   THEN 'failed_other'
      ELSE 'timeout_or_5xx'
    END                                                        AS outcome
  FROM windows w
  JOIN "AIUsage" a
    ON a."createdAt" >= w.s AND a."createdAt" < w.e
)
SELECT
  win,
  "feature"                                                          AS endpoint_feature,
  origin,
  CASE WHEN origin = 'byok' THEN '(user label withheld)' ELSE provider_label END AS provider,
  COUNT(*)                                                           AS requests,
  COUNT(*) FILTER (WHERE outcome = 'success')                        AS success,
  COUNT(*) FILTER (WHERE outcome = 'unconfigured')                   AS unconfigured,
  COUNT(*) FILTER (WHERE outcome = 'http_4xx')                       AS http_4xx,
  COUNT(*) FILTER (WHERE outcome = 'timeout_or_5xx')                 AS timeout_or_5xx,
  COUNT(*) FILTER (WHERE outcome IN ('ok_flag_non_2xx', 'failed_other')) AS other,
  ROUND(100.0 * COUNT(*) FILTER (WHERE outcome = 'success')
        / NULLIF(COUNT(*) FILTER (WHERE outcome <> 'unconfigured'), 0), 1)      AS success_pct_excl_unconfigured,
  ROUND(100.0 * COUNT(*) FILTER (WHERE outcome = 'unconfigured') / NULLIF(COUNT(*), 0), 1) AS unconfigured_pct,
  ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY "durationMs")
        FILTER (WHERE outcome = 'success' AND "durationMs" IS NOT NULL))         AS p50_ms_success,
  ROUND(percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs")
        FILTER (WHERE outcome = 'success' AND "durationMs" IS NOT NULL))         AS p95_ms_success
FROM scored
GROUP BY win, "feature", origin, 4
ORDER BY win, requests DESC;

SELECT '=== S6b: failure anatomy, last 30d — origin × outcome × HTTP status ===' AS section;

WITH byok_labels AS MATERIALIZED (
  SELECT DISTINCT "label" FROM "UserAIProvider"
),
scored AS (
  SELECT
    a."feature",
    CASE
      WHEN a."provider" LIKE 'no-provider (%)'                 THEN 'unconfigured'
      WHEN a."provider" = 'local'                              THEN 'local'
      WHEN a."provider" IN (SELECT "label" FROM byok_labels)   THEN 'byok'
      ELSE 'instance'
    END                                                                          AS origin,
    CASE
      WHEN a."provider" LIKE 'no-provider (%)'                                      THEN 'unconfigured'
      WHEN a."ok" AND (a."status" IS NULL OR a."status" BETWEEN 200 AND 299)        THEN 'success'
      WHEN a."ok"                                                                   THEN 'ok_flag_non_2xx'
      WHEN a."status" BETWEEN 400 AND 499                                           THEN 'http_4xx'
      WHEN a."status" IS NULL OR a."status" < 400                                   THEN 'failed_other'
      ELSE 'timeout_or_5xx'
    END                                                                          AS outcome,
    "status"                                                                     AS http_status
  FROM "AIUsage" a
  WHERE a."createdAt" >= :'end'::date - 30 AND a."createdAt" < :'end'::date
)
SELECT
  origin,
  outcome,
  http_status,
  "feature"                                                                   AS endpoint_feature,
  COUNT(*)                                                                     AS requests
FROM scored
WHERE outcome <> 'success'
GROUP BY 1, 2, 3, 4
ORDER BY requests DESC
LIMIT 40;

SELECT '=== S6c: video feature — generation POSTs vs status-poll GETs (TrafficStat, last 30d); each poll also writes an AIUsage row ===' AS section;

SELECT
  "method",
  SUM(hits)  AS hits
FROM "TrafficStat"
WHERE "route" = '/api/ai/video'
  AND "day" >= :'end'::date - 30 AND "day" < :'end'::date
GROUP BY "method"
ORDER BY hits DESC;

-- ─────────────────────────────────────────────────────────────────────────────
-- S7 · BYOK adoption · API-key adoption · feature adoption among signed-in
-- WAU · signup → creator → AI funnel · design start types
-- ─────────────────────────────────────────────────────────────────────────────

SELECT '=== S7a: BYOK (bring-your-own-key) adoption ===' AS section;

WITH wau AS MATERIALIZED (
  SELECT DISTINCT u."id" AS user_id
  FROM "DailyActive" da
  JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" >= :'end'::date - 7 AND da."day" < :'end'::date
),
byok AS MATERIALIZED (
  SELECT p."userId" AS user_id, MIN(p."createdAt") AS first_added, COUNT(*) AS provider_rows
  FROM "UserAIProvider" p
  GROUP BY p."userId"
)
SELECT
  (SELECT COUNT("id") FROM "User")                                                     AS accounts_total,
  (SELECT COUNT(*) FROM byok)                                                          AS accounts_with_byok,
  ROUND(100.0 * (SELECT COUNT(*) FROM byok) / NULLIF((SELECT COUNT("id") FROM "User"), 0), 1)
                                                                                       AS pct_accounts_with_byok,
  (SELECT SUM(provider_rows) FROM byok)                                                AS byok_provider_rows,
  (SELECT COUNT(*) FROM wau)                                                           AS wau_signed_7d,
  (SELECT COUNT(*) FROM wau w JOIN byok b ON b.user_id = w.user_id)                   AS wau_signed_7d_with_byok,
  ROUND(100.0 * (SELECT COUNT(*) FROM wau w JOIN byok b ON b.user_id = w.user_id)
        / NULLIF((SELECT COUNT(*) FROM wau), 0), 1)                                    AS pct_wau_signed_with_byok,
  (SELECT COUNT("id") FROM "User"
     WHERE "createdAt" >= :'start'::date AND "createdAt" < :'end'::date)              AS window_signups,
  (SELECT COUNT(*) FROM byok b JOIN "User" u ON u."id" = b.user_id
     WHERE u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date
       AND b.first_added >= u."createdAt" AND b.first_added < u."createdAt" + interval '7 days')
                                                                                       AS window_signups_byok_within_7d,
  (SELECT COUNT(*) FROM byok b JOIN "User" u ON u."id" = b.user_id
     WHERE u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date
       AND b.first_added >= u."createdAt" AND b.first_added < u."createdAt" + interval '30 days')
                                                                                       AS window_signups_byok_within_30d;

SELECT '=== S7b: BYOK slot coverage (accounts per capability slot) ===' AS section;

SELECT
  s.slot                              AS slot,
  COUNT(DISTINCT p."userId")          AS accounts
FROM "UserAIProvider" p
JOIN unnest(string_to_array(p."slots", ',')) AS s(slot) ON true
GROUP BY s.slot
ORDER BY accounts DESC;

SELECT '=== S7c: API-key (REST /api/v1) adoption ===' AS section;

SELECT
  (SELECT COUNT(DISTINCT k."userId") FROM "ApiKey" k
     WHERE k."revokedAt" IS NULL
       AND (k."expiresAt" IS NULL OR k."expiresAt" >= :'end'::date))                   AS accounts_with_live_api_key,
  (SELECT COUNT(*) FROM "ApiKey" k
     WHERE k."createdAt" >= :'start'::date AND k."createdAt" < :'end'::date)           AS keys_created_in_window,
  (SELECT COUNT(DISTINCT k."userId") FROM "ApiKey" k
     WHERE k."lastUsedAt" >= :'start'::date AND k."lastUsedAt" < :'end'::date)         AS accounts_key_used_in_window;

SELECT '=== S7d: feature adoption among signed-in WAU (last 7d) — distinct WAU accounts using each feature in the window ===' AS section;

WITH wau AS MATERIALIZED (
  SELECT DISTINCT u."id" AS user_id
  FROM "DailyActive" da
  JOIN "User" u ON u."id" = da."actor"
  WHERE da."day" >= :'end'::date - 7 AND da."day" < :'end'::date
),
adopt AS (
  SELECT 'uploaded media (audio/video/image library)'::text AS feature,
         COUNT(DISTINCT m."ownerId") AS accounts
  FROM "Media" m JOIN wau w ON w.user_id = m."ownerId"
  WHERE m."createdAt" >= :'end'::date - 7 AND m."createdAt" < :'end'::date
  UNION ALL
  SELECT 'saved a template (UserTemplate)', COUNT(DISTINCT t."ownerId")
  FROM "UserTemplate" t JOIN wau w ON w.user_id = t."ownerId"
  WHERE t."createdAt" >= :'end'::date - 7 AND t."createdAt" < :'end'::date
  UNION ALL
  SELECT 'brand kit (BrandKitRecord)', COUNT(DISTINCT b."ownerId")
  FROM "BrandKitRecord" b JOIN wau w ON w.user_id = b."ownerId"
  WHERE b."updatedAt" >= :'end'::date - 7 AND b."updatedAt" < :'end'::date
  UNION ALL
  SELECT 'installed a plugin (PluginInstall)', COUNT(DISTINCT pi."userId")
  FROM "PluginInstall" pi JOIN wau w ON w.user_id = pi."userId"
  WHERE pi."createdAt" >= :'end'::date - 7 AND pi."createdAt" < :'end'::date
  UNION ALL
  SELECT 'Canvix AI agent run on own design (DesignAgentRun)', COUNT(DISTINCT d."ownerId")
  FROM "DesignAgentRun" r JOIN "Design" d ON d."id" = r."designId" JOIN wau w ON w.user_id = d."ownerId"
  WHERE r."createdAt" >= :'end'::date - 7 AND r."createdAt" < :'end'::date
  UNION ALL
  SELECT 'AI-generated design (DesignProvenance)', COUNT(DISTINCT d."ownerId")
  FROM "DesignProvenance" pr JOIN "Design" d ON d."id" = pr."designId" JOIN wau w ON w.user_id = d."ownerId"
  WHERE pr."createdAt" >= :'end'::date - 7 AND pr."createdAt" < :'end'::date
  UNION ALL
  SELECT 'has BYOK provider', COUNT(DISTINCT p."userId")
  FROM "UserAIProvider" p JOIN wau w ON w.user_id = p."userId"
  UNION ALL
  SELECT 'has live API key', COUNT(DISTINCT k."userId")
  FROM "ApiKey" k JOIN wau w ON w.user_id = k."userId"
  WHERE k."revokedAt" IS NULL
)
SELECT
  feature,
  accounts,
  ROUND(100.0 * accounts / NULLIF((SELECT COUNT(*) FROM wau), 0), 1) AS pct_of_wau_signed
FROM adopt
ORDER BY accounts DESC;

SELECT '=== S7e: signup → creator → AI funnel for accounts that signed up in the window (actions anywhere in the window) ===' AS section;

-- Export (PNG/SVG/PDF/PPTX/GIF/video) runs entirely in the browser
-- (src/lib/pdf-export.ts:43, src/lib/svg-export.ts:863, src/lib/pptx-export.ts:178,
-- src/lib/gif-export.ts:81, src/lib/video-export.ts) — no server write, so
-- there is NO export step to compute from this database. See brief §Gaps.
WITH cohorts AS MATERIALIZED (
  SELECT u."id" AS user_id
  FROM "User" u
  WHERE u."createdAt" >= :'start'::date AND u."createdAt" < :'end'::date
)
SELECT
  COUNT(*)                                                                 AS signed_up,
  COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "DailyActive" da WHERE da."actor" = c.user_id
      AND da."day" >= :'start'::date AND da."day" < :'end'::date))         AS opened_app,
  COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "Design" d WHERE d."ownerId" = c.user_id
      AND d."createdAt" >= :'start'::date AND d."createdAt" < :'end'::date)) AS created_design,
  COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
      WHERE d."ownerId" = c.user_id
        AND e."createdAt" >= :'start'::date AND e."createdAt" < :'end'::date)
    OR EXISTS (
    SELECT 1 FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
      WHERE d."ownerId" = c.user_id
        AND v."createdAt" >= :'start'::date AND v."createdAt" < :'end'::date)) AS edited_design,
  COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "DesignAgentRun" r JOIN "Design" d ON d."id" = r."designId"
      WHERE d."ownerId" = c.user_id
        AND r."createdAt" >= :'start'::date AND r."createdAt" < :'end'::date)
    OR EXISTS (
    SELECT 1 FROM "DesignProvenance" pr JOIN "Design" d ON d."id" = pr."designId"
      WHERE d."ownerId" = c.user_id))                                      AS used_canvix_ai,
  COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "UserAIProvider" p WHERE p."userId" = c.user_id
      AND p."createdAt" >= :'start'::date AND p."createdAt" < :'end'::date)) AS added_byok,
  COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "ApiKey" k WHERE k."userId" = c.user_id
      AND k."createdAt" >= :'start'::date AND k."createdAt" < :'end'::date)) AS created_api_key,
  ROUND(100.0 * COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "Design" d WHERE d."ownerId" = c.user_id
      AND d."createdAt" >= :'start'::date AND d."createdAt" < :'end'::date)) / NULLIF(COUNT(*), 0), 1) AS pct_created_design,
  ROUND(100.0 * COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM "DesignEvent" e JOIN "Design" d ON d."id" = e."designId"
      WHERE d."ownerId" = c.user_id
        AND e."createdAt" >= :'start'::date AND e."createdAt" < :'end'::date)
    OR EXISTS (
    SELECT 1 FROM "DesignVersion" v JOIN "Design" d ON d."id" = v."designId"
      WHERE d."ownerId" = c.user_id
        AND v."createdAt" >= :'start'::date AND v."createdAt" < :'end'::date)) / NULLIF(COUNT(*), 0), 1) AS pct_edited_design
FROM cohorts c;

SELECT '=== S7f: design start types created in the window (all owners) — template vs duplicate vs resize vs blank ===' AS section;

SELECT
  CASE
    WHEN "source" LIKE 'template:%'   THEN 'template'
    WHEN "source" LIKE 'duplicate:%'  THEN 'duplicate'
    WHEN "source" LIKE 'resize:%'     THEN 'resize'
    ELSE 'blank'
  END                                        AS start_type,
  COUNT("id")                                AS designs,
  ROUND(100.0 * COUNT("id") / SUM(COUNT("id")) OVER (), 1) AS pct
FROM "Design"
WHERE "createdAt" >= :'start'::date AND "createdAt" < :'end'::date
GROUP BY 1
ORDER BY designs DESC;

SELECT '=== END: analytics-cohorts.sql (read-only; nothing above writes) ===' AS section;
