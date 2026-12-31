# AI Reliability Audit — v0.36.4 (strategy sprint 2026-12, Agent 1)

**Scope:** every server path that calls an AI provider, the rate limiter, the capability probe, the
retry/timeout paths, and the telemetry that records outcomes (`AIUsage`). **Baseline:** worktree of
`mir-ashiq/canvix` at `eb11123` (v0.36.4), branch `sprint/strategy-2026-12`.
**Method:** static trace of the code; every claim cites `file:line`. Numbers that cannot be derived from
the repository are marked **UNVERIFIED**. No call site was changed — the only code added is a pure,
unit-tested classifier (`src/lib/ai/failure-classifier.ts`).

---

## 1. Headline

1. **The "AI failure" counters conflate config state with provider failure.** `withProvider` writes
   `ok=false` for the *unconfigured* 503 exactly as it does for a provider 500 or a rejected key
   (`src/lib/ai/provider.ts:774-777` vs `:792-797`), and every admin surface counts `ok=false` as
   "failed" (`src/components/admin/overview.tsx:84-100`, `realtime.tsx:211`, `logs.tsx:196,276`,
   `src/lib/admin/logs.ts:124-127`, `src/lib/admin/realtime.ts:162-173`). An instance where nobody
   configured a key reports a **100 % AI failure rate** for every AI click that reaches the route.
2. **The same counters hide real failures.** Handlers that *return* an error response instead of
   throwing (unparseable JSON → 502/422, `design-agent` `failed-honestly` → 422, the video route's
   502s) are logged `ok=true` with that status (`provider.ts:783-787`); the SSE design agent logs
   `ok=true, status=200` before the run starts (`src/app/api/ai/agent/route.ts:800`), so every
   in-stream failure is invisible to `AIUsage`.
3. **Transport failures lose their cause.** `describeProviderError` reads only `err.message`
   (`provider.ts:659-667`); Node's `TypeError: fetch failed` carries the real code on
   `err.cause.code` (ECONNREFUSED, ENOTFOUND, …), which is dropped. The row then reads
   `status=502, error="fetch failed"` (`provider.ts:794`) — indistinguishable from a provider 502.
4. **Timeouts/OOM on small VPSes produce no row at all.** The SDK's `fetch` has no `AbortSignal`
   (`node_modules/z-ai-web-dev-sdk/dist/index.js:96-100`); a hung call ends when the platform kills
   the request (`maxDuration = 60`, e.g. `src/app/api/ai/write/route.ts:6`) or the client gives up —
   `withProvider`'s `catch` never runs, so nothing is recorded. On self-hosted Node `maxDuration` is
   not enforced by Next (UNVERIFIED for this deployment shape) — a hung socket then blocks until the
   peer closes it.
5. **The public "~65–80 % AI-call failure rate" is not reproducible from the repository** (UNVERIFIED).
   No public endpoint publishes an AI failure rate (`/api/health` only lists tables,
   `src/app/api/health/route.ts:25`). The only failure rates are admin-only, and per (1)–(3) they
   over-count config state and under-count schema/stream failures. The rate should be re-derived
   from bucketed rows (§4) before it is cited again.

---

## 2. The request path, end to end

### 2.1 Entry: `withProvider` (`src/lib/ai/provider.ts:732-810`)

| Step | Line | Behaviour | Recorded in `AIUsage`? |
|---|---|---|---|
| admin kill switch | `:741-744` | `503 FEATURE_DISABLED` | **no** |
| same-origin guard (POST) | `:749-751` | `403 CSRF_REJECTED` | no (not an AI outcome) |
| local rate limit | `:752-758` | `429` + `Retry-After` | **no** |
| session → BYOK-first slot resolution | `:762-763` → `resolveSlotForUser` `:177-190` → `pickSlot` `:197-246` | chain: user provider → multi table → legacy DB → env → `.z-ai-config` | — |
| client construction | `:765-772` (`makeClient` `:355-406`) | a throw is swallowed (`console.error`), `ctx` stays null | **mislabelled** as unconfigured (next row) |
| no provider / no client | `:773-779` | `503 NO_PROVIDER` (`:671-679`) | **yes — `ok=false`, `status=503`, `provider="no-provider (<slot>)"`** |
| handler returns a response | `:780-788` | any status | **yes — `ok=true` regardless of `out.status`** |
| handler throws | `:789-808` | `502 PROVIDER_ERROR` + scrubbed detail | **yes — `ok=false`, `status=info.status ?? 502`** |

