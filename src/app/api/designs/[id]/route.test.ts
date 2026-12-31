// Unit tests for PUT /api/designs/[id] dimension persistence
// (v0.31.2, issue #123).
//
// Invariants under test:
//   1. width/height in the save body persist in the same design update
//      as the pages — Magic Resize in place must reopen at the new size
//   2. payloads WITHOUT dimensions (older clients, non-resize saves)
//      leave the stored size untouched — no key in the update data
//   3. garbage dimensions (non-finite, non-positive) are ignored, not
//      written; finite values are rounded like the creation route
//   4. same-origin (CSRF) and edit-rights (design-guard) still gate the
//      save before any of the above runs

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const designFindUnique = vi.hoisted(() => vi.fn())
const designUpdate = vi.hoisted(() => vi.fn())
const dbMock = vi.hoisted(() => ({
  design: { findUnique: designFindUnique, update: designUpdate },
  designEvent: { aggregate: vi.fn().mockResolvedValue({ _max: { id: 1 } }) },
}))
vi.mock('@/lib/db', () => ({ db: dbMock }))

const resolveDesignAccess = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/design-guard', () => ({ resolveDesignAccess, NOT_YOUR_DESIGN: { error: 'nope' } }))

vi.mock('@/lib/auth/csrf', () => ({ isSameOrigin: () => true, CSRF_REJECTED: { error: 'csrf' } }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ ok: true }), rateLimitResponse: () => null as never }))
vi.mock('@/lib/observability', () => ({ withLogging: (_name: string, fn: unknown) => fn }))
vi.mock('@/lib/auth/session', () => ({ getSessionUser: vi.fn().mockResolvedValue(null) }))
vi.mock('@/lib/auth/anon', () => ({ anonHashFrom: () => 'anon-hash' }))
vi.mock('@/lib/admin/traffic', () => ({ recordActive: vi.fn() }))
vi.mock('@/lib/admin/config', () => ({ getSettings: vi.fn().mockResolvedValue({ anonymousEditing: true }) }))
vi.mock('@/lib/design-provenance', () => ({
  getDesignProvenance: vi.fn().mockResolvedValue(null),
  saveDesignProvenance: vi.fn(),
  revalidateDesignProvenance: vi.fn().mockResolvedValue(null),
}))

import { NextRequest } from 'next/server'
import { PUT } from './route'

function putReq(id: string, body: unknown) {
  return new NextRequest(`http://localhost/api/designs/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', origin: 'http://localhost' },
    body: JSON.stringify(body),
  })
}

const DESIGN_ROW = {
  id: 'd1',
  name: 'Repro',
  width: 800,
  height: 800,
  pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [] }],
  updatedAt: new Date('2026-12-02T00:00:00.000Z'),
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveDesignAccess.mockResolvedValue({ design: DESIGN_ROW, canEdit: true })
})

describe('PUT /api/designs/[id] — canvas dimensions (v0.31.2, issue #123)', () => {
  it('persists width and height in the same update as the relaid pages', async () => {
    designUpdate.mockResolvedValueOnce({ ...DESIGN_ROW, width: 1000, height: 600 })
    const res = await PUT(putReq('d1', { name: 'Repro', pages: DESIGN_ROW.pages, width: 1000, height: 600 }), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    expect(designUpdate).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: expect.objectContaining({ width: 1000, height: 600, pages: DESIGN_ROW.pages }),
    })
  })

  it('rounds fractional dimensions like the creation route', async () => {
    designUpdate.mockResolvedValueOnce({ ...DESIGN_ROW, width: 1001, height: 599 })
    const res = await PUT(putReq('d1', { pages: DESIGN_ROW.pages, width: 1000.7, height: 599.2 }), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    expect(designUpdate).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: expect.objectContaining({ width: 1001, height: 599 }),
    })
  })

  it('leaves the stored size untouched when the payload carries no dimensions', async () => {
    designUpdate.mockResolvedValueOnce(DESIGN_ROW)
    const res = await PUT(putReq('d1', { name: 'Repro', pages: DESIGN_ROW.pages }), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    const data = designUpdate.mock.calls[0][0].data as Record<string, unknown>
    expect('width' in data).toBe(false)
    expect('height' in data).toBe(false)
  })

  it('ignores non-finite and non-positive dimensions instead of writing them', async () => {
    designUpdate.mockResolvedValueOnce(DESIGN_ROW)
    const res = await PUT(putReq('d1', { pages: DESIGN_ROW.pages, width: 'abc', height: -5 }), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    const data = designUpdate.mock.calls[0][0].data as Record<string, unknown>
    expect('width' in data).toBe(false)
    expect('height' in data).toBe(false)
  })

  it('still refuses a save from a caller who cannot edit the design', async () => {
    resolveDesignAccess.mockResolvedValueOnce({ design: DESIGN_ROW, canEdit: false })
    const res = await PUT(putReq('d1', { pages: DESIGN_ROW.pages, width: 1000, height: 600 }), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(403)
    expect(designUpdate).not.toHaveBeenCalled()
  })
})

// ── F-02: bounded design-save bodies (post-v0.36.4 audit) ────
//
// The route used to `await req.json()` the whole save payload (an
// unbounded `pages` document, persisted into jsonb) before any size
// check — a multi-hundred-MB save was fully buffered in memory first.
// The capped reader must reject oversized saves with a clean 413
// before any database write, while in-bounds saves are unchanged.

describe('PUT /api/designs/[id] — F-02 oversized save body rejected cleanly', () => {
  afterEach(() => {
    delete process.env.CANVIX_MAX_DESIGN_MB
  })

  it('413s a design body over the CANVIX_MAX_DESIGN_MB cap without writing', async () => {
    process.env.CANVIX_MAX_DESIGN_MB = '1' // 1 MB — read at call time
    const big = { name: 'x'.repeat(1100 * 1024), pages: DESIGN_ROW.pages }
    const res = await PUT(putReq('d1', big), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({
      error: 'Design document exceeds the size limit. Remove unused pages or embedded media, then retry.',
    })
    expect(designUpdate).not.toHaveBeenCalled()
  })

  it('an in-bounds save right under the cap still succeeds (cap is not a denial)', async () => {
    process.env.CANVIX_MAX_DESIGN_MB = '1'
    designUpdate.mockResolvedValueOnce(DESIGN_ROW)
    const ok = { name: 'x'.repeat(50 * 1024), pages: DESIGN_ROW.pages, width: 1000, height: 600 }
    const res = await PUT(putReq('d1', ok), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    expect(designUpdate).toHaveBeenCalledTimes(1)
  })

  it('the default cap is 16 MB when the env is absent', async () => {
    delete process.env.CANVIX_MAX_DESIGN_MB
    designUpdate.mockResolvedValueOnce(DESIGN_ROW)
    // ~1 MB of content is far under the 16 MB default — must save
    const small = { name: 'x'.repeat(1024 * 1024), pages: DESIGN_ROW.pages }
    const res = await PUT(putReq('d1', small), { params: Promise.resolve({ id: 'd1' }) })
    expect(res.status).toBe(200)
    expect(designUpdate).toHaveBeenCalledTimes(1)
  })
})
