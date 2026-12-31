/**
 * Unit tests for src/lib/ai/failure-classifier.ts — the pure taxonomy that
 * tells "nothing was configured" apart from "the provider broke" and
 * "the AI answered garbage" apart from "Canvix threw".
 *
 * Every input shape below is a row withProvider / an MCP tool writes
 * TODAY (see provider-logging.test.ts for the ledger contract); the
 * expected bucket is the one the admin surfaces should count.
 */
import { describe, expect, it } from 'vitest'
import {
  BUCKET_LABEL,
  FAILURE_BUCKETS,
  classifyFailure,
  classifyUsageRow,
  describeThrown,
  isConfigState,
  isInfrastructure,
  tallyBuckets,
} from './failure-classifier'

describe('failure-classifier · the rows withProvider writes today', () => {
  it('a success row is ok and never counts as a failure', () => {
    const c = classifyFailure({ ok: true, status: 200, provider: 'env' })
    expect(c.bucket).toBe('ok')
    expect(c.countsAsFailure).toBe(false)
  })

  it('the unconfigured 503 (provider label `no-provider (<slot>)`) is a CONFIG state, not a failure', () => {
    // provider.ts:774-777 — the row the admin Logs view currently counts as an error
    const c = classifyFailure({
      ok: false,
      status: 503,
      provider: 'no-provider (image)',
      error: 'no provider configured for the image slot',
    })
    expect(c.bucket).toBe('unconfigured')
    expect(c.reason).toBe('no_provider_label')
    expect(c.countsAsFailure).toBe(false)
    expect(isConfigState(c.bucket)).toBe(true)
  })

  it('a real provider 503 (the slot IS wired) is a server_error, not "unconfigured"', () => {
    // the numeric status alone is ambiguous — the provider label decides
    const c = classifyFailure({ ok: false, status: 503, provider: 'env', error: 'Service Unavailable (HTTP 503)' })
    expect(c.bucket).toBe('server_error')
    expect(c.reason).toBe('http_503')
    expect(c.countsAsFailure).toBe(true)
  })

  it('the admin kill switch (503 FEATURE_DISABLED) is a config state', () => {
    const c = classifyFailure({ ok: false, status: 503, provider: 'write', error: 'This AI feature is disabled by the administrator.' })
    expect(c.bucket).toBe('feature_disabled')
    expect(c.countsAsFailure).toBe(false)
  })
})