Slot map: `FEATURE_SLOTS` `provider.ts:266-283`; kill-switch map `FEATURE_FLAGS` `:698-713`.

### 2.2 Routes

| Route | `withProvider` feature / slot | Local limit | Provider call | Failure returned, not thrown (→ logged `ok=true`) |
|---|---|---|---|---|
| `POST /api/ai/write` | `write` / text | 20/60 s (`write/route.ts:34`) | `chat.completions.create` `:35-49` | empty reply → 502 `:58-60` |
| `POST /api/ai/translate` | `translate` / text | 15/60 s (`translate/route.ts:58`) | `:59-66` | unparseable JSON → 502 `:70-72` |
| `POST /api/ai/assistant` | `assistant` / text | 20/60 s (`assistant/route.ts:244`) | `:362-370` | parse failure degrades to plain text 200 `:374-377` |
| `POST /api/ai/image` | `image` / image | 5/60 s (`image/route.ts:27`) | `images.generations.create` `:28-32` | no image → 502 `:43-45` |
| `POST /api/ai/image-edit` | `image-edit` / imageEdit | 5/60 s (`image-edit/route.ts:87`) | `images.generations.edit` `:95-100` | no image → 502 `:108-110`; provider 422 `source_image_not_editable` → 422 `:127-137` |
| `POST /api/ai/magic-layers` | `magic-layers` / vision | 10/60 s (`magic-layers/route.ts:34`) | `createVision` via `visionChatWithRetry` `:59-72` (`src/lib/ai/vision-retry.ts:11-30`) | schema-invalid analysis → 422 `:76-80` |
| `POST /api/ai/alt-text` | `alt-text` / vision | 20/60 s (`alt-text/route.ts:47`) | `createVision` `:48` | no description → 502 `:72` |
| `POST /api/ai/theme` | `theme` / text | 6/60 s (`theme/route.ts:47`) | text completion | unparseable → 502 `:73` |
| `POST /api/ai/notes` | `notes` / text | 5/60 s (`notes/route.ts:74`) | text completion | unparseable → 502 `:101`; no notes → 502 `:105` |
| `POST /api/ai/plan` | `plan` / text | 5/60 s (`plan/route.ts:58`) | text completion | unparseable → 502 `:95`; no pages → 502 `:103` |
| `POST /api/ai/design-agent` | `design-agent` / text | 6/60 s (`design-agent/route.ts:65`) | pipeline `runDesignAgent` `:79-91`; model adapter `src/lib/design-agent/byok-adapter.ts:52-75` | outcome ≠ passed → 422 / 499 `:93-104` (provider throws propagate → `ok=false`) |
| `POST /api/ai/agent` (SSE) | `assistant` / text | 20/60 s (`agent/route.ts:199`) | `chatResilient` (`src/lib/ai/chat-resilience.ts:170-198`) per turn `:332-343` | stream opened 200 `:800-814`; errors emitted as SSE `type:'error'` `:783-789` |
| `POST /api/ai/agent/vision` | **no `withProvider`** | none | `critiqueWithVision` (`agent/vision/route.ts:74-80`) | unconfigured → 503 `:61-68`; failure → 502 `:85-87` — **never recorded** |
| `POST /api/ai/video` | `video` / video | 3/60 s (`video/route.ts:151`) | raw `fetch` `:159-163`, `:180-184` (no SDK video surface) | rejection → 502 `:196-207` — handler ignores `ctx` and re-resolves the **instance** chain `:152` (BYOK video providers are never used here; see §5) |
| `GET /api/ai/video` (poll) | none | `video-poll` 60/60 s `:226` | `fetch` `:237`, `:302` | explicit `recordUsage` per poll `:247,260,274,289,314,318` — every poll is an "AI call" row |
| `GET /api/ai/capabilities` | none | — | probes only (`hasProviderForSlotForUser` `:38-46`) | — |

