-- F-01 (post-v0.36.4 security audit): the guest comment authorId used to
-- embed the RAW HttpOnly cookie token, and every comment listing published
-- it — so anyone who could read a design's comments could edit/delete that
-- guest's comments or post as them (the id WAS the credential).
--
-- Rewrite stored guest ids to the opaque hash the server now derives from
-- the cookie (src/lib/comments/author.ts → commentAuthorForToken):
--     guest:<sha256(token) base64url, first 24 chars>
-- Postgres equivalent: translate(encode(sha256(...), 'base64'), '+/', '-_')
-- — the only difference between base64 and base64url is the +/ vs -_
-- alphabet; the '=' padding sits at the end of the 44-char digest and is
-- never reached by left(..., 24), so no strip is needed.
--
-- Guards:
--   * only `guest:` rows whose suffix is exactly the raw-token shape
--     (32 base64url chars — randomBytes(24).toString('base64url')) are
--     rewritten. Rows already carrying a 24-char hashed suffix (written
--     by the fixed code) never match, so this migration is IDEMPOTENT.
--   * pre-v0.36.1 client-generated ids (`p_…`) never match the prefix.
--   * malformed/unknown guest suffixes are left untouched: they can never
--     equal a server-derived id, i.e. they degrade to read-only (safe).
--
-- Rollback: restore from the table backup taken before deploy, or re-derive
-- nothing — the transformation is one-way by design (the raw token cannot
-- be recovered from the hash). To REVERT the feature instead, redeploy the
-- previous release: new guest comments mint fresh cookies, and hashed rows
-- degrade to read-only exactly like `p_…` rows.
--
-- Lock/size: single UPDATE scoped to "Comment" (small table — the design
-- event log is NOT rewritten; its actorId is never an authorization input).
-- Runs inside the migration's own transaction; matching rows take row locks
-- for the duration only. The sha256 of a short base64url string is ~µs/row.
UPDATE "Comment"
SET "authorId" = 'guest:' || left(
    translate(
      encode(sha256(convert_to(substring("authorId" from 7), 'UTF8')), 'base64'),
      '+/',
      '-_'
    ),
    24
  )
WHERE "authorId" LIKE 'guest:%'
  AND substring("authorId" from 7) ~ '^[A-Za-z0-9_-]{32}$';
