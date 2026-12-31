// F-02 regression tests — bounded request-body reading
// (post-v0.36.4 security audit).
//
// The routes used to buffer the ENTIRE body in memory before any size
// check ran (`req.arrayBuffer()` / `req.json()`); on a small documented
// host a handful of concurrent oversized bodies exhausted memory before
// a 413 could be returned. The capped reader must:
//   1. reject an oversized Content-Length up front (no body read)
//   2. abort a chunked/streamed body the moment the running total
//      crosses the cap (works with no Content-Length)
//   3. return exact bytes for in-bounds bodies (binary-safe)
//   4. keep throwing SyntaxError for invalid JSON (callers keep their
//      own invalid-JSON semantics)
//   5. read the MB env override at call time, with a sane default and
//      no way to accidentally disable the cap

import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import {
  readBodyBytesCapped,
  readBodyTextCapped,
  readBodyJsonCapped,
  BodyTooLargeError,
  capBytesFromEnvMb,
} from './read-body-capped'

function bytesReq(body: Uint8Array, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...headers },
    body: body as unknown as BodyInit,
  })
}

/** A chunked-style request: no Content-Length, body delivered in pieces. */
function streamedReq(chunks: Uint8Array[]) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c)
      controller.close()
    },
  })
  return new NextRequest('http://localhost/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: stream as unknown as BodyInit,
  })
}

describe('readBodyBytesCapped (F-02)', () => {
  it('rejects an oversized Content-Length before reading the body', async () => {
    const req = bytesReq(new Uint8Array(4), { 'Content-Length': String(1024 * 1024 + 1) })
    await expect(readBodyBytesCapped(req, 1024 * 1024)).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  it('rejects a chunked body the moment it crosses the cap', async () => {
    const req = streamedReq([new Uint8Array(6), new Uint8Array(6)]) // 12 > cap 8
    await expect(readBodyBytesCapped(req, 8)).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  it('accepts a chunked body at exactly the cap', async () => {
    const req = streamedReq([new Uint8Array(6), new Uint8Array(2)])
    const out = await readBodyBytesCapped(req, 8)
    expect(out.length).toBe(8)
  })

  it('returns exact bytes for an in-bounds body (binary-safe)', async () => {
    const bin = new Uint8Array([0x00, 0xff, 0x10, 0x7f, 0x0d, 0x0a, 0x00, 0x42])
    const out = await readBodyBytesCapped(bytesReq(bin), 64)
    expect(Array.from(out)).toEqual(Array.from(bin))
  })

  it('returns an empty body as empty bytes', async () => {
    const req = bytesReq(new Uint8Array(0))
    const out = await readBodyBytesCapped(req, 64)
    expect(out.length).toBe(0)
  })

  it('the error carries the cap it enforced', async () => {
    const req = bytesReq(new Uint8Array(4), { 'Content-Length': '9999' })
    const err = await readBodyBytesCapped(req, 128).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BodyTooLargeError)
    expect((err as BodyTooLargeError).capBytes).toBe(128)
  })
})

describe('readBodyTextCapped / readBodyJsonCapped (F-02)', () => {
  it('round-trips UTF-8 text under the cap', async () => {
    const req = bytesReq(new TextEncoder().encode('héllo wörld ✓'))
    await expect(readBodyTextCapped(req, 1024)).resolves.toBe('héllo wörld ✓')
  })

  it('parses JSON under the cap', async () => {
    const req = bytesReq(new TextEncoder().encode('{"expectedSize":42}'))
    await expect(readBodyJsonCapped<{ expectedSize: number }>(req, 1024)).resolves.toEqual({ expectedSize: 42 })
  })

  it('still throws SyntaxError for invalid JSON (unchanged semantics)', async () => {
    const req = bytesReq(new TextEncoder().encode('not json at all'))
    await expect(readBodyJsonCapped(req, 1024)).rejects.toThrow(SyntaxError)
  })

  it('enforces the cap on JSON bodies too', async () => {
    const req = bytesReq(new TextEncoder().encode('{"a":"' + 'x'.repeat(500) + '"}'), { 'Content-Length': '9999' })
    await expect(readBodyJsonCapped(req, 256)).rejects.toBeInstanceOf(BodyTooLargeError)
  })
})

describe('capBytesFromEnvMb (F-02)', () => {
  afterEach(() => {
    delete process.env.CANVIX_TEST_MAX_MB
  })

  it('defaults to the documented megabytes', () => {
    expect(capBytesFromEnvMb('CANVIX_TEST_MAX_MB', 16)).toBe(16 * 1024 * 1024)
  })

  it('honors an env override', () => {
    process.env.CANVIX_TEST_MAX_MB = '2'
    expect(capBytesFromEnvMb('CANVIX_TEST_MAX_MB', 16)).toBe(2 * 1024 * 1024)
  })

  it('falls back to the default for non-finite/non-positive values (the cap can never be disabled)', () => {
    process.env.CANVIX_TEST_MAX_MB = '0'
    expect(capBytesFromEnvMb('CANVIX_TEST_MAX_MB', 16)).toBe(16 * 1024 * 1024)
    process.env.CANVIX_TEST_MAX_MB = '-5'
    expect(capBytesFromEnvMb('CANVIX_TEST_MAX_MB', 16)).toBe(16 * 1024 * 1024)
    process.env.CANVIX_TEST_MAX_MB = 'banana'
    expect(capBytesFromEnvMb('CANVIX_TEST_MAX_MB', 16)).toBe(16 * 1024 * 1024)
  })
})
