import { NextRequest, NextResponse } from 'next/server'
import { withLogging } from '@/lib/observability'
import { resolveCommentAuthor, COMMENT_AUTHOR_COOKIE } from '@/lib/comments/author'

export const runtime = 'nodejs'
export const maxDuration = 10

/**
 * GET /api/comments/whoami — the server-derived comment author id for
 * THIS browser (v0.36.1): `user:<id>` when logged in, otherwise the
 * one-way hash of the guest token issued on first comment (v0.36.5,
 * F-01 — the id is derived from the cookie, never equal to it). The UI
 * gates its edit/delete affordances on this id — the same id the
 * mutation routes authorize against, so client gating and server
 * authorization can no longer disagree.
 *
 * The token itself never crosses to JavaScript (HttpOnly cookie); only
 * the derived author id does, which every comment listing already
 * exposes publicly (and since F-01 publishing it is harmless — it is
 * not the credential). A fresh guest token is minted + Set-Cookie'd
 * here when the browser has none yet, so the id is stable from the
 * first page view (not only from the first comment).
 */
async function __canvix_get(req: NextRequest) {
  const author = await resolveCommentAuthor(req)
  const res = NextResponse.json({ authorId: author.id })
  if (author.setCookieHeader) res.headers.append('Set-Cookie', author.setCookieHeader)
  res.headers.set('Cache-Control', 'no-store')
  return res
}

export const GET = withLogging('GET /api/comments/whoami', __canvix_get)
export { COMMENT_AUTHOR_COOKIE }
