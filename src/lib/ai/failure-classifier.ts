// ─────────────────────────────────────────────────────────────
// AI failure classifier (strategy sprint 2026-12, Agent 1) — PURE.
//
// WHY THIS EXISTS (docs/strategy-sprint-2026-12/AI-RELIABILITY-AUDIT.md):
// AIUsage carries ONE boolean (`ok`) and every admin surface — the
// overview's "N failed" (src/components/admin/overview.tsx:84-100),
// the realtime tile's "N failed" (realtime.tsx:211), the Logs view's
// "N errors · X%" (logs.tsx:196,276) — counts `ok === false` as a
// failure. withProvider writes `ok: false` for the UNCONFIGURED 503
// (provider.ts:774-777) exactly like it does for a provider 500, a
// rejected key or a Canvix TypeError (provider.ts:792-797, status
// `info.status ?? 502`). So an instance with no key — where nothing
// was ever attempted — reports a 100 % AI failure rate.
//
// The reverse also happens: handlers that RETURN an error response
// instead of throwing (unparseable JSON → 502/422, design-agent
// `failed-honestly` → 422) are logged `ok: true` with that status
// (provider.ts:783-787), and the SSE agent stream records `ok: true,
// status: 200` before the run even starts (agent/route.ts:800).
//
// This module turns the signals that already exist at accounting time
// — the provider label, the HTTP status, the scrubbed error text and
// (optionally) the thrown value — into an explicit bucket. It has NO
// imports, touches no DB and changes no call site: the audit lists
// the exact places to wire it later.
//
// CONTRACT: pure functions of their inputs; safe to import from
// server or test code. Never log or return anything key-shaped — the
// caller passes already-scrubbed text (scrubErrorText).
// ─────────────────────────────────────────────────────────────

/** The explicit failure taxonomy, in display order. */
export const FAILURE_BUCKETS = [
  'ok',
  'unconfigured',
  'feature_disabled',
  'user_error',
  'rate_limited',
  'timeout',
  'network',
  'server_error',
  'schema_failure',
  'code_bug',
  'aborted',
  'unknown',
] as const

export type FailureBucket = (typeof FAILURE_BUCKETS)[number]

/** Short UI label per bucket (proposal — no UI edits in this sprint). */
export const BUCKET_LABEL: Record<FailureBucket, string> = {
  ok: 'Succeeded',
  unconfigured: 'Not configured',
  feature_disabled: 'Disabled by admin',
  user_error: 'Rejected — key, quota or request',
  rate_limited: 'Rate limited by provider',
  timeout: 'Timed out',
  network: 'Network / unreachable provider',
  server_error: 'Provider error (5xx)',
  schema_failure: 'Unusable AI reply',
  code_bug: 'Canvix bug',
  aborted: 'Cancelled',
  unknown: 'Unclassified',
}

/** What the accounting layer knows about one finished (or refused) AI call. */
export interface FailureSignals {
  /** the row's `ok` flag — `false` means withProvider saw a throw or no provider */
  ok?: boolean
  /** HTTP status carried by the error / response (AIUsage.status), when any */
  status?: number | null
  /** scrubbed reason text (AIUsage.error / describeProviderError().message) */
  error?: string | null
  /** AIUsage.provider — withProvider writes `no-provider (<slot>)` for the unconfigured exit */
  provider?: string | null
  /** the thrown value, when the caller still has it (Error name + cause.code refine the verdict) */
  err?: unknown
}

export interface FailureClassification {
  bucket: FailureBucket
  /** finer machine-readable reason inside the bucket (e.g. 'auth_rejected', 'quota', 'unusable_reply') */
  reason: string
  /** whether this row should count towards an "AI failure" rate. Config states, cancellations and
   *  successes do not — nothing was attempted, or the user chose to stop. */
  countsAsFailure: boolean
}

/** Config states: the feature cannot run on this instance/user as set up. Nothing was attempted. */
export function isConfigState(bucket: FailureBucket): boolean {
  return bucket === 'unconfigured' || bucket === 'feature_disabled'
}