### 2.3 MCP rail (`POST /api/mcp` → `src/lib/mcp/server.ts` → `src/lib/mcp/tools.ts`)

Auth first (`server.ts:106-139`, user rail `:173-211`), then `tools/list` / `tools/call`
(`server.ts:382-386`, `toolsCall` `:277-293`). Only two tools call a provider: `generate_design`
(`tools.ts:490-570`) and `vision_ground` (`tools.ts:1251-1330`); `get_capabilities` probes the text
slot only (`tools.ts:1365`). Accounting is hand-written and inconsistent (§3.5).

### 2.4 Rate limiter, probe, retries

- **Rate limiter** — in-memory sliding window keyed `feature:IP` (`provider.ts:546-593`); IP from
  `x-forwarded-for` / `x-real-ip` (`:569-572`); `CANVIX_RATE_LIMITS=off` bypass (`:568`). Per
  process: multi-instance deployments get N× the budget. A limited request is never recorded.
- **Capability probe** — per-slot "Test" buttons (`src/lib/ai/probe.ts:111-291`, 25 s timeout `:20`).
  `classifyProbeError` (`probe.ts:43-93`) is the only classifier in the codebase today: 404/405 =
  endpoint not served, 401/403 = credentials, other 4xx = reachable, **everything else** (timeout,
  network, 5xx) = "did not answer in time" (`:86-92`).
- **Retries** — `chatWithRetry`/`chatResilient` (`chat-resilience.ts:76-106`, `:170-198`), used only
  by the SSE agent (`agent/route.ts:332-343`); `isTransientError` (`:38-50`) splits transient vs
  permanent for retry purposes. **No attempt or failover is written to `AIUsage`** — the comment at
  `agent/route.ts:274-277` ("every attempt … rides AIUsage accounting") is not true of the code; the
  `onRetry` hook only `console.warn`s (`agent/route.ts:337-339`). `visionChatWithRetry`
  (`vision-retry.ts:11-30`) retries one 422 "could not be screened" class once. `withProvider` itself
  has no retry (`provider.ts:780-809`).

---

## 3. Failure buckets and what the telemetry conflates

### 3.1 Taxonomy

| Bucket | Meaning | Typical signal today |
|---|---|---|
| `unconfigured` | no server **or** BYOK key answers the slot — nothing was attempted | `ok=false, status=503, provider="no-provider (<slot>)"` |
| `feature_disabled` | admin kill switch | `503 FEATURE_DISABLED` — **no row** |
| `user_error` | invalid/expired user key, quota/billing, bad model id, mis-wired slot (endpoint 404), provider refusal | `ok=false, status=401/403/402/400/404/422` |
| `rate_limited` | provider 429 | `ok=false, status=429` |
| `timeout` | provider/probe/gateway timed out | `ok=false, status=502 or 504, error="provider timed out"` |
| `network` | unreachable provider (DNS, refused, reset, TLS) — the small-VPS/DNS class | `ok=false, status=502, error="fetch failed"` |
| `server_error` | true provider 5xx | `ok=false, status=500-504` |
| `schema_failure` | provider answered 2xx, reply unusable (JSON/shape validation) | `ok=**true**, status=422/502` |
| `code_bug` | Canvix-side exception (TypeError, client construction, invariant) | `ok=false, status=502` or **mislabelled** `503 no-provider` |
| `aborted` | client cancelled (499) | `ok=true, status=499` |
| `timeout/oom (process killed)` | platform `maxDuration` or OOM kill | **no row** |

### 3.2 Evidence of conflation

