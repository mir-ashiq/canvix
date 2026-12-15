// Regression tests for the v0.36.1 comment access-control fix
// (reported by Dracaryxxd <nemazuavoon@gmail.com>).
//
// The pre-fix routes trusted client-supplied identity:
//   POST   /api/designs/[id]/comments  ← body.authorId/authorName
//   PATCH  /api/comments/[id]          ← body.actorId (edit gate)
//   DELETE /api/comments/[id]          ← ?actorId= (delete gate)
// The public GET listing returns every comment's authorId, so ANY
// visitor could edit/delete another participant's comments or post
// under their display name.
//
// Invariants under test (the fix):
//   1. POST ignores client-supplied authorId — the author is derived
//      server-side (session user, or an HttpOnly guest token)
//   2. the guest token is issued by the server (Set-Cookie, HttpOnly)
//      and is stable across calls
//   3. PATCH edit / DELETE: the impersonating visitor (no session, no
//      guest cookie — or a DIFFERENT guest cookie) gets 403 even
//      while passing the victim's authorId/actorId exactly as the
//      pre-fix API expected it
//   4. the true author (holding the guest cookie the comment was
//      written under, or the session) still can edit and delete
//   5. resolve/reopen stays open to any viewer (canva parity, a flag
//      not content) — and its design event is attributed to the
//      server-derived identity
//   6. legacy rows (pre-fix client-generated authorIds like `p_x…`)
//      match no server identity — read-only for everyone (safe failure)

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── db mock ──────────────────────────────────────────────────
const commentFindUnique = vi.hoisted(() => vi.fn())
const commentUpdate = vi.hoisted(() => vi.fn())
const commentDelete = vi.hoisted(() => vi.fn())
const commentDeleteMany = vi.hoisted(() => vi.fn())
const commentCreate = vi.hoisted(() => vi.fn())
const designFindUnique = vi.hoisted(() => vi.fn())
const designEventCreate = vi.hoisted(() => vi.fn())
const dbMock = vi.hoisted(() => ({
  comment: {
    findUnique: commentFindUnique,
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: commentUpdate,
    create: commentCreate,
    delete: commentDelete,
    deleteMany: commentDeleteMany,
  },
  design: { findUnique: designFindUnique },
  designEvent: { create: designEventCreate },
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

// ── helpers ───────────────────────────────────────────────────
function jsonReq(url: string, method: string, body: unknown, cookies: Record<string, string> = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const entries = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
  if (entries) headers.cookie = entries
  return new NextRequest(url, { method, headers, body: JSON.stringify(body) })
}

const DESIGN = {
  id: 'd1',
  pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [] }],
}

const VICTIM_AUTHOR_ID = 'p_victimid123' // pre-fix style id, readable from GET
const COMMENT_ROW = {
  id: 'c1',
  designId: 'd1',
  pageId: 'p1',
  x: 0.5,
  y: 0.5,
  elementId: null,
  authorId: 'guest:tOKeN-of-victim0',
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

  it('reuses the guest token from the cookie (stable identity) and does not re-mint', async () => {
    const req = jsonReq('http://localhost/api/designs/d1/comments', 'POST', {
      pageId: 'p1', x: 0.5, y: 0.5, body: 'again',
    }, { canvix_comment_author: 'tOKeN-of-victim0' })
    const res = await POST_DESIGN_COMMENTS(req, { params: Promise.resolve({ id: 'd1' }) })
    const created = await res.json()
    expect(created.authorId).toBe('guest:tOKeN-of-victim0')
    expect(res.headers.get('set-cookie')).toBeNull()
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

// ── PATCH/DELETE: the actor is derived, never supplied ───────
describe('PATCH /api/comments/[id] — edit authorization', () => {
  it('403s the impersonator who passes the victim authorId as actorId (the pre-fix exploit)', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'PATCH', {
      body: 'defaced',
      actorId: 'guest:tOKeN-of-victim0', // exactly what the old API trusted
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
    }, { canvix_comment_author: 'tOKeN-of-victim0' })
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
    }, { canvix_comment_author: 'tOKeN-of-victim0' })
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
})

describe('DELETE /api/comments/[id] — delete authorization', () => {
  it('403s the impersonator passing ?actorId= (the pre-fix exploit)', async () => {
    const url = `http://localhost/api/comments/c1?actorId=${encodeURIComponent('guest:tOKeN-of-victim0')}`
    const req = new NextRequest(url, { method: 'DELETE' })
    const res = await DELETE(req, { params: Promise.resolve({ id: 'c1' }) })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Only the author can delete this comment.' })
    expect(commentDelete).not.toHaveBeenCalled()
    expect(commentDeleteMany).not.toHaveBeenCalled()
  })

  it('deletes for the true author (guest cookie) and the whole thread when root', async () => {
    const req = jsonReq('http://localhost/api/comments/c1', 'DELETE', {}, {
      canvix_comment_author: 'tOKeN-of-victim0',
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
