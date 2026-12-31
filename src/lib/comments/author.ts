// ─────────────────────────────────────────────────────────────
// Server-side comment identity (v0.36.1, hardened in the post-v0.36.4
// security sprint as F-01).
//
// CVE-class fix for the reported broken access control: the comment
// routes used to trust `authorId`/`actorId` values supplied by the
// browser (body field / query param), so anyone who read a comment's
// `authorId` from the public listing could edit, delete, or post under
// that participant's name. Identity is now DERIVED server-side:
//
//   logged-in  → `user:<userId>`       (from the session cookie)
//   guest      → `guest:<randomToken>` (HttpOnly cookie, server-issued)
//
// F-01: the guest authorId used to embed the RAW token, and the public
// listing/whoami/create responses published it — so the HttpOnly cookie
// value was effectively public, and anyone who could read a design's
// comments could edit/delete that guest's comments or post as them.
// The stored/returned authorId is now an OPAQUE HASH of the token
// (`commentAuthorForToken`), so publishing it leaks no credential:
// hashing is one-way and the only way to produce it is to hold the
// cookie. Migration 0017 rewrote the pre-existing `guest:<raw token>`
// rows to the same hashed form (a legacy cookie still resolves to the
// same id); pre-v0.36.1 client-generated ids (`p_…`) remain read-only.
//
// The guest token is 128-bit random, base64url, stored in an HttpOnly
// cookie so JavaScript (including an attacker's) cannot read or forge
// it; the client's localStorage participant id is only used for
// presence color/name — never as an authorization identity.
//
// CONTRACT: server-only module (node:crypto + cookies via Next).
// ─────────────────────────────────────────────────────────────

import { createHash, randomBytes } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'

export const COMMENT_AUTHOR_COOKIE = 'canvix_comment_author'
/** 180 days — comments outlive sessions; the token is per-browser. */
export const COMMENT_AUTHOR_TTL_DAYS = 180

export interface CommentAuthor {
  /** stable server-side author id, stored on every comment row */
  id: string
  /** logged-in users: their account username (a safe display-name
   * fallback — never a client-supplied value) */
  username?: string
}

function cookieOptions() {
  const secure = process.env.NODE_ENV === 'production'
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/',
    maxAge: COMMENT_AUTHOR_TTL_DAYS * 24 * 60 * 60,
  }
}

/**
 * Resolve the commenter identity for this request and, when a fresh
 * guest token was issued, the Set-Cookie header to attach to the
 * response. The session user (when logged in) takes precedence and
 * no cookie is needed; a guest gets a server-issued token.
 *
 * Callers MUST attach `setCookieHeader` to their NextResponse when it
 * is non-null, or the guest identity will not persist.
 */
export async function resolveCommentAuthor(
  req: NextRequest,
): Promise<CommentAuthor & { setCookieHeader: string | null }> {
  // 1. logged-in user: the session is the identity (no cookie needed)
  //    — imported lazily to keep this module free of session-only deps
  const { getSessionUser } = await import('@/lib/auth/session')
  const user = await getSessionUser(req)
  if (user) return { id: `user:${user.id}`, username: user.username, setCookieHeader: null }

  // 2. guest: existing server-issued token? F-01: the authorId is the
  //    one-way hash of the cookie token, never the token itself — the
  //    raw value must not be derivable from anything the API returns
  //    (the public listing, whoami, the create response all carry the
  //    hashed form, which is safe to publish).
  const token = req.cookies.get(COMMENT_AUTHOR_COOKIE)?.value
  if (token && /^[A-Za-z0-9_-]{16,64}$/.test(token)) {
    return { id: commentAuthorForToken(token), setCookieHeader: null }
  }

  // 3. guest first comment: mint a token, hand it back as a Set-Cookie
  const fresh = randomBytes(24).toString('base64url')
  const serialized = [
    `${COMMENT_AUTHOR_COOKIE}=${fresh}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${COMMENT_AUTHOR_TTL_DAYS * 24 * 60 * 60}`,
    process.env.NODE_ENV === 'production' ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ')
  return { id: commentAuthorForToken(fresh), setCookieHeader: serialized }
}

/**
 * Authorize a mutation against a comment row: the actor identity (as
 * resolved server-side) must equal the row's authorId. Rows written
 * before v0.36.1 carry client-generated ids (`p_…`) that no server
 * identity can ever match — legacy comments become read-only for
 * everyone, the safe failure mode (they can still be resolved).
 */
export function isCommentAuthor(authorId: string, actor: CommentAuthor): boolean {
  return authorId === actor.id
}

/**
 * The PUBLIC guest author id for a token: `guest:` + the first 24
 * base64url chars of sha256(token). One-way, so the id that every
 * comment listing publishes cannot be replayed as a credential —
 * only the holder of the cookie can produce it (F-01).
 *
 * Migration 0017 rewrites legacy `guest:<rawToken>` rows with the
 * exact same formula (sha256 → base64url → left 24); keep the two in
 * sync if this ever changes.
 */
export function commentAuthorForToken(token: string): string {
  return `guest:${createHash('sha256').update(token).digest('base64url').slice(0, 24)}`
}

/** Exposed for tests: serialize a token the way resolveCommentAuthor does. */
export function serializeAuthorCookie(token: string): string {
  return [
    `${COMMENT_AUTHOR_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${COMMENT_AUTHOR_TTL_DAYS * 24 * 60 * 60}`,
    process.env.NODE_ENV === 'production' ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ')
}

/** Cookie option mirror for NextResponse.cookie.set callers. */
export { cookieOptions as authorCookieOptions }
export { NextResponse }