describe('failure-classifier · what the single `ok: false` flag conflates today', () => {
  it('a provider 404 (chat-only provider wired to an image slot) → user_error / endpoint_or_model_missing', () => {
    const c = classifyFailure({ ok: false, status: 404, provider: 'env', error: '404 page not found (HTTP 404)' })
    expect(c.bucket).toBe('user_error')
    expect(c.reason).toBe('endpoint_or_model_missing')
  })

  it('401 / 403 → user_error (bad key / forbidden)', () => {
    expect(classifyFailure({ ok: false, status: 401, error: 'Invalid API key (HTTP 401)' })).toMatchObject({
      bucket: 'user_error',
      reason: 'auth_rejected',
    })
    expect(classifyFailure({ ok: false, status: 403, error: 'Forbidden (HTTP 403)' })).toMatchObject({
      bucket: 'user_error',
      reason: 'forbidden',
    })
  })

  it('a provider 429 → rate_limited, but a 429 that says "quota/billing" → user_error / quota', () => {
    expect(classifyFailure({ ok: false, status: 429, error: 'Rate limit reached for requests (HTTP 429)' })).toMatchObject({
      bucket: 'rate_limited',
      reason: 'http_429',
    })
    expect(
      classifyFailure({
        ok: false,
        status: 429,
        error: 'You exceeded your current quota, please check your plan and billing details. (HTTP 429)',
      }),
    ).toMatchObject({ bucket: 'user_error', reason: 'quota' })
    expect(classifyFailure({ ok: false, status: 402, error: 'Payment required (HTTP 402)' })).toMatchObject({
      bucket: 'user_error',
      reason: 'quota',
    })
  })

  it('"fetch failed" stamped as 502 by withProvider is really a NETWORK failure', () => {
    // provider.ts:794 writes `status: info.status ?? 502` — the 502 is Canvix's default, not the provider's
    const c = classifyFailure({ ok: false, status: 502, provider: 'env', error: 'fetch failed' })
    expect(c.bucket).toBe('network')
    expect(c.reason).toBe('fetch_failed')
    expect(isInfrastructure(c.bucket)).toBe(true)
  })

  it('a provider 502 is server_error; 504 "Gateway Timeout" and "provider timed out" are timeout', () => {
    expect(classifyFailure({ ok: false, status: 502, error: 'Bad Gateway (HTTP 502)' }).bucket).toBe('server_error')
    // the provider's own gateway timed out — infrastructure class either way, named precisely
    expect(classifyFailure({ ok: false, status: 504, error: 'Gateway Timeout (HTTP 504)' })).toMatchObject({
      bucket: 'timeout',
      reason: 'provider_timed_out',
    })
    expect(classifyFailure({ ok: false, status: null, error: 'provider timed out' })).toMatchObject({
      bucket: 'timeout',
      reason: 'provider_timed_out',
    })
  })

  it('a Canvix TypeError is code_bug — from the message or the thrown value', () => {
    expect(
      classifyFailure({ ok: false, status: 502, error: "Cannot read properties of undefined (reading 'choices')" }).bucket,
    ).toBe('code_bug')
    const err = new TypeError("Cannot read properties of undefined (reading 'data')")
    const c = classifyFailure({ ok: false, status: 502, error: describeThrown(err).message, err })
    expect(c.bucket).toBe('code_bug')
    expect(c.reason).toBe('typeerror')
  })

  it('Node transport errors carry the real cause on err.cause.code — the classifier reads it', () => {
    const err = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), { code: 'ECONNREFUSED' }) })
    expect(classifyFailure({ ok: false, status: 502, error: 'fetch failed', err }).bucket).toBe('network')
    const slow = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    expect(classifyFailure({ ok: false, status: 502, error: 'This operation was aborted', err: slow }).bucket).toBe('timeout')
    const stopped = new DOMException('This operation was aborted', 'AbortError')
    const c = classifyFailure({ ok: false, status: 502, error: 'This operation was aborted', err: stopped })
    expect(c.bucket).toBe('aborted')
    expect(c.countsAsFailure).toBe(false)
  })

  it('a 499 (client closed the request) is a cancellation, not a failure', () => {
    expect(classifyFailure({ ok: false, status: 499 }).bucket).toBe('aborted')
    expect(classifyFailure({ ok: false, status: null, error: 'run cancelled by the caller before completion' })).toMatchObject({
      bucket: 'aborted',
      countsAsFailure: false,
    })
  })
})

describe('failure-classifier · what `ok: true` with a non-2xx status hides today', () => {
  it('a handler-RETURNED 422/502 (unparseable reply, failed-honestly run) is schema_failure', () => {
    // provider.ts:783-787 records `ok: true` with whatever status the handler returned
    expect(classifyFailure({ ok: true, status: 422, provider: 'user' })).toMatchObject({
      bucket: 'schema_failure',
      reason: 'handler_error_response',
      countsAsFailure: true,
    })
    expect(classifyFailure({ ok: true, status: 502, provider: 'env' }).bucket).toBe('schema_failure')
  })

  it('the routes\' own "unusable reply" strings classify as schema_failure even with a 5xx status', () => {
    for (const error of [
      'The AI reply was not parseable. Try again.',
      'The AI produced no usable notes. Try again.',
      'The AI reply was not parseable. Try rephrasing the brief.',
      'The image could not be decomposed into layers. Try a cleaner, higher-resolution design.',
      'The AI returned no description. Try again.',
      'Generation returned no usable text. Try rephrasing.',
      'The AI reply was not parseable JSON after one retry. Try rephrasing the brief.',
    ]) {
      expect(classifyFailure({ ok: true, status: 502, error }).bucket, error).toBe('schema_failure')
    }
  })

  it('a handler-returned 499 is a cancellation; 2xx stays ok', () => {
    expect(classifyFailure({ ok: true, status: 499 }).bucket).toBe('aborted')
    expect(classifyFailure({ ok: true, status: 204 }).bucket).toBe('ok')
    expect(classifyFailure({ ok: true }).bucket).toBe('ok') // MCP success row: no status, no error
  })
})

