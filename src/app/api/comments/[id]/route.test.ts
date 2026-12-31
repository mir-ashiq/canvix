// Regression tests for the v0.36.1 comment access-control fix
// (reported by Dracaryxxd <nemazuavoon@gmail.com>), extended for the
// post-v0.36.4 security sprint:
//   · F-01 — the guest authorId is now an OPAQUE HASH of the cookie
//     token (it used to BE the token, published by every listing)
//   · F-03 — display names are validated/badged on the REST rail
//
// The pre-fix routes trusted client-supplied identity:
//   POST   /api/designs/[id]/comments  ← body.authorId/authorName
//   PATCH  /api/comments/[id]         ← body.actorId (edit gate)
//   DELETE /api/comments/[id]          ← ?actorId= (delete gate)
// The public GET listing returns every comment's authorId, so ANY
// visitor could edit/delete another participant's comments or post
// under their display name.
//
// Invariants under test (the fixes):
//   1. POST ignores client-supplied authorId — the author is derived
//      server-side (session user, or an HttpOnly guest token)
//   2. F-01: for guests the derived id is guest:<sha256(token) b64url
//      [0..24)> — the raw token never appears in ANY response or row
//   3. F-01: an attacker who READ the published (hashed) authorId and
//      replays it as their cookie still gets 403 (it hashes again)
//   4. PATCH edit / DELETE: only the true author (holding the cookie)
//      succeeds; everyone else gets 403
//   5. resolve/reopen stays open to any viewer (canva parity)
//   6. legacy rows (pre-fix ids like `p_x…`) are read-only for everyone
//   7. F-03: guests get a visible "Guest · <name>" badge, logged-in
//      users fall back to their own username, and nobody may take a
//      name already used by a DIFFERENT participant in the thread

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── db mock ──────────────────────────────────────────────────
const commentFindUnique = vi.hoisted(() => vi.fn())
const commentUpdate = vi.hoisted(() => vi.fn())
const commentDelete = vi.hoisted(() => vi.fn())
const commentDeleteMany = vi.hoisted(() => vi.fn())
const commentCreate = vi.hoisted(() => vi.fn())
const commentFindMany = vi.hoisted(() => vi.fn())
const designFindUnique = vi.hoisted(() => vi.fn())
const designEventCreate = vi.hoisted(() => vi.fn())
const userFindUnique = vi.hoisted(() => vi.fn())
const dbMock = vi.hoisted(() => ({
  comment: {
    findUnique: commentFindUnique,
    findFirst: vi.fn(),
    findMany: commentFindMany,
    update: commentUpdate,
    create: commentCreate,
    delete: commentDelete,
    deleteMany: commentDeleteMany,
  },
  design: { findUnique: designFindUnique },
  designEvent: { create: designEventCreate },
  user: { findUnique: userFindUnique },
}))
vi.mock('@/lib/db', () => ({ db: dbMock }))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: () => null as never,
}))
vi.mock('@/lib/observability', () => ({ withLogging: (_name: string, fn: unknown) => fn }))
vi.mock('@/lib/auth/csrf', () => ({ isSameOrigin: () => true, CSRF_REJECTED: { error: 'csrf' } }))

// session: controlled per-test (null = guest)
const getSessionUser = vi.hoisted(() => vi.fn().mockResolvedValue(null))
vi.mock('@/lib/auth/session', () => ({ getSessionUser }))

import { NextRequest } from 'next/server'
import { PATCH, DELETE } from './route'
import { POST as POST_DESIGN_COMMENTS } from '../../designs/[id]/comments/route'
import { GET as WHOAMI } from '../whoami/route'
import { commentAuthorForToken } from '@/lib/comments/author'

// ── helpers ───────────────────────────────────────────────────
function jsonReq(url: string, method: string, body: unknown, cookies: Record<string, string> = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const entries = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
  if (entries) headers.cookie = entries
  const hasBody = method !== 'GET'
  return new NextRequest(url, {
    method,
    headers,
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
  })
}

const DESIGN = {
  id: 'd1',
  ownerId: null,
  pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [] }],
}