/** Transport/infrastructure class (the "small-VPS" family): worth a retry, not a code change. */
export function isInfrastructure(bucket: FailureBucket): boolean {
  return bucket === 'timeout' || bucket === 'network' || bucket === 'server_error' || bucket === 'rate_limited'
}

/** Thrown-value surface the classifier reads — never the stack, never the raw object. */
export interface ThrownShape {
  name: string | null
  message: string
  /** Node error codes ride `cause.code` on `TypeError: fetch failed` (ECONNREFUSED, ENOTFOUND, …) */
  causeCode: string | null
}

/** Extract { name, message, causeCode } from any thrown value (pure, defensive). */
export function describeThrown(err: unknown): ThrownShape {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause
    const causeCode =
      cause && typeof cause === 'object' && typeof (cause as { code?: unknown }).code === 'string'
        ? (cause as { code: string }).code
        : null
    return { name: err.name, message: err.message, causeCode }
  }
  return { name: null, message: String(err ?? ''), causeCode: null }
}

// ── patterns ──────────────────────────────────────────────────
// Every pattern below is anchored to a string this codebase actually
// produces; the citations are where the text originates.

/** withProvider's unconfigured exit writes this provider label (provider.ts:774). */
const NO_PROVIDER_LABEL = /^no-provider\b/i
/** The 503 bodies for the two config states (provider.ts:672-674, 715-718, 776). */
const FEATURE_DISABLED = /FEATURE_DISABLED|disabled by the administrator/i
const NO_PROVIDER_CODE = /NO_PROVIDER|requires an AI provider configured|no provider configured for the/i
/** W4: withProvider's LOCAL limiter exit writes this provider label — the
 *  request never reached a provider, so it must not count as a provider
 *  failure (the operator's own throttle firing is visible, not deflating). */
const LOCAL_RATE_LIMIT_LABEL = /^local-rate-limit$/i

/** Provider refusals that money or a different provider fixes — quota/billing (OpenAI 429
 *  insufficient_quota, HTTP 402) and edit-only-own-images (image-edit/route.ts:128). */
const QUOTA =
  /insufficient_quota|exceeded your current quota|billing|out of credits|credit balance|payment required|quota (?:has been )?exceeded/i
const PROVIDER_REFUSAL = /source_image_not_editable|only edit images it (?:generated|did not generate)/i

/** Client-driven cancellation: design-agent maps req.signal.aborted → 499 (design-agent/route.ts:93). */
const ABORTED = /run cancelled|cancelled by the (?:caller|user)|client aborted|request aborted|\baborted\b|\b499\b/

/** Post-provider unusable replies — the routes' own strings (write:59, image:44, translate:71,
 *  theme:73, notes:101/105, plan:95/103, alt-text:72, magic-layers:78, mcp tools:547/1320). */
const SCHEMA =
  /not parseable|could not be decomposed|no usable|returned no (?:image|description|usable)|produced no usable|not valid json|invalid json|unexpected (?:token|end) of (?:json|input)|schema (?:validation )?fail|validation failed|failed to parse/i

/** Timeout family: probe.ts:118 'provider timed out'; undici DOMException names; AbortSignal.timeout. */
const TIMEOUT =
  /timed?\s?out|timeout|etimedout|und_err_(?:headers|body|connect)_timeout|\baborted\b/i

/** Transport family — the same list isTransientError treats as transient (chat-resilience.ts:46). */
const NETWORK =
  /fetch failed|econnrefused|econnreset|enotfound|eai_again|epipe|enetunreach|ehostunreach|socket hang up|network (?:error|request failed)|certificate|self[- ]signed|\btls\b|und_err_(?:socket|connect)|terminated/i

/** Canvix-side bugs: a TypeError/ReferenceError is never the provider's fault. */
const BUG_NAMES = /^(?:TypeError|ReferenceError|RangeError)$/
const BUG_TEXT = /cannot read propert|is not a function|undefined is not an?|is not iterable|invariant violation|maximum call stack/i