| # | Evidence | Effect |
|---|---|---|
| C1 | `provider.ts:774-777` writes `ok=false` for the unconfigured exit; `provider-logging.test.ts:153-169` pins this as the contract (`expect(row.ok).toBe(false)`, `status 503`). | **unconfigured → "failed"** |
| C2 | `provider.ts:791-797` — every thrown value becomes one row: `ok=false`, `status=info.status ?? 502`, `error=info.message`. `describeProviderError` (`:659-667`) extracts only `/status (\d{3})/`; no bucket, no `cause`. | **timeout, network, server_error, user_error, code_bug → one `ok=false` counter**, separated only by a status that is *Canvix's default* (502) when the provider never answered |
| C3 | `provider.ts:783-787` — `ok=true` with `status: out.status`. Routes returning 502/422 from inside the handler: `write:59`, `translate:71`, `image:44`, `image-edit:109,136`, `magic-layers:78`, `alt-text:72`, `theme:73`, `notes:101,105`, `plan:95,103`, `design-agent:93-104`, `video:197-207`. | **schema_failure → "success"** |
| C4 | `agent/route.ts:800-814` returns the SSE `Response` (200) before `start()` runs; failures are emitted in-stream `:783-789`. `withProvider` has already written `ok=true`. | **agent code_bug / server_error / timeout → "success"** |
| C5 | `provider.ts:766-772` swallows a `makeClient` throw; `:773-779` then records it as `no-provider`. | **code_bug → "unconfigured"** (and "unconfigured" itself is already "failed") |
| C6 | `provider.ts:741-758` — kill switch and local 429 return before any accounting. | **feature_disabled, local rate_limited → invisible** |
| C7 | `agent/vision/route.ts` has no `recordUsage` at all (`:61-88`). | **vision critique outcomes → invisible** |
| C8 | SDK fetch has no signal (`z-ai-web-dev-sdk/dist/index.js:96-100`); routes declare `maxDuration=60` (`write/route.ts:6` et al.). | **timeout/oom (killed) → no row** |
| C9 | `chat-resilience.ts` never calls `recordUsage`; `agent/route.ts:338` only warns. | **retry/failover attempts → invisible**; the comment at `agent/route.ts:274-277` claims otherwise |
| C10 | Readers: `logs.ts:121-129` (`errors += calls` when `ok===false`), `logs.tsx:196` (`errorRate = errors/total`), `overview.tsx:84-87` (`value - ok`), `realtime.ts:170-171` (`if (ok) bucket.ok++`), `realtime.tsx:211`. Row label `StatusChip` (`logs.tsx:97-103`) calls **any** 503 "unconfigured" — a real provider 503 is mislabelled at row level too. | the counters cannot see any of the distinctions above |

### 3.3 MCP rows (§2.3) carry even less signal

| Site | Row | Problem |
|---|---|---|
| `tools.ts:515` `generate_design`, no provider | `ok=false, provider="local"`, no status/error | counted as failure; indistinguishable from a crash |
| `tools.ts:554` success | `ok=true, provider="zai"` | label hardcoded — BYOK/multi providers are all "zai"; no model/status/duration |
| `tools.ts:566` any throw | `ok=false, provider="zai"`, no status/error | no reason at all |
| `tools.ts:547` unparseable JSON after retry | **no row** | schema failure invisible |
| `tools.ts:1277-1285` `vision_ground`, no provider | **no row** | inconsistent with `generate_design` |
| `tools.ts:1319/1326` | `ok=false`, no status/error | no reason |

### 3.4 Why a high "failure rate" is plausible on real instances (mechanism, not a measurement)

- Only four client sites consult `/api/ai/capabilities` before calling an AI route
  (`src/hooks/use-ai-capabilities.ts:27`, consumed by `ImageAI.tsx`, `MagicLayersDialog.tsx`,
  `AssistantApp.tsx`; `AIVideoCard.tsx:80`). `TranslateDialog.tsx:85`, `NotesAIGenerator.tsx:34`,
  `ImageAI.tsx:1115` (alt-text), `design-actions.ts:556,595`, `design-agent/client.ts:54,104` call the
  routes directly — on an instance with the text slot wired but vision/alt-text unwired, each click is
  a `503 NO_PROVIDER` → `ok=false` row (C1).
- Per-slot gaps are the common self-hosting shape: a chat-only key wires `text`, leaving `image`,
  `imageEdit`, `vision`, `video` empty (`providersSummary` counts resolved slots, `provider.ts:335-350`).
- `/api/ai/write` and `/api/ai/theme` have **no client call site** in `src/` (rg over `src` excluding
  tests, `src/app`, `src/lib/ai`) — they are reachable by same-origin POST only (UNVERIFIED whether a
  removed UI still calls them from outside the repo).