const VICTIM_AUTHOR_ID = 'p_victimid123' // pre-fix style id, readable from GET
const VICTIM_TOKEN = 'tOKeN-of-victim0' // the guest cookie the victim holds
const VICTIM_GUEST_ID = commentAuthorForToken(VICTIM_TOKEN) // guest:<hash>
const COMMENT_ROW = {
  id: 'c1',
  designId: 'd1',
  pageId: 'p1',
  x: 0.5,
  y: 0.5,
  elementId: null,
  // F-01: stored rows carry the hashed guest id (what migration 0017
  // rewrote the legacy guest:<token> rows to)
  authorId: VICTIM_GUEST_ID,
  authorName: 'Victim',
  authorColor: '#7630D7',
  body: 'original',
  parentId: null,
  resolved: false,
  createdAt: new Date('2026-12-15T10:00:00.000Z'),
  updatedAt: new Date('2026-12-15T10:00:00.000Z'),
}

beforeEach(() => {
  vi.clearAllMocks()
  getSessionUser.mockResolvedValue(null)
  commentUpdate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ ...COMMENT_ROW, ...data }))
  commentCreate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ ...COMMENT_ROW, ...data, id: 'c2' }))
  designFindUnique.mockResolvedValue(DESIGN)
  commentFindUnique.mockResolvedValue(COMMENT_ROW)
  designEventCreate.mockResolvedValue({})
  // F-03: no existing participants by default
  commentFindMany.mockResolvedValue([])
  userFindUnique.mockResolvedValue(null)
})

// ── POST: client authorId is dead ────────────────────────────
describe('POST /api/designs/[id]/comments — server-derived identity', () => {
  it('ignores a client-supplied authorId/authorName and attributes to a server identity', async () => {
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1',
      x: 0.5,
      y: 0.5,
      body: 'hello',
      authorId: VICTIM_AUTHOR_ID, // impersonation attempt
      authorName: 'Victim',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    const created = await res.json()
    // attributed to a server identity, NOT the client-supplied id
    expect(created.authorId).toMatch(/^(guest|user):/)
    expect(created.authorId).not.toContain(VICTIM_AUTHOR_ID)
    // the write itself used the server identity
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorId: created.authorId }) })
    )
  })

  it('mints the guest token as an HttpOnly Set-Cookie the response carries', async () => {
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('canvix_comment_author=')
    expect(setCookie.toLowerCase()).toContain('httponly')
    expect(setCookie).toContain('SameSite=Lax')
  })

  it('F-01: derives a HASHED id from the cookie — the raw token never appears in the response', async () => {
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'again',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    const created = await res.json()
    expect(created.authorId).toBe(VICTIM_GUEST_ID)
    expect(created.authorId).not.toContain(VICTIM_TOKEN)
    // the stored/returned id is guest:<24 base64url chars> — a one-way
    // hash of the cookie, not the cookie
    expect(created.authorId).toMatch(/^guest:[A-Za-z0-9_-]{24}$/)
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('F-01: the SAME cookie still authorizes edits against the hashed row (legacy cookie compat)', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'edited by author',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(200)
  })

  it('F-01: replaying the PUBLISHED (hashed) authorId as a cookie still gets 403 — it hashes again', async () => {
    // the attacker read authorId from the public listing and sets their
    // cookie to exactly that published value
    const published = VICTIM_GUEST_ID.slice('guest:'.length)
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'hijacked',
    }, { canvix_comment_author: published })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
    // two DIFFERENT tokens (cookie vs published id) resolve to two
    // different identities — hash(published) !== published
    expect(commentAuthorForToken(published)).not.toBe(VICTIM_GUEST_ID)
  })

  it('F-01: whoami returns the hashed id, never the token', async () => {
    const req = jsonReq('http://localhost/api/comments/whoami', 'GET', {}, {
      canvix_comment_author: VICTIM_TOKEN,
    })
    const res = await WHOAMI(req)
    const data = await res.json()
    expect(data.authorId).toBe(VICTIM_GUEST_ID)
    expect(data.authorId).not.toContain(VICTIM_TOKEN)
  })

  it('F-01: different guests get different hashed ids (no cross-guest collisions)', async () => {
    const idA = commentAuthorForToken('tOKeN-of-ATTACKER0')
    const idB = commentAuthorForToken('tOKeN-of-visitor9')
    expect(idA).not.toBe(idB)
    expect(idA).toMatch(/^guest:[A-Za-z0-9_-]{24}$/)
    expect(idB).toMatch(/^guest:[A-Za-z0-9_-]{24}$/)
  })

  it('attributes to user:<id> when a session cookie resolves', async () => {
    getSessionUser.mockResolvedValue({ id: 'u1', username: 'alice', role: 'user', createdAt: new Date() })
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hi', authorId: VICTIM_AUTHOR_ID,
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    const created = await res.json()
    expect(created.authorId).toBe('user:u1')
  })
})

