-- AI failure taxonomy (strategy sprint 2026-12, W1): persist the
-- classified outcome bucket on every AIUsage row so admin surfaces can
-- separate REAL failures from config states ("no provider configured"
-- 503s used to count as failures, making a key-less instance report a
-- 100% AI failure rate) and from client cancellations.
--
-- Both columns are optional: legacy rows keep NULL and readers fall back
-- to classifyUsageRow() (the pure classifier) for them, so this is a
-- purely additive, instant migration on a table that is append-mostly.
ALTER TABLE "AIUsage" ADD COLUMN "bucket" TEXT;
ALTER TABLE "AIUsage" ADD COLUMN "reason" TEXT;