The actual share of each bucket on canvix.app is **UNVERIFIED** — it needs the bucketed query in §4.3.

---

## 4. What was built: a pure failure classifier

**Files:** `src/lib/ai/failure-classifier.ts` (new), `src/lib/ai/failure-classifier.test.ts` (new, 22 tests).
No imports, no DB, no call-site change.

```ts
classifyFailure({ ok, status, error, provider, err? }) → { bucket, reason, countsAsFailure }
classifyUsageRow(aiUsageRow)        // the exact queryAiLogs projection (logs.ts:138-148)
tallyBuckets(rows)                  // every bucket, FAILURE_BUCKETS order
isConfigState(bucket) · isInfrastructure(bucket) · BUCKET_LABEL
```

Precedence: success → config states (label `no-provider`, `NO_PROVIDER`/`FEATURE_DISABLED` text) →
thrown-value evidence (`cause.code`, `TimeoutError`/`AbortError`, `TypeError`→`code_bug` unless the
message is a transport error) → text evidence (quota/refusal, schema, timeout, abort, network) →
handler-returned status (`ok=true` + ≥400 → `schema_failure`) → numeric status of a thrown failure →
`unknown`. `countsAsFailure` is `false` for `ok`, `unconfigured`, `feature_disabled`, `aborted`.

What it resolves from today's rows alone: C1 (503 + `no-provider` label → `unconfigured`, while a real
503 with a provider label → `server_error`), C2's text cases (`fetch failed` → `network`, `provider
timed out` → `timeout`, quota 429 → `user_error`, `Cannot read properties` → `code_bug`), C3
(`ok=true` + 422/502 → `schema_failure`), C10 (bucketed counts). What it cannot resolve without
call-site changes: C4–C9 (no row or no signal) — see the wiring list.

### 4.1 Wiring plan — exact call sites (for a later milestone; none edited here)

| # | Call site | Change |
|---|---|---|
| W1 | `src/lib/ai/provider.ts:605-629` `recordUsage` | derive `bucket` via `classifyFailure({ ok, ...detail, provider, err })`; pass `countsAsFailure` (not `ok`) to `recordLiveAi` (`:612`); add `bucket`/`reason` to `UsageDetail` (`:598-603`) and, with a migration, to `AIUsage` (`prisma/schema.prisma:339-351`) |
| W2 | `provider.ts:783-787` success path | classify `out.status`; record `ok = status < 400 || status == null` so C3 rows stop counting as successes |
| W3 | `provider.ts:791-797` throw path | pass `err` so `cause.code`/`Error.name` reach the classifier; keep the scrubbed text |
| W4 | `provider.ts:741-744` and `:753-758` | record `feature_disabled` and local `rate_limited` exits (not counted as failures) |
| W5 | `provider.ts:766-779` | separate "client construction threw" (`code_bug`, keep `console.error`) from "no slot" (`unconfigured`) |
| W6 | `src/app/api/ai/agent/route.ts:783-797` | on the in-stream `catch`, write a terminal `recordUsage('assistant', …, false, { error })` with the bucket; today the run is logged as a success before it starts |
| W7 | `src/app/api/ai/agent/vision/route.ts:61-88` | add `recordUsage('vision_ground' | 'alt-text', …)` for the 503 and the 502/throw exits |
| W8 | `src/lib/mcp/tools.ts:515, 547, 554, 566, 1277-1285, 1319, 1326` | use `ctx.label ?? ctx.source` instead of `'zai'`, the `no-provider (<slot>)` label instead of `'local'`, pass `describeProviderError(err)` and record the unparseable-JSON exit |
| W9 | `src/app/api/ai/video/route.ts:151-207` | use the `ctx`/user-resolved slot (fixes §5.1) and either throw or record explicitly so provider rejections are `ok=false` |
| W10 | Readers — `src/lib/admin/logs.ts:113-129` (`groupBy` by bucket or bucket in JS), `src/app/api/admin/overview/route.ts:76-85`, `src/components/admin/overview.tsx:84-100`, `realtime.tsx:211`, `logs.tsx:97-103,196,276` | show "N failed (of M attempted)" using `countsAsFailure`, with config state shown separately ("not configured") |
| W11 | `src/lib/ai/chat-resilience.ts:101` (`onRetry`) / `agent/route.ts:337-339` | emit a retry/failover counter (not an `AIUsage` row) so transient-failure rates become visible |

### 4.2 Verification run

```
npx vitest run src/lib/ai/failure-classifier.test.ts                         → 22 passed
npx vitest run src/lib/ai/failure-classifier.test.ts src/lib/ai/provider-logging.test.ts src/lib/ai/chat-resilience.test.ts
                                                                             → 42 passed (3 files)