describe('failure-classifier · text-only and edge inputs', () => {
  it('extracts the status from the SDK-shaped message when no numeric status was recorded', () => {
    expect(classifyFailure({ ok: false, status: null, error: 'API request failed with status 404: 404 page not found' })).toMatchObject({
      bucket: 'user_error',
      reason: 'endpoint_or_model_missing',
    })
    expect(classifyFailure({ ok: false, status: null, error: 'no provider configured for the video slot' }).bucket).toBe('unconfigured')
  })

  it('the provider refusal that image-edit surfaces as 422 is user_error / provider_refusal', () => {
    expect(
      classifyFailure({ ok: false, status: 422, error: 'HTTP 422 source_image_not_editable: only edit images it generated' }),
    ).toMatchObject({ bucket: 'user_error', reason: 'provider_refusal' })
  })

  it('MCP rows without status/error are honestly unclassifiable — the fix belongs at the call site', () => {
    // tools.ts:515 recordUsage('assistant', 'local', false) — no status, no reason
    const c = classifyFailure({ ok: false, status: null, error: null, provider: 'local' })
    expect(c.bucket).toBe('unknown')
    expect(c.reason).toBe('no_signal')
    expect(c.countsAsFailure).toBe(true)
  })

  it('non-Error throwables and missing fields never throw', () => {
    expect(describeThrown('boom').message).toBe('boom')
    expect(describeThrown(undefined).message).toBe('')
    expect(classifyFailure({}).bucket).toBe('ok')
    expect(classifyFailure({ ok: false, status: NaN, error: '   ' }).bucket).toBe('unknown')
  })
})

describe('failure-classifier · row helpers', () => {
  it('classifyUsageRow takes the exact queryAiLogs projection shape', () => {
    const c = classifyUsageRow({ ok: false, status: 503, error: 'no provider configured for the text slot', provider: 'no-provider (text)' })
    expect(c.bucket).toBe('unconfigured')
  })

  it('tallyBuckets returns every bucket, in display order, with the rows counted once each', () => {
    const rows = [
      { ok: true, status: 200, error: null, provider: 'env' },
      { ok: true, status: 200, error: null, provider: 'env' },
      { ok: false, status: 503, error: 'no provider configured for the image slot', provider: 'no-provider (image)' },
      { ok: false, status: 502, error: 'fetch failed', provider: 'env' },
      { ok: false, status: 429, error: 'Too Many Requests (HTTP 429)', provider: 'multi' },
      { ok: false, status: 401, error: 'Invalid API key (HTTP 401)', provider: 'user' },
    ] as const
    const t = tallyBuckets(rows)
    expect(Object.keys(t)).toEqual([...FAILURE_BUCKETS])
    expect(t.ok).toBe(2)
    expect(t.unconfigured).toBe(1)
    expect(t.network).toBe(1)
    expect(t.rate_limited).toBe(1)
    expect(t.user_error).toBe(1)
    expect(t.server_error).toBe(0)
    // the headline the admin surfaces should show: 3 failures out of 5 attempted calls
    // (today they show 4 "errors" out of 6 calls — the unconfigured row is counted)
    const failures = rows.filter((r) => classifyUsageRow(r).countsAsFailure).length
    const attempted = rows.filter((r) => !isConfigState(classifyUsageRow(r).bucket)).length
    expect(failures).toBe(3)
    expect(attempted).toBe(5)
  })

  it('every bucket has a label', () => {
    for (const b of FAILURE_BUCKETS) expect(BUCKET_LABEL[b].length).toBeGreaterThan(0)
  })
})
