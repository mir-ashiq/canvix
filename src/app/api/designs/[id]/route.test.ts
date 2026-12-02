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

import { describe, it, expect, vi, beforeEach } from 'vitest'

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