/** Status extraction when only text is available (describeProviderError already does this, provider.ts:661). */
function statusFromText(text: string): number | null {
  const m = text.match(/\bstatus (\d{3})\b/i) ?? text.match(/\(HTTP (\d{3})\)/i)
  return m ? Number(m[1]) : null
}

/**
 * Classify one AI call outcome into an explicit bucket.
 *
 * Precedence is deliberate — the FIRST match wins:
 *   1. success (ok && no error text && no non-2xx status)
 *   2. config states (unconfigured label / FEATURE_DISABLED / NO_PROVIDER text) — before any
 *      status logic, because withProvider's 503 is Canvix's own, not the provider's
 *   3. thrown-value evidence (Error name → code_bug; DOMException timeout/abort names;
 *      cause.code → network)
 *   4. text evidence in the error string (quota/refusal → user_error; schema; timeout; abort;
 *      network) — BEFORE the numeric status, because withProvider stamps `status ?? 502` on
 *      transport failures and a handler-returned 502 can hide a 2xx-but-unusable reply
 *   5. a handler-RETURNED error response (ok stayed true): 429 → rate_limited, 499 → aborted,
 *      anything else ≥ 400 → schema_failure (the provider answered; Canvix could not use it)
 *   6. the numeric status of a thrown failure (429 → rate_limited; 401/402/403 + other 4xx →
 *      user_error; 5xx → server_error; 499 → aborted)
 *   7. otherwise unknown (still a failure: it reached the accounting layer as one)
 */
