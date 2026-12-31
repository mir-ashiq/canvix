# AGENTS.md — canvix

## Git identity (mandatory)

All commits in this repository MUST be authored as:

- **Name:** `Ashiq Hussain Mir`
- **Email:** `imsrenpsycho@gmail.com`
- **GitHub account:** `mir-ashiq`

If a noreply address is ever required, the only correct form is
`128612922+mir-ashiq@users.noreply.github.com` (user-id prefix + hyphen).
A wrong noreply guess (`mirashiq@…`) once attributed commits to an
unrelated account and added a phantom contributor (corrected 25 Nov 2026).

Verify before committing:

```bash
git config user.name   # Ashiq Hussain Mir
git config user.email  # imsrenpsycho@gmail.com
```

## Gates (CI order — all green before push)

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Durable invariants (learned the hard way)

- **Two lockfiles, one truth.** `package-lock.json` (npm/CI) and `bun.lock`
  (Cloudflare Workers) must stay in sync; `python3 scripts/check-lockfile-drift.py`
  is the pre-push gate. Never regenerate `bun.lock` with a newer bun than the
  one that wrote it — it drops the nested per-dependent overrides and re-resolves
  direct dependencies. Edit `bun.lock` surgically (version + integrity + the
  entry's real dependency ranges) and keep only entries a fresh resolution would
  keep (drop nested duplicates that dedupe to the top-level version).
- **SVG export is a security boundary.** Every attribute value passes the
  `sanitizeExportDocument` choke point; exemptions are limited to `ATTR_SAFE_KEYS`
  whose values are neutralized downstream (`esc`/`safeHref`/`sanitizePathData`/
  `sanitizePluginSvg`). Never interpolate a string into an attribute without
  going through it (GHSA-rwfv-fhhc-5r83).
- **MCP auth parses the bearer in exactly one place** (`bearerToken()`, RFC 7235
  case-insensitive). A `cvx_` bearer that fails to parse as a key attempt is a
  hard 401 — never null — and the operator rail is granted only on an exact
  timing-safe match of `CANVIX_MCP_TOKEN` (GHSA-mv4r-x877-x57f /
  GHSA-2265-3m6c-5p2r).
- **AI failures are classified, not counted.** `src/lib/ai/failure-classifier.ts`
  separates `unconfigured` / `user_error` / `rate_limited` / `timeout` / `network`
  / `server_error`. Never report a raw `ok=false` ratio as a failure rate — it
  conflates an unconfigured instance with real outages.
- **i18n: source-text-as-key via `src/lib/i18n`.** `node scripts/i18n-check.mjs
  --strict` must stay green: every `locales/<x>/` folder is registered in
  `LOCALES`, every dictionary surface file is spread into the locale's
  `index.ts`. Canvas text direction is per-element — never set `dir` on
  `<html>`/`<body>`.
