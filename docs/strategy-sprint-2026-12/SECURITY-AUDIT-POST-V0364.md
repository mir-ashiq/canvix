# Security audit — post v0.36.4 (adjacent bypasses + workspace backup)

**Agent:** Agent 3 (Security, Trust & Workspace Backup) — strategy sprint 2026-12
**Tree:** `canvix-sprint` worktree of `mir-ashiq/canvix`, branch `sprint/strategy-2026-12`, v0.36.4 (`eb11123`)
**Date:** 2026-12 (sprint)
**Method:** manual code review of the fixed surfaces and their neighbours (no dynamic testing against live instances, no code changes to auth/authz/sanitization code). Every claim cites `file:line` in this tree. Verification was limited to the single new test file (§6).

This document has two halves: **§2–§4** re-audit the components adjacent to the three advisories fixed in v0.36.x (MCP operator-rail bypass `GHSA-mv4r-x877-x57f` / `GHSA-2265-3m6c-5p2r`, SVG export attribute breakout `GHSA-rwfv-fhhc-5r83`, media-store XSS #159), and **§5** designs the one-click full-workspace backup, including the pure core that was implemented.

---

## 1. Summary

| ID | Severity | Component | Finding | Status |
| --- | --- | --- | --- | --- |
| F-01 | **High** | Comments (guest identity) | The server-derived guest `authorId` *is* the HttpOnly bearer token, and every comment listing publishes it → anyone who can read a design's comments can edit/delete that guest's comments and post as them | Open — fix suggested (§3.1) |
| F-02 | **Medium** | Media upload / design save | Request bodies are buffered in full before any size check (`PATCH /api/media/[id]`, `PUT /api/designs/[id]`) → memory exhaustion on a 1 GB host, no auth needed for the media path | Open — fix suggested (§3.2) |
| F-03 | Medium | Comments (REST + MCP) | Display name is client-chosen on both rails → a guest/agent can post under the owner's or a teammate's name | Open — fix suggested (§3.3) |
| F-04 | Low | MCP `originGuard` | Compares `Origin` to `Host`/`X-Forwarded-Host`, which a DNS-rebinding attacker controls (and `X-Forwarded-Host` is attacker-settable on direct exposures); mitigated by bearer auth (no ambient browser credential) | Open — hardening suggested (§3.4) |
| F-05 | Low | Plugin asset route | Plugin documents are served **same-origin** with `script-src 'self'`; top-level navigation (not the sandboxed iframe) runs plugin code in the app's origin. Known residual, cheap hardening available | Open — hardening suggested (§3.5) |
| F-06 | Low | Media stream | `GET /api/media/[id]` is unauthenticated by design (capability URL); combined with `Cache-Control: public` shared caches may retain private uploads | Design note (§3.6) |
| F-07 | Low | SVG export | Exported SVGs keep external `http(s)` image hrefs → the viewer's IP/time leaks when the file is opened; `data:image/svg+xml` hrefs are nested images (inert) | Open — fix suggested (§3.7) |
| F-08 | Info | Rate limiting | Buckets key on the left-most `X-Forwarded-For` value, which the client controls on a direct exposure | Documented behaviour (§3.8) |
| F-09 | Info | API-key scopes | `designs:write` has no consumer; `mcp` is a superset of write (delete, comments, BYOK spend) — scope names under-describe authority | Design note (§3.9) |
| F-10 | Info | MCP auth | An operator token that itself starts with `cvx_` is routed to the user rail and locked out (fail-closed) | Info (§3.10) |
| F-11 | Info | MCP errors | `tools/call` returns `err.message` (200 chars) to the caller — Prisma/driver text can leak schema hints to an authenticated user | Info (§3.11) |
| F-12 | Info | SVG export | `textLength=""` is emitted for list-text lines (invalid attribute, cosmetic) | Info (§3.12) |

**No new bypass of the three v0.36.x fixes was found.** The bearer parse has a single choke point, case/whitespace variants resolve identically on both rails and can never reach the operator rail; the SVG export choke point covers every interpolated field; the media store re-verifies bytes on every response under a `default-src 'none'; sandbox` CSP. §4 lists what was checked and found sound.

---

## 2. Scope reviewed

| Area | Files |
| --- | --- |
| MCP transport + auth | `src/lib/mcp/server.ts`, `src/app/api/mcp/route.ts`, `src/lib/auth/api-key.ts` |
| MCP tools (scoping, inputs) | `src/lib/mcp/tools.ts`, `src/lib/mcp/ssrf-guard.ts` |
| SVG export + plugin sanitizer | `src/lib/svg-export.ts`, `src/lib/plugins/sanitize-svg.ts`, `src/lib/plugins/renderer-cache.ts` |
| Security helpers | `src/lib/security/plugin-csp.ts`, `src/lib/auth/csrf.ts`, `src/lib/auth/session.ts`, `src/lib/auth/anon.ts`, `src/lib/auth/design-guard.ts`, `src/lib/rate-limit.ts` |
| Media store | `src/lib/media/sniff.ts`, `src/app/api/media/route.ts`, `src/app/api/media/[id]/route.ts` |
| Comments | `src/lib/comments/author.ts`, `src/app/api/designs/[id]/comments/route.ts`, `src/app/api/comments/[id]/route.ts`, `src/app/api/comments/whoami/route.ts` |
| File-serving routes | `src/app/api/fonts/site/[file]/route.ts`, `src/app/api/plugins/[installId]/serve/[...path]/route.ts` |
| API-key rail | `src/app/api/v1/designs/route.ts`, `src/app/api/v1/designs/[id]/route.ts`, `src/app/api/keys/route.ts`, `src/app/api/keys/[id]/route.ts` |
| Existing backup/export | `docs/BACKUP-AND-RESTORE.md`, `docs/EXPORT-OPTIONS.md`, `src/lib/pptx/zip-writer.ts`, `src/components/editor/ExportDialog.tsx` |

---

## 3. Findings

### 3.1 F-01 — High — guest comment identity is the bearer token, and it is public

**Where**
- `src/lib/comments/author.ts:63-65` — the guest identity is derived as `guest:<raw cookie value>` and the cookie is the *only* proof of that identity.
- `src/lib/comments/author.ts:80` — a fresh guest id is `guest:<fresh token>` (same shape).
- `src/app/api/designs/[id]/comments/route.ts:39` — `GET` returns `authorId: c.authorId` for every comment, to anyone who can open the design (designs are link-accessible: `src/lib/auth/design-guard.ts:4-6`).
- `src/app/api/designs/[id]/comments/route.ts:148` and `src/app/api/comments/whoami/route.ts:24` — `authorId` is also returned on create and on `whoami`.
- `src/lib/comments/author.ts:90-92` — `isCommentAuthor` is a plain string equality on that id; `src/app/api/comments/[id]/route.ts:54,87` authorize edit/delete with it.

**Exploit shape**
1. Attacker opens any shared design (or is any collaborator/viewer) and calls `GET /api/designs/<id>/comments`. Every guest comment carries `authorId: "guest:<token>"` — the token *is* the cookie value.
2. Attacker sends `PATCH /api/comments/<cid>` / `DELETE /api/comments/<cid>` with `Cookie: canvix_comment_author=<token>` (no `Origin` header, so `isSameOrigin` passes — `src/lib/auth/csrf.ts:23`). `resolveCommentAuthor` reads the attacker's cookie and returns the victim's identity → the author check succeeds.
3. The same cookie lets the attacker `POST` new comments that the victim's UI shows as *their own* (edit/delete affordances appear for the victim), i.e. impersonation.

The module header promises "JavaScript (including an attacker's) cannot read or forge it" (`author.ts:13-16`); HttpOnly only keeps it from *the victim's* JS — the server publishes the same value in every listing. The `commentAuthorForToken` helper (`author.ts:95-97`, sha256-derived id) shows the intended shape was a *hash-derived* public id; the runtime path does not use it.

**Impact:** integrity of every anonymous commenter's comments on link-shared designs; impersonation of guests. Logged-in users are not affected (`user:<id>` can only be produced from a session).

**Suggested fix (owner: comments module)**
- Store a *public* author id that is not the credential: `guest:<sha256(token).slice(0,24)>` (exactly `commentAuthorForToken`) and keep the raw token only in the cookie; resolve by hashing the presented cookie. Rows written with the old `guest:<token>` id must be migrated (hash the suffix) **or** treated as legacy/read-only like the `p_…` rows — otherwise the leak persists for existing comments.
- Never return the raw token anywhere; `whoami` returns the hashed id (the UI only compares ids).
- Optional: bind the guest cookie to the design owner's anon key so a leaked token cannot be replayed across designs.

### 3.2 F-02 — Medium — unbounded request-body buffering before size checks

**Where**
- `src/app/api/media/[id]/route.ts:66-68` — `new Uint8Array(await req.arrayBuffer())` reads the entire body, *then* `chunk.length > MAX_CHUNK` is checked. The route needs only an anon cookie (`isSameOrigin` passes with no `Origin`), and the init path is cheap (`src/app/api/media/route.ts:45` rate-limits *init*, not chunks — by design).
- `src/app/api/designs/[id]/route.ts:105-107` — `req.json()` then `data.pages = toPages(body.pages)` with no cap on the `pages` payload (owner or anonymous editor of an ownerless design).

Next.js route handlers do not cap body size on self-hosted Node (platform limits such as Vercel's 4.5 MB do not apply). On the documented 1 GB hosts a handful of concurrent multi-hundred-MB uploads/saves exhaust memory before any check runs; the design path additionally persists the oversized JSON into `jsonb`.

**Suggested fix:** read the body through the capped reader that already exists for MCP (`readBodyCapped`, `src/lib/mcp/server.ts:313-333`) — export it to a shared helper or duplicate the 20 lines — with `MAX_CHUNK` for `PATCH` and a documented `CANVIX_MAX_DESIGN_MB` (e.g. 16 MB) for design saves; add `Content-Length` pre-checks. For designs, also count `data:` image bytes separately from structure so a legitimate document with a few images still saves.

### 3.3 F-03 — Medium — comment display name is caller-chosen on both rails

**Where**
- REST: `src/app/api/designs/[id]/comments/route.ts:86` — `authorName` is sanitized for characters but not for *identity*; anyone (guest, no session) can post on any design by id (`:90-91` only checks the design exists).
- MCP: `src/lib/mcp/tools.ts:1169,1182,1190` — `comment_on_design` accepts an `author` argument ("Author display name") and stores it as `authorName`; the row's `authorId` is the fixed `agent:mcp` (`tools.ts:1189`).

**Exploit shape:** a guest posts `authorName: "Alice"` (the owner) with "Approved — ship it"; the thread renders exactly like Alice's comment. Via MCP, an agent (operator or user rail) can post as any name on a design it can reach; `agent:mcp` is in `authorId` but the UI keys display on `authorName`.

**Suggested fix:** for guests, prefix or badge the display name server-side (`"Guest · <name>"`) and refuse names equal to a participant/owner name in the same thread; for MCP, ignore `author` when it matches an existing participant or the design owner, or force a visible `"AI Agent (<name>)"` form. Store the role on the row (`kind: 'user' | 'guest' | 'agent'`) so the UI can render provenance instead of inferring it from the id prefix.

### 3.4 F-04 — Low — `originGuard` compares attacker-influenced values

**Where:** `src/lib/mcp/server.ts:148-169` (`originHost !== host`), with `host` taken from `x-forwarded-host` first (`:153`).

Under DNS rebinding the browser sends `Host: attacker.tld` *and* `Origin: http://attacker.tld`, so the comparison passes; on a direct exposure `X-Forwarded-Host` is not a forbidden header, so a browser script can set it (a CORS preflight is required, which blocks the request unless the deployment answers it permissively). Impact is limited because the MCP endpoint has no ambient browser credential — a rebound request still needs the bearer token. The fix for the GHSA pair is unaffected.

**Suggested fix:** compare `Host` against an explicit allowlist (`CANVIX_PUBLIC_URL`, `localhost:*`, configured hostnames) rather than to `Origin`, and only consult `X-Forwarded-Host` when `CANVIX_TRUST_PROXY=1`.

### 3.5 F-05 — Low — plugin documents served same-origin

**Where:** `src/app/api/plugins/[installId]/serve/[...path]/route.ts:92-101` (no session, `text/html` from `install.ts:51`), CSP at `src/lib/security/plugin-csp.ts:73-83` (`script-src 'self'`, no `sandbox` directive).

The design relies on the sandboxed iframe (`<iframe sandbox>` → opaque origin). Opening the asset URL top-level (browser "open frame in new tab", or a link) runs the plugin's script **in the Canvix origin** with the user's session; `connect-src` blocks `fetch` exfiltration and `form-action 'none'` blocks forms, but same-origin GET navigations and DOM phishing remain. `installId`s are unguessable, so this needs the id (any user who has the plugin installed has it).

**Suggested fix:** add `sandbox allow-scripts` (without `allow-same-origin`) to `pluginServeCsp` — the document then gets an opaque origin even when navigated top-level, which is exactly the iframe's model; longer term serve plugin assets from a separate origin.

### 3.6 F-06 — Low — media bytes readable by id, publicly cacheable

**Where:** `src/app/api/media/[id]/route.ts:193-200` (no session, no attribution check), `:229,248` (`Cache-Control: public, max-age=31536000, immutable`).

By design: designs embed `/api/media/<id>` and must render for viewers. Consequences to document: anyone with an id (shared in a design, a screenshot's DOM, logs) fetches the bytes forever; `public` lets shared caches store private uploads. Suggested: `Cache-Control: private` when the row has an `ownerId` and the requester is not the owner, or move to signed URLs (`?sig=<hmac(id,exp)>`) minted when a design is served.

### 3.7 F-07 — Low — exported SVGs fetch remote images; nested SVG data URLs

**Where:** `src/lib/svg-export.ts:60-69` (`safeHref` allows any `http(s)` URL and any `data:image/*`), `:594,696` (`<image href=…>`).

`inlineMediaImages` (`:96-129`) inlines only `/api/media/` URLs; a design with an `https://` image (e.g. added through the editor's URL field or MCP `add_image` fallbacks) produces a file that requests the third-party host whenever it is opened — a tracking vector for shared exports. `data:image/svg+xml` is also accepted; inside `<image>` it is an inert image in every browser, so this is **not** an XSS path, but it contradicts the "SVG is structurally absent" stance of the media store.

**Suggested fix:** inline `http(s)` images at export time through the SSRF guard (`safeFetch`, same caps as `fetchImageAsDataUrl`, `tools.ts:260-290`) and emit a visible placeholder when the fetch fails; restrict `safeHref` data URLs to raster types for `image`/`frame` elements.

### 3.8 F-08 — Info — rate-limit keying on a spoofable header

`src/lib/rate-limit.ts:128-136` and `src/lib/ai/provider.ts:570` use the left-most `X-Forwarded-For` value. Documented (`rate-limit.ts:14-21`) as the proxy contract; on a bare `next start` a client rotates the header to get a fresh bucket (including the MCP 120/min limiter that bounds operator-token guessing — the token's entropy is the real defence). Suggested: `CANVIX_TRUST_PROXY_HOPS` so the *Nth-from-the-right* entry is used.

### 3.9 F-09 — Info — scope names under-describe authority

`src/lib/auth/api-key.ts:28` defines `designs:read`, `designs:write`, `mcp`. No REST route consumes `designs:write` (the v1 rail is read-only: `src/app/api/v1/designs/route.ts:39`, `[id]/route.ts:33`), while `mcp` (`server.ts:199`) grants read, write, **delete**, comments and AI generation billed to the owner's BYOK providers (`tools.ts:511-513`). `all` (`api-key.ts:50-52`) therefore includes `mcp`. Suggested: either ship a `designs:write` REST surface or document `mcp` as "full design control + AI spend" in the key-creation UI.

### 3.10 F-10 — Info — operator token starting with `cvx_` locks the operator out

`server.ts:126-127` and `:443-445`: a `CANVIX_MCP_TOKEN` beginning with `cvx_` matches in `checkAuth` but is then routed to the user rail by `resolveMcpAuth` (`:178`) and rejected as an unknown key. Fail-closed; add a startup warning or refuse such a token in `.env` validation.

### 3.11 F-11 — Info — driver error text reaches the MCP caller

`server.ts:290` returns `err.message.slice(0, 200)`. Prisma errors can contain table/column names. Suggested: map known validation errors to messages, log the rest server-side and return a generic text.

### 3.12 F-12 — Info — `textLength=""`

`src/lib/svg-export.ts:402` emits `textLength=""` whenever a list-text line has a measured width. Empty `textLength` is invalid; browsers ignore it, strict vector editors may complain. Emit `textLength="<n>"` with the measured width or omit the attribute.

---

## 4. Checked and found sound (regression surface of the three fixes)

**MCP auth rails (`server.ts`, `api-key.ts`, route)**
- One bearer parser for both rails: `/^Bearer\s+(.+)$/i` (`server.ts:102`, `api-key.ts:96`) — scheme case-insensitive, whitespace trimmed in both places, so `bearer cvx_…`, `BEARER   cvx_…`, tab-separated variants all resolve to the user rail and a bogus key is a hard 401 (`server.ts:180-191, 433-436`).
- The operator rail is reached **only** by an exact timing-safe match of `CANVIX_MCP_TOKEN` (`server.ts:443-455`); `tokenMatches` compares equal-length buffers (`:55-65`). No `?? OPERATOR_AUTH` default remains in the request path.
- User-rail scope: `getDesign` filters by `ownerId` (`tools.ts:153-160`); writes are re-scoped with `updateMany`/`deleteMany` + `ownerId` (`tools.ts:167-175, 1044-1051`); created rows carry `ownerId` (`tools.ts:483, 551`); AI calls resolve the owner's BYOK providers, never the operator's (`tools.ts:511-513, 1276, 1365`); `mcp` scope is required explicitly (`server.ts:199-208`).
- Existing tests cover the case-variant bypass end to end (`src/lib/mcp/byo-mcp.test.ts:255-301`) and the owner scoping (`:316-357`).
- Body cap and batch cap on the transport (`server.ts:303-333, 358-360`).

**SVG export (`svg-export.ts`, `sanitize-svg.ts`)**
- Every interpolated attribute value passes `sanitizeExportDocument` (`svg-export.ts:841-869`) which strips `"`, `<`, `>` from all strings except the eight keys that are rendered through `esc()`/`safeHref()`/`sanitizePathData()`/`sanitizePluginSvg()` (`:831`). Each exempt key was traced to an escaped sink: `text`/`name`/`title`/`url`/`src`/`href` → `esc()` or `safeHref()` (`:445, 594, 785-786`), `pathData` → `sanitizePathData()` (`:805-809`), `svg` → `sanitizePluginSvg()` (`:610-612`).
- No `foreignObject`, no event attributes, no `javascript:` hrefs can be produced: plugin/sticker markup goes through the accept-or-reject sanitizer (`sanitize-svg.ts:93-200`; tag allowlist, `on*`/`javascript:` rejection, `url()` restricted to `data:`/`#`, CDATA/DOCTYPE/ENTITY/PI refused).
- Import paths: sticker `svg` is rendered on canvas as an `<img>` data URL (`src/components/editor/canvas/element-node.tsx:320`), plugin output is sanitized before caching (`renderer-cache.ts:209`), media-store SVG uploads must pass the same sanitizer before storage and on every GET (`sniff.ts:155, 162-170, 182`).

**Media store**
- Exact MIME allowlist with aliases (`sniff.ts:45-90`), magic-byte proof at finalize (`:150-158`), per-response re-verification (`:176-184`), and the hard headers `nosniff` + `default-src 'none'; sandbox` on every media response (`media/[id]/route.ts:31-34`) — which also neutralises CSS exfiltration tricks (`image-set()` string URLs) inside sanitised SVGs.
- Ownership enforced on append/finalize with a flat 404 (`media/[id]/route.ts:72-78, 136-139`); dedupe is scoped to the same attribution (`:155-164`).

**Path traversal**
- Fonts: name regex + registry lookup, never a filesystem walk (`fonts/site/[file]/route.ts:26-36`).
- Plugin assets: `..`/`\`/leading-`/` rejected and the path is matched against DB rows, not the filesystem (`plugins/[installId]/serve/[...path]/route.ts:50-67`).

**CSRF / sessions**
- Cookie flags `HttpOnly` + `SameSite=Lax` (+`Secure` in production) for sessions, anon and comment-author cookies (`session.ts:40-47`, `anon.ts:53-60`, `author.ts:33-42`); every mutating route calls `isSameOrigin` first; a missing `Origin`/`Referer` is treated as a non-browser client (`csrf.ts:23`), which is correct because those clients carry no ambient cookie.

---

## 5. Workspace backup — design and implemented core

### 5.1 What exists today

| Path | What it does | Why it is not a workspace backup |
| --- | --- | --- |
| `docs/BACKUP-AND-RESTORE.md` | `pg_dump -Fc` of the whole instance + restore drill | Instance-level: every account, `Session`/`ApiKey` id hashes, `AppConfig`, `UserAIProvider.apiKey` (BYOK keys!) travel in the dump; restores only into the same schema with the same tooling; no per-user portability |
| `src/components/editor/ExportDialog.tsx` (`:257-260`), `src/lib/svg-export.ts`, `src/lib/pdf-export.ts`, `src/lib/pptx-export.ts`, `src/lib/gif-export.ts`, `src/lib/video-export.ts` | Render exports of **one design** (SVG/PNG/PDF/PPTX/GIF/MP4) | Rendered output, not editable data; no folders, versions, comments, brand kits, templates or media library |
| MCP `export_design` format `json` (`tools.ts:1115-1117`) | `{ design_id, name, width, height, pages }` of one design | Single design, no metadata tree, no checksums |
| `src/lib/pptx/zip-writer.ts` | In-memory ZIP writer (CRC-32, STORED/DEFLATE) | Holds every entry in RAM — fine for a deck, not for a 15 GB workspace |
| `scripts/media-gc.ts` | Garbage-collects unreferenced media | Deletion, not backup |

### 5.2 Archive format — `canvix-workspace` v1 (`.cvxw`)

A ZIP whose **first entry is `manifest.json`**:

```
manifest.json                 format, version, schemaVersion, exportedAt, appVersion,
                              counts, files[{path, kind, refId, size, sha256}], media[{id, path, mime, name, size}]
folders.json                  { folders: [{ id, name, createdAt, updatedAt }] }
designs/<designId>.json       { id, name, width, height, pages, thumbnail, source, folderId, deletedAt, createdAt, updatedAt }
versions/<designId>.json      { designId, versions: [{ id, label, name, width, height, pages, createdAt }] }   (only when non-empty)
comments/<designId>.json      { designId, comments: [{ id, pageId, x, y, elementId, authorName, authorColor, body, parentId, resolved, createdAt, updatedAt }] }
brand-kits.json               [{ id, name, colors, palettes, headingFont, bodyFont, logos, createdAt, updatedAt }]
templates.json                user templates [{ id, name, category, width, height, pages, accent, createdAt }]
media/<mediaId>.<ext>         raw bytes of FINALIZED media (extension from the stored MIME)
```

Design rules:
- **One entry per design** (not one giant `designs.json`) so the restore can stream, skip, and report per design, and so a single corrupted entry does not void the workspace.
- **Folder tree as rows + `designs[].folderId`** — folders are a flat table in the schema (`prisma/schema.prisma:196-208`), so no nested-directory encoding is needed.
- **Checksums per entry** (`sha256`, lowercase hex) and `size`; the manifest itself is verified by the sidecar `<archive>.sha256` the download route emits, and by ZIP's own CRC-32.
- **`schemaVersion` = the Prisma migration name** of the source database (e.g. `0016_agent_run_state`, the latest in `prisma/migrations/`). Migration names are zero-prefixed and ordered, so compatibility is a numeric comparison (§5.5).
- **Dates ISO-8601 UTC**, JSON with 2-space indentation and a trailing newline — deterministic bytes, so the same rows always produce the same checksums (re-exports are diffable).

### 5.3 Secret hygiene — what never enters an archive

| Excluded | Why |
| --- | --- |
| `User` (incl. `passwordHash`), `Session`, `ApiKey`, `UserAIProvider` (BYOK `apiKey`), `AppConfig`, `PluginInstall`/`PluginAsset`, `DesignEvent`, `Presence`, `AIUsage`, traffic tables | Credentials, secrets, operator configuration or ephemeral state — not workspace content |
| `ownerId`, `anonKey` on designs/folders/kits/templates | Instance-local attribution; a restore re-attributes everything to the importing account |
| `Comment.authorId` | **For guests it is `guest:<bearer token>` (finding F-01)** — exporting it would put a live credential into a portable file |
| `.env`, `CANVIX_MCP_TOKEN`, provider keys | Never read by the exporter at all |

Three enforcement layers (all in the implemented core): **structural** (only the allow-listed models are accepted by any function), **projection** (every exporter copies explicit columns), and a **scanner** (`scanForSecrets`) that refuses an entry when a denied key (`apiKey`, `password`, `token`, `authorization`, `ownerId`, …) or a credential-shaped string (`cvx_…`, `sk-…`, `ghp_…`, `xox…`, `AKIA…`, `PRIVATE KEY`, `postgres://user:pass@`, `Bearer …`) appears anywhere in free-form JSON such as `pages` — the place a plugin or an agent could have written a key.

### 5.4 Memory: 1 GB host, 15 GB database

- The core is **per-entry**: it converts one row into one `Uint8Array` and immediately reduces it to a `{path, size, sha256}` summary for the manifest; bytes are never accumulated (`buildWorkspaceManifest` consumes summaries only; `verifyWorkspaceArchive` accepts a generator).
- The integration layer must:
  1. Read rows with **cursor pagination** (`take: 50`, `orderBy: { id: 'asc' }`, `cursor: { id }`) for designs/versions/comments; media in batches of ~10 with `bytes` selected **per row** (max 32 MB each by `CANVIX_MAX_MEDIA_MB`).
  2. Write to a **streaming ZIP**: a `ZipStreamer` variant of `src/lib/pptx/zip-writer.ts` that writes local headers + data as each entry arrives and emits the central directory + EOCD at the end (STORED for media — already compressed — DEFLATE for JSON via `CompressionStream`). Memory bound: one entry (≤ 32 MB) + buffers.
  3. Pipe the stream to the response (`Content-Disposition: attachment`) and, in parallel, to a temp file if a shareable link is wanted; emit `<name>.sha256` for the whole archive.
  4. Budget guard: refuse the run if free memory is below ~256 MB (`os.freemem()`), and cap `thumbnail` data URLs at the per-design limit already enforced elsewhere.

### 5.5 Restore validation (ordered, each step refuses on failure)

1. **Container**: ZIP parses, first entry is `manifest.json`, no duplicate names, every name passes `isSafeArchivePath` (no `..`, `\`, absolute or control characters).
2. **Manifest structure**: `parseManifest` → `format`, `version === 1`, `schemaVersion`, ISO `exportedAt`, every `files[]` row has a 64-hex `sha256` and integer `size`, every `media[]` row points at a listed path.
3. **Integrity**: `verifyWorkspaceArchive` re-hashes every entry as it is streamed; any mismatch, size difference, missing or unlisted entry aborts before a single row is written.
4. **Schema gate**: `checkRestoreCompatibility` — exact match proceeds; archive **older** than the instance proceeds only after `prisma migrate deploy` has been confirmed on the target; archive **newer** than the instance is refused ("upgrade Canvix first").
5. **Referential pre-check**: `collectMediaIds` over every `designs/*.json` + `versions/*.json`, then `missingMediaReferences` — missing media is reported to the user as "N images will be placeholders", not a silent failure.
6. **Import into the target account**: create new ids for every row (ids are instance-local and may collide), build the `oldId → newId` maps, write folders → designs (with `folderId` remapped) → versions → comments (author re-attributed to the importing account, `authorId` never restored) → brand kits → templates → media; then `remapMediaIds` rewrites `/api/media/<old>` references inside `pages` **before** the design row is written.
7. **Post-restore verification**: counts in the manifest vs `COUNT(*)` for the importing account; a sample of three designs rendered through `exportPageToSVG` to prove the documents load; the restore report lists skipped items (missing media, legacy comments) explicitly.
8. All steps run inside a transaction per design batch so a failure midway leaves no half-imported designs.

### 5.6 Integration points (exact, for the implementing milestone)

| Piece | Location | Notes |
| --- | --- | --- |
| Admin-only download route | `src/app/api/admin/backup/route.ts` (new, `GET`) | `requireAdmin(req)` from `src/lib/admin/guard.ts`; `APP_VERSION` from `src/lib/observability.ts`; streams `application/zip` + `Content-Disposition` |
| Admin-only restore route | `src/app/api/admin/restore/route.ts` (new, `POST` multipart) | Same guard; enforces a body cap on the multipart envelope (learn from F-02) |
| Schema version source | generated at build time into `src/generated/schema-version.ts` from `prisma/migrations/` (the repo already generates `src/generated/prisma`) | Avoids reading the filesystem at runtime (standalone output) |
| Streaming ZIP | new `ZipStreamer` in `src/lib/pptx/zip-writer.ts` (or `src/lib/backup/zip-streamer.ts`) reusing `crc32`/`deflateRaw` | Keep the in-memory `ZipWriter` untouched for PPTX |
| Queries | `src/lib/backup/workspace-export-job.ts` (new) — cursor-paginated reads, calls the pure core | Pure core stays free of Prisma (that is what makes it testable) |
| UI | "Download workspace backup" in `/admin` + "Restore from archive" with the §5.5 report | Progress via the existing admin realtime channel |
| Docs | extend `docs/BACKUP-AND-RESTORE.md` with "Workspace archive vs `pg_dump`" | Keep `pg_dump` as the disaster-recovery path; the archive is the portability path |

### 5.7 Implemented in this sprint (pure core, no routes/UI)

`src/lib/backup/workspace-export.ts` — the portable, verifiable core described above:
- constants and types for the format; `safeSegment` / `isSafeArchivePath` (traversal guard for export **and** untrusted manifests);
- allow-list exporters `exportFolders`, `exportDesign`, `exportDesignVersions`, `exportDesignComments`, `exportBrandKits`, `exportUserTemplates`, `exportMedia` (+ `mediaEntryPath`);
- `scanForSecrets` / `DENIED_JSON_KEYS` and fail-closed `assertClean` inside every exporter;
- `summarizeEntry` (sha256 + size), `buildWorkspaceManifest` (summaries only), `serializeManifest` / `parseManifest` / `validateManifest` (`ManifestError`);
- `verifyWorkspaceArchive` (lazy, generator-friendly), `checkRestoreCompatibility`;
- `collectMediaIds`, `remapMediaIds`, `missingMediaReferences`.

`src/lib/backup/workspace-export.test.ts` — 27 unit tests (§6) covering projection, determinism, secret refusal, path safety, manifest round-trip and tamper rejection, verification of intact/tampered/missing/unlisted entries, schema gating, and media reference collection/remap.

---

## 6. Verification

| Command | Result |
| --- | --- |
| `npx vitest run src/lib/backup/workspace-export.test.ts` | ✅ 27 passed (1 file), 389 ms |
| `npx eslint src/lib/backup/workspace-export.ts src/lib/backup/workspace-export.test.ts` | ✅ 0 errors, 0 warnings |
| `npx tsc --noEmit --strict --skipLibCheck --target es2017 --module esnext --moduleResolution bundler --lib dom,dom.iterable,esnext --types node src/lib/backup/workspace-export.ts` (single-file type-check with the project's compiler options) | ✅ exit 0, no diagnostics |

No other suites, builds or installs were run (sprint rules). Nothing in `src/lib/mcp`, `src/lib/auth`, `src/lib/svg-export.ts`, `src/lib/media`, `src/lib/comments` or the routes was modified.

---

## 7. Blocked / out of ownership

- F-01 to F-12 are **report-only**: the fixes live in authentication/authorization/sanitization code that this agent must not modify. Recommended order: F-01 (credential in public listing), F-02 (memory DoS on the documented 1 GB hosts), F-03, then the hardening items.
- The backup **routes, streaming ZIP writer, Prisma job and admin UI** (§5.6) are not implemented here — they need new files outside this agent's ownership list; the core they call is ready and tested.
- `SECURITY.md`'s "Hardening already in place" paragraph still says SVG is "structurally rejected" by the media store (`SECURITY.md:100-105`); since v0.36.3 sanitised SVG is accepted. Only the supported-versions table was in scope for edit, so this text is flagged for the maintainer.