// ── F-03: display-name validation on the REST rail ──────────
describe('POST /api/designs/[id]/comments — F-03 display names', () => {
  it('badges guests visibly: "Alice" is stored as "Guest · Alice"', async () => {
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello', authorName: 'Alice',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    const created = await res.json()
    expect(created.authorName).toBe('Guest · Alice')
  })

  it('falls back to "Guest" when a guest submits no presentable name', async () => {
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello', authorName: '***',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    const created = await res.json()
    expect(created.authorName).toBe('Guest')
  })

  it('strips bidi/zero-width characters from guest names (visual spoofing)', async () => {
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello', authorName: 'Ali\u202Ece\u200B',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    const created = await res.json()
    expect(created.authorName).toBe('Guest · Alice')
  })

  it('logged-in users fall back to their own username, not "Guest"', async () => {
    getSessionUser.mockResolvedValue({ id: 'u1', username: 'alice', role: 'user', createdAt: new Date() })
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hi',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    const created = await res.json()
    expect(created.authorName).toBe('alice')
  })

  it('F-03 (badge, not refusal): a guest asking for a participant\'s name is STORED as the badged form — never the bare name', async () => {
    commentFindMany.mockResolvedValue([
      { authorId: 'user:owner', authorName: 'Bob' }, // a different participant
    ])
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello', authorName: 'Bob',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    const created = await res.json()
    // the badge makes the impersonation structurally impossible: the
    // guest NEVER renders as bare "Bob"
    expect(created.authorName).toBe('Guest · Bob')
    expect(created.authorName).not.toBe('Bob')
  })

  it('F-03: a LOGGED-IN user cannot take another participant\'s bare name', async () => {
    getSessionUser.mockResolvedValue({ id: 'u1', username: 'mallory', role: 'user', createdAt: new Date() })
    commentFindMany.mockResolvedValue([
      { authorId: 'user:owner', authorName: 'Bob' }, // a different participant
    ])
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello', authorName: 'Bob',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'That display name is already used by a participant in this thread — pick another.',
    })
    expect(commentCreate).not.toHaveBeenCalled()
  })

  it('F-03: a logged-in user cannot post under the design owner\'s username', async () => {
    getSessionUser.mockResolvedValue({ id: 'u1', username: 'mallory', role: 'user', createdAt: new Date() })
    designFindUnique.mockResolvedValue({ ...DESIGN, ownerId: 'user_owner' })
    userFindUnique.mockResolvedValue({ username: 'alice' })
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello', authorName: 'Alice',
    })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(400)
    expect(commentCreate).not.toHaveBeenCalled()
  })

  it('F-03: a guest asking for the owner\'s username still renders badged (no bare-name leak)', async () => {
    designFindUnique.mockResolvedValue({ ...DESIGN, ownerId: 'user_owner' })
    userFindUnique.mockResolvedValue({ username: 'alice' })
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hello', authorName: 'Alice',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    const created = await res.json()
    expect(created.authorName).toBe('Guest · Alice')
  })

  it('F-03: two guests with the same name are distinguished by authorId (identity is never the name)', async () => {
    const req1 = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hi', authorName: 'Bob',
    }, { canvix_comment_author: 'tOKeN-of-guest-one0' })
    const req2 = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'hi', authorName: 'Bob',
    }, { canvix_comment_author: 'tOKeN-of-guest-two0' })
    const r1 = await POST_DESIGN_COMMENTS(req1, { params: Promise.resolve({ id: 'd1' }) })
    const r2 = await POST_DESIGN_COMMENTS(req2, { params: Promise.resolve({ id: 'd1' }) })
    const c1 = await r1.json()
    const c2 = await r2.json()
    expect(c1.authorId).not.toBe(c2.authorId)
    expect(c1.authorName).toBe('Guest · Bob')
    expect(c2.authorName).toBe('Guest · Bob')
  })

  it('lets the SAME author re-use their own name', async () => {
    const guestId = commentAuthorForToken(VICTIM_TOKEN)
    commentFindMany.mockResolvedValue([{ authorId: guestId, authorName: 'Guest · Bob' }])
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'again', authorName: 'Bob',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    const created = await res.json()
    expect(created.authorName).toBe('Guest · Bob')
  })
})

