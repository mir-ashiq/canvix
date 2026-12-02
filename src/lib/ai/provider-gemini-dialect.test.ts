// Unit tests for the Gemini OpenAI-compat dialect (v0.31.1) — the
// makeClient-level translation added for issue #88, rough edge #2.
//
// The production incident this encodes: a self-hoster pointed Canvix
// BYOK at Google's OpenAI-compatible endpoint
// (generativelanguage.googleapis.com/v1beta/openai) and every chat call
// failed with HTTP 400 "Unknown name 'thinking'" — because the SDK's
// createChatCompletion unconditionally injects
// `thinking: body.thinking || { type: 'disabled' }`, so even call
// sites that omit the field send it, and Google's dialect has no
// `thinking` parameter at all.
//
// These tests construct clients through the REAL makeClient (the real
// SDK class, not a module mock) with global fetch stubbed, so they
// verify the patch as production wires it: on the live instance, after
// the constructor built chat.completions.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { makeClient, isGeminiOpenaiCompat } from './provider'

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'
const ZAI_URL = 'https://zai-gateway.test/v1'

const fetchMock = vi.fn(
  async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The last request's (url, init) pair as plain values. */
function lastCall(): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as unknown as [
    string,
    { headers: Record<string, string>; body: string },
  ]
  return { url, headers: init.headers, body: JSON.parse(init.body) }
}

describe('isGeminiOpenaiCompat', () => {
  it("matches Google's OpenAI-compatible gateway", () => {
    expect(isGeminiOpenaiCompat(GEMINI_URL)).toBe(true)
  })

  it('does not match other gateways or malformed URLs', () => {
    expect(isGeminiOpenaiCompat(ZAI_URL)).toBe(false)
    expect(isGeminiOpenaiCompat('https://api.openai.com/v1')).toBe(false)
    expect(isGeminiOpenaiCompat('not a url')).toBe(false)
  })
})

describe('makeClient — Gemini dialect', () => {
  it('drops `thinking` and maps a disable to reasoning_effort: none', async () => {
    const zai = await makeClient(GEMINI_URL, 'test-key')
    await zai.chat.completions.create({
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
      thinking: { type: 'disabled' },
    })
    const { url, headers, body } = lastCall()
    expect(url).toBe(`${GEMINI_URL}/chat/completions`)
    expect(body.thinking).toBeUndefined()
    expect(body.reasoning_effort).toBe('none')
    expect(body.model).toBe('gemini-2.5-flash')
    expect(headers.Authorization).toBe('Bearer test-key')
  })

  it('omits thinking entirely when the call site sent none', async () => {
    const zai = await makeClient(GEMINI_URL, 'test-key')
    await zai.chat.completions.create({
      messages: [{ role: 'user', content: 'hi' }],
    })
    const { body } = lastCall()
    // no thinking (the SDK's default injection is bypassed), and nothing
    // to map, so no reasoning_effort either — the minimal Google body
    expect(body.thinking).toBeUndefined()
    expect(body.reasoning_effort).toBeUndefined()
  })

  it('routes createVision through the standard chat endpoint (no /vision route on Google)', async () => {
    const zai = await makeClient(GEMINI_URL, 'test-key')
    await zai.chat.completions.createVision({
      model: 'gemini-2.5-flash',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,aGk=' } },
          ],
        },
      ],
      thinking: { type: 'disabled' },
    })
    const { url, body } = lastCall()
    expect(url).toBe(`${GEMINI_URL}/chat/completions`)
    expect(url).not.toContain('/chat/completions/vision')
    expect(body.thinking).toBeUndefined()
    expect(body.reasoning_effort).toBe('none')
  })

  it('passes X-Token / X-User-Id / X-Chat-Id headers through', async () => {
    const zai = await makeClient(GEMINI_URL, 'test-key', {
      'X-Token': 'tok',
      'X-User-Id': 'u1',
      'X-Chat-Id': 'c1',
    })
    await zai.chat.completions.create({ messages: [{ role: 'user', content: 'hi' }] })
    const { headers } = lastCall()
    expect(headers['X-Token']).toBe('tok')
    expect(headers['X-User-Id']).toBe('u1')
    expect(headers['X-Chat-Id']).toBe('c1')
  })

  it('throws the SDK-shaped error text (probe.ts classifies on "status NNN")', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"error":{"message":"Unknown name"}}', { status: 400 }))
    const zai = await makeClient(GEMINI_URL, 'test-key')
    await expect(
      zai.chat.completions.create({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toThrow(/status 400/)
  })

  it('returns the response body for streamed SSE answers', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('data: {"choices":[]}\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    )
    const zai = await makeClient(GEMINI_URL, 'test-key')
    const result = (await zai.chat.completions.create({
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    })) as unknown as { getReader?: unknown }
    expect(typeof result.getReader).toBe('function')
  })
})

describe('makeClient — every other gateway passes through untouched', () => {
  it('keeps the SDK default behavior (thinking still injected when omitted)', async () => {
    const zai = await makeClient(ZAI_URL, 'test-key')
    await zai.chat.completions.create({
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    })
    const { url, body } = lastCall()
    // the SDK's own createChatCompletion answered: default endpoint shape,
    // and its unconditional `thinking: disabled` injection is intact
    expect(url).toBe(`${ZAI_URL}/chat/completions`)
    expect(body.thinking).toEqual({ type: 'disabled' })
  })

  it('forwards caller-supplied thinking verbatim on non-Gemini gateways', async () => {
    const zai = await makeClient(ZAI_URL, 'test-key')
    await zai.chat.completions.create({
      messages: [{ role: 'user', content: 'hi' }],
      thinking: { type: 'enabled' },
    })
    const { body } = lastCall()
    expect(body.thinking).toEqual({ type: 'enabled' })
  })
})