npx eslint src/lib/ai/failure-classifier.ts src/lib/ai/failure-classifier.test.ts → clean
npx tsc --noEmit | rg failure-classifier                                      → no errors in the new files
   (pre-existing, unrelated tsc errors remain: '@/generated/prisma/client' not generated in this
    worktree — src/lib/db.ts:2 etc. — and src/lib/svg-export-fonts.test.ts casts)
```

---

## 5. Other reliability findings (no changes made)

1. **Video POST ignores BYOK providers** — `withProvider('video')` resolves the *user's* slot
   (`provider.ts:763`) but the handler discards `ctx` (`video/route.ts:151`) and calls
   `resolveSlot('video')` — the instance chain only (`:152`). A user whose only video provider is
   their own gets `503 "No video provider configured."` (`:153-155`), logged as `ok=true, status=503`
   (C3). `video/route.test.ts` has no BYOK case (rg). The GET poll path has the same instance-only
   resolution (`:230`).
2. **Video polling inflates "AI calls"** — every status poll writes an `AIUsage` row
   (`video/route.ts:274, 318`), so one generation can contribute dozens of "calls", all `ok=true`
   while `in_progress`. Any per-call failure rate is diluted by polling.
3. **`design-agent` adapter double-calls on non-JSON-mode errors** — `byok-adapter.ts:59-74` catches
   *any* throw from the `response_format` call and retries without it; a 401/429 therefore costs two
   requests. (`agent/route.ts:234-262` gates the same fallback on 400/404/422-style messages — the
   adapter should mirror that.)
4. **`getZAI()` is dead code** (`provider.ts:540-542`; no caller outside tests) and `makeClient`'s
   "private constructor" cast relies on SDK internals (`provider.ts:383-390`).
5. **Rate limiter trusts `x-forwarded-for`** unconditionally (`provider.ts:569-572`) — spoofable when
   not behind a proxy that overwrites it; and it is per-process (§2.4).
6. **`StatusChip` labels every 503 "unconfigured"** (`logs.tsx:101`), including real provider 503s —
   the row-level counterpart of C1.
7. **`get_capabilities` reports AI availability from the text slot only** (`tools.ts:1365`), while
   `vision_ground` needs the vision slot; the "not configured … all other tools work" text
   (`:1373`) omits that `vision_ground` also needs a provider (see `docs/MCP-AND-AI-MODES.md`).

---

## 6. Recommendations (priority order)

1. **Stop counting config state as failure** — W1 + W10 (`countsAsFailure`), and show
   "Not configured" as its own state in the editor (proposal in `docs/MCP-AND-AI-MODES.md`).
2. **Make `ok` truthful** — W2/W3/W5/W6/W7/W9 so schema failures, stream failures and construction
   bugs are recorded with the right bucket.
3. **Re-derive the public failure rate** from bucketed rows before citing it; publish
   "attempted vs failed" with the config state excluded.
4. **Add a request-level timeout** (SDK `fetch` has none) via `AbortSignal.timeout` at the call sites
   or a wrapper in `makeClient`, so the timeout bucket produces a row instead of a platform kill.
5. **Fix the video BYOK mismatch and stop counting polls as AI calls** (§5.1–5.2).
6. **Gate the remaining AI entry points on `/api/ai/capabilities`** (`TranslateDialog`, `NotesAIGenerator`,
   alt-text, design-actions, design-agent client) so unconfigured clicks never reach the route.