export function classifyFailure(sig: FailureSignals): FailureClassification {
  const ok = sig.ok !== false
  const text = (sig.error ?? '').trim()
  const provider = sig.provider ?? ''
  const thrown = sig.err !== undefined ? describeThrown(sig.err) : null
  const status =
    typeof sig.status === 'number' && Number.isFinite(sig.status) ? sig.status : statusFromText(text)

  // 1. success
  if (ok && !text && !thrown && (status === null || (status >= 200 && status < 300))) {
    return { bucket: 'ok', reason: status === null ? 'ok' : `http_${status}`, countsAsFailure: false }
  }

  // 2. config states — nothing was attempted
  if (NO_PROVIDER_LABEL.test(provider) || NO_PROVIDER_CODE.test(text)) {
    return { bucket: 'unconfigured', reason: provider ? 'no_provider_label' : 'no_provider_503', countsAsFailure: false }
  }
  if (FEATURE_DISABLED.test(text)) {
    return { bucket: 'feature_disabled', reason: 'admin_kill_switch', countsAsFailure: false }
  }
  // W4: the LOCAL limiter exit — a provider was never called, so it is
  // visible telemetry but not a provider failure (kept out of the rate).
  if (LOCAL_RATE_LIMIT_LABEL.test(provider)) {
    return { bucket: 'rate_limited', reason: 'local_rate_limited', countsAsFailure: false }
  }

  // 3. the thrown value itself — transport evidence first, because Node's fetch failures
  //    are `TypeError: fetch failed` (a TypeError by name, a network error by nature)
  if (thrown) {
    const name = thrown.name ?? ''
    const code = thrown.causeCode ?? ''
    if (/^(?:ECONN|ENOTFOUND|EAI_AGAIN|EPIPE|ENET|EHOST|UND_ERR_(?:SOCKET|CONNECT))/.test(code)) {
      return { bucket: 'network', reason: code.toLowerCase(), countsAsFailure: true }
    }
    if (name === 'TimeoutError' || (code.startsWith('UND_ERR_') && /TIMEOUT/.test(code))) {
      return { bucket: 'timeout', reason: code ? code.toLowerCase() : 'timeout_error', countsAsFailure: true }
    }
    if (name === 'AbortError') {
      return { bucket: 'aborted', reason: 'abort_error', countsAsFailure: false }
    }
    if (BUG_NAMES.test(name) && !NETWORK.test(thrown.message) && !TIMEOUT.test(thrown.message)) {
      return { bucket: 'code_bug', reason: name.toLowerCase(), countsAsFailure: true }
    }
  }

  // 4. text evidence (the scrubbed reason the admin Logs view already shows)
  if (QUOTA.test(text)) {
    return { bucket: 'user_error', reason: 'quota', countsAsFailure: true }
  }
  if (PROVIDER_REFUSAL.test(text)) {
    return { bucket: 'user_error', reason: 'provider_refusal', countsAsFailure: true }
  }
  if (SCHEMA.test(text)) {
    return { bucket: 'schema_failure', reason: 'unusable_reply', countsAsFailure: true }
  }
  // timeout before abort: "aborted due to timeout" is a timeout; a bare "aborted" is a cancel
  if (TIMEOUT.test(text)) {
    return { bucket: 'timeout', reason: 'provider_timed_out', countsAsFailure: true }
  }
  if (ABORTED.test(text)) {
    return { bucket: 'aborted', reason: 'client_cancelled', countsAsFailure: false }
  }
  if (NETWORK.test(text)) {
    return { bucket: 'network', reason: 'fetch_failed', countsAsFailure: true }
  }
  // withProvider stamps `status ?? 502` on a Canvix TypeError, so the status cannot gate this
  if (BUG_TEXT.test(text)) {
    return { bucket: 'code_bug', reason: 'invariant', countsAsFailure: true }
  }

  // 5. a handler RETURNED an error response (ok stayed true, status says otherwise)
  if (ok && status !== null) {
    if (status === 499) return { bucket: 'aborted', reason: 'client_closed_request', countsAsFailure: false }
    if (status === 429) return { bucket: 'rate_limited', reason: 'http_429', countsAsFailure: true }
    if (status >= 400) return { bucket: 'schema_failure', reason: 'handler_error_response', countsAsFailure: true }
    return { bucket: 'ok', reason: `http_${status}`, countsAsFailure: false }
  }

  // 6. the numeric status of a thrown failure
  if (status !== null) {
    if (status === 499) return { bucket: 'aborted', reason: 'client_closed_request', countsAsFailure: false }
    if (status === 429) return { bucket: 'rate_limited', reason: 'http_429', countsAsFailure: true }
    if (status === 401) return { bucket: 'user_error', reason: 'auth_rejected', countsAsFailure: true }
    if (status === 403) return { bucket: 'user_error', reason: 'forbidden', countsAsFailure: true }
    if (status === 402) return { bucket: 'user_error', reason: 'payment_required', countsAsFailure: true }
    if (status === 404 || status === 405) return { bucket: 'user_error', reason: 'endpoint_or_model_missing', countsAsFailure: true }
    if (status >= 400 && status < 500) return { bucket: 'user_error', reason: `http_${status}_rejected`, countsAsFailure: true }
    if (status >= 500) return { bucket: 'server_error', reason: `http_${status}`, countsAsFailure: true }
    // 2xx with ok=false: the provider answered, Canvix could not use it
    return { bucket: 'schema_failure', reason: 'ok_false_with_2xx', countsAsFailure: true }
  }

  // 7. unknown — it still reached the ledger as a failure
  return { bucket: 'unknown', reason: text ? 'unmatched_error_text' : 'no_signal', countsAsFailure: true }
}

/**
 * Classify a whole AIUsage row (the shape queryAiLogs projects in
 * src/lib/admin/logs.ts:138-148). Pure convenience over classifyFailure
 * for the admin surfaces that will bucket existing history.
 */
export function classifyUsageRow(row: {
  ok: boolean
  status: number | null
  error: string | null
  provider: string
}): FailureClassification {
  return classifyFailure({ ok: row.ok, status: row.status, error: row.error, provider: row.provider })
}

/** Bucket counts for a set of rows — every bucket present, in FAILURE_BUCKETS order. */
export function tallyBuckets(rows: readonly Parameters<typeof classifyUsageRow>[0][]): Record<FailureBucket, number> {
  const out = Object.fromEntries(FAILURE_BUCKETS.map((b) => [b, 0])) as Record<FailureBucket, number>
  for (const r of rows) out[classifyUsageRow(r).bucket]++
  return out
}
