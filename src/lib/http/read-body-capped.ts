// ─────────────────────────────────────────────────────────────
// Bounded request-body reading (F-02, post-v0.36.4 security audit).
//
// Next.js route handlers on self-hosted Node buffer the entire body in
// memory before any size check can run — `req.json()` and
// `req.arrayBuffer()` have no cap (platform limits like Vercel's 4.5 MB
// do not apply on a bare `next start`). On small documented hosts
// (1 GB), a handful of concurrent multi-hundred-MB bodies exhausts
// memory before the route's own checks execute.
//
// This module is the shared capped reader the MCP transport already
// had (src/lib/mcp/server.ts): reject an oversized `Content-Length`
// up front, then stream the body and abort the moment the cap is
// exceeded — never holding more than cap+chunk in memory.
//
// CONTRACT: server/Node runtime only (Buffer). Import from route
// handlers with `export const runtime = 'nodejs'`.
// ─────────────────────────────────────────────────────────────

import type { NextRequest } from 'next/server'

export class BodyTooLargeError extends Error {
  readonly capBytes: number

  constructor(capBytes: number) {
    super(`Request body exceeds the ${Math.round(capBytes / 1024)} KB limit.`)
    this.name = 'BodyTooLargeError'
    this.capBytes = capBytes
  }
}

/** Declared Content-Length, or null when absent/malformed. */
function declaredLength(req: NextRequest): number | null {
  const raw = req.headers.get('content-length')
  if (raw === null) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * Stream a request body into a single buffer, enforcing a byte cap.
 * Works for chunked bodies (no Content-Length) too — the reader aborts
 * as soon as the running total crosses the cap.
 *
 * @throws BodyTooLargeError when the declared or streamed size exceeds
 *         `capBytes`. The stream is cancelled before throwing.
 */
export async function readBodyBytesCapped(req: NextRequest, capBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = declaredLength(req)
  if (declared !== null && declared > capBytes) throw new BodyTooLargeError(capBytes)
  if (!req.body) return new Uint8Array(0)
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > capBytes) {
        await reader.cancel().catch(() => undefined)
        throw new BodyTooLargeError(capBytes)
      }
      chunks.push(value)
    }
  }
  if (chunks.length === 1) return chunks[0]! as Uint8Array<ArrayBuffer>
  // Buffer wraps a plain ArrayBuffer; re-slice so the returned view owns a
  // standalone ArrayBuffer (Prisma bytes fields are typed Uint8Array<ArrayBuffer>)
  const concat = Buffer.concat(chunks.map((c) => Buffer.from(c)))
  return new Uint8Array(concat.buffer.slice(concat.byteOffset, concat.byteOffset + concat.byteLength) as ArrayBuffer)
}

/** `readBodyBytesCapped` as a UTF-8 string (JSON-RPC/text bodies). */
export async function readBodyTextCapped(req: NextRequest, capBytes: number): Promise<string> {
  const bytes = await readBodyBytesCapped(req, capBytes)
  return Buffer.from(bytes).toString('utf8')
}

/**
 * Parse a JSON body under a byte cap.
 *
 * @throws BodyTooLargeError when the body exceeds the cap.
 * @throws SyntaxError when the (in-bounds) body is not valid JSON —
 *         callers decide whether that is a 400 (client garbage) or a
 *         route-level catch, exactly as `req.json()` behaved.
 */
export async function readBodyJsonCapped<T = unknown>(req: NextRequest, capBytes: number): Promise<T> {
  const text = await readBodyTextCapped(req, capBytes)
  return JSON.parse(text) as T
}

/**
 * A cap in bytes from a `CANVIX_*_MB` env override, defaulting to
 * `defaultMb` megabytes. Read at call time (not import time) so tests
 * and operators can adjust it. Non-finite/non-positive values fall
 * back to the default rather than silently disabling the cap.
 */
export function capBytesFromEnvMb(envName: string, defaultMb: number): number {
  const raw = Number(process.env[envName])
  const mb = Number.isFinite(raw) && raw > 0 ? raw : defaultMb
  return Math.round(mb * 1024 * 1024)
}