// ── PATCH/DELETE: the actor is derived, never supplied ─────
describe('PATCH /api/comments/[id] — edit authorization', () => {
  it('403s the impersonator who passes the victim authorId as actorId (the pre-fix exploit)', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'defaced',
      actorId: VICTIM_GUEST_ID, // exactly what the old API trusted
    })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Only the author can edit this comment.' })
    expect(commentUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ body: 'defaced' }) })
    )
  })

  it('403s a different guest (own cookie, victim row)', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'defaced',
    }, { canvix_comment_author: 'tOKeN-of-ATTACKER0' })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
  })

  it('lets the true author (guest cookie matching the row) edit', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'edited by author',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(200)
    expect(commentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1' }, data: { body: 'edited by author' } })
    )
  })

  it('lets the true author edit even while ALSO sending a bogus actorId (field is dead)', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'edited by author',
      actorId: 'someone-else-entirely',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(200)
  })

  it('resolve/reopen stays open to any anonymous viewer (canva parity)', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', { resolved: true })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, resolved: true })
    // attributed to a server-derived guest identity, not a client id
    expect(designEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ actorId: expect.stringMatching(/^guest:/) }),
      })
    )
  })

  it('legacy pre-fix rows (client-generated authorIds) are read-only for everyone', async () => {
    commentFindUnique.mockResolvedValue({ ...COMMENT_ROW, authorId: VICTIM_AUTHOR_ID })
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'nope', actorId: VICTIM_AUTHOR_ID, // even the "correct" legacy id
    })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
  })

  it('F-01: legacy RAW-TOKEN rows (pre-migration) degrade to read-only, never to a takeover', async () => {
    // a row still carrying the old guest:<rawToken> shape (as if the
    // migration had not run): the cookie holder's hashed id does not
    // match it, so NOBODY can edit it — the safe failure mode
    commentFindUnique.mockResolvedValue({ ...COMMENT_ROW, authorId: `guest:${VICTIM_TOKEN}` })
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'nope',
    }, { canvix_comment_author: VICTIM_TOKEN })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
  })
})

describe('DELETE /api/comments/[id] — delete authorization', () => {
  it('403s the impersonator passing ?actorId= (the pre-fix exploit)', async () => {
    const url = `http://localhost/api/comments/c1?actorId=${encodeURIComponent(VICTIM_GUEST_ID)}`
    const req = new NextRequest(url, { method: 'DELETE' })
    const res = await DELETE(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Only the author can delete this comment.' })
    expect(commentDelete).not.toHaveBeenCalled()
    expect(commentDeleteMany).not.toHaveBeenCalled()
  })

  it('deletes for the true author (guest cookie) and the whole thread when root', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'DELETE', {}, {
      canvix_comment_author: VICTIM_TOKEN,
    })
    const res = await DELETE(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(200)
    expect(commentDeleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { OR: [{ id: 'c1' }, { parentId: 'c1' }] } })
    )
  })

  it('403s a different guest against the same row', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'DELETE', {}, {
      canvix_comment_author: 'tOKeN-of-ATTACKER0',
    })
    const res = await DELETE(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
  })
})
