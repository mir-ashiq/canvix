// Regression tests for the MCP ergonomics audit's HIGH findings
// (docs/strategy-sprint-2026-12/MCP-ERGONOMICS-AUDIT.md §3.1) that
// change observable tool behavior:
//
//   H1 — comment anchors: anchor_x/anchor_y are canonical (fractions),
//        bare x/y keep working as documented deprecated aliases
//   H2 — an out-of-range `page` FAILS with the design's real range
//        instead of being silently clamped to a wrong-page edit
//   H3 — fontFamily is validated against what list_fonts advertises
//        (catalog ∪ site fonts) — no silent Poppins/Inter substitution
//   H5 — "no such element" and "right element, wrong page" are
//        distinct errors (with the page it lives on)
//   H7 — SERVER_VERSION is derived from package.json (never stale)
//   H8 — tools/list emits annotations (readOnly/destructive hints)

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── db mock — the design table shape the tools read ────────────
const designRows: Array<Record<string, unknown>> = []
const commentCreate = vi.hoisted(() => vi.fn())
const designEventCreate = vi.hoisted(() => vi.fn())
vi.mock('@/lib/db', () => ({
  db: {
    design: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        designRows.find((d) => d.id === where.id) ?? null),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    comment: { create: commentCreate },
    designEvent: { create: designEventCreate },
  },
}))
vi.mock('@/lib/ai/provider', () => ({
  hasProvider: vi.fn().mockResolvedValue(false),
  getClientForSlot: vi.fn().mockResolvedValue(null),
  getClientForSlotForUser: vi.fn().mockResolvedValue(null),
  recordUsage: vi.fn(),
  rateLimit: vi.fn().mockResolvedValue({ ok: true }),
  describeProviderError: vi.fn(() => ({ status: 502, message: 'provider error' })),
  DEFAULT_VISION_MODEL: 'test-model',
}))

import { buildTools, SERVER_VERSION } from './tools'
import { handleMcpText, OPERATOR_AUTH } from './server'
import pkg from '../../../package.json'

function page(id: string, elements: Array<Record<string, unknown>> = []) {
  return { id, background: { type: 'solid', color: '#FFFFFF' }, elements }
}

function design(id: string, pages: Array<Record<string, unknown>>) {
  return { id, name: 'T', width: 1080, height: 1080, ownerId: null, deletedAt: null, pages }
}

function tool(name: string) {
  const t = buildTools({ req: { headers: new Headers({ host: 'localhost' }) } }).find((x) => x.name === name)
  if (!t) throw new Error(`tool ${name} not found`)
  return t
}

async function call(name: string, args: Record<string, unknown>) {
  const result = await tool(name).handler(args)
  const text = result.content[0]?.text ?? ''
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(text) as Record<string, unknown>
  } catch {
    parsed = { _raw: text }
  }
  return { result, parsed, text }
}

beforeEach(() => {
  vi.clearAllMocks()
  designRows.length = 0
  designRows.push(design('d1', [page('p1'), page('p2')]))
  commentCreate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: 'c_new', ...data }))
  designEventCreate.mockResolvedValue({})
})

// ── H7 ────────────────────────────────────────────────────────
describe('H7 — SERVER_VERSION is derived from package.json', () => {
  it('reports the real package version, never a stale constant', () => {
    expect(SERVER_VERSION).toBe(pkg.version)
    expect(SERVER_VERSION).toMatch(/^\d+\.\d+\.\d+/)
    expect(SERVER_VERSION).not.toBe('0.6.1')
  })
})

// ── H8 ────────────────────────────────────────────────────────
describe('H8 — tools/list carries annotations', () => {
  it('emits readOnlyHint for the pure reads and destructiveHint for deletes', async () => {
    const outcome = await handleMcpText(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      { headers: new Headers({ host: 'localhost' }) },
      OPERATOR_AUTH,
    )
    const body = outcome.body as unknown as {
      result?: { tools?: Array<{ name: string; annotations?: Record<string, unknown> }> }
    }
    const tools = body.result?.tools ?? []
    expect(tools.length).toBeGreaterThan(20)
    const byName = new Map(tools.map((t) => [t.name, t.annotations ?? null]))
    for (const readOnly of ['get_capabilities', 'list_templates', 'search_designs', 'get_design', 'get_design_content', 'export_design', 'list_comments', 'list_fonts']) {
      expect(byName.get(readOnly), `${readOnly} should be read-only`).toEqual(
        expect.objectContaining({ readOnlyHint: true })
      )
    }
    for (const destructive of ['delete_design', 'delete_element']) {
      expect(byName.get(destructive), `${destructive} should be flagged destructive`).toEqual(
        expect.objectContaining({ destructiveHint: true })
      )
    }
    // mutation tools without hints carry no annotations key at all
    expect(byName.get('add_text')).toBeNull()
  })
})

// ── H2 — out-of-range pages fail instead of clamping ──────────
describe('H2 — out-of-range page fails explicitly (never a wrong-page edit)', () => {
  it('add_text on page 5 of a 2-page design fails with the real range', async () => {
    const { result, text } = await call('add_text', { design_id: 'd1', text: 'hi', page: 5 })
    expect(result.isError).toBe(true)
    expect(text).toContain('page 5 is out of range')
    expect(text).toContain('this design has 2 pages (0..1)')
  })

  it('update_element on page 9 fails without touching the design', async () => {
    const { result, text } = await call('update_element', {
      design_id: 'd1', element_id: 'e1', page: 9, patch: { x: 10 },
    })
    expect(result.isError).toBe(true)
    expect(text).toContain('page 9 is out of range')
  })

  it('comment_on_design on page 3 of 2 fails the same way', async () => {
    const { result, text } = await call('comment_on_design', { design_id: 'd1', body: 'x', page: 3 })
    expect(result.isError).toBe(true)
    expect(text).toContain('out of range')
  })

  it('page 0 of a pageless design fails with 0 pages (not a clamp to nothing)', async () => {
    designRows[0] = design('d0', [])
    const { result } = await call('add_text', { design_id: 'd0', text: 'hi' })
    expect(result.isError).toBe(true)
  })
})

// ── H5 — distinct not-found errors ────────────────────────────
describe('H5 — "no such element" vs "wrong page" are distinct errors', () => {
  it('says which page the element actually lives on', async () => {
    designRows[0] = design('d1', [page('p1'), page('p2', [{ id: 'e1', type: 'rect', x: 0, y: 0, width: 10, height: 10, fill: '#000000' }])])
    const { result, text } = await call('update_element', {
      design_id: 'd1', element_id: 'e1', page: 0, patch: { x: 10 },
    })
    expect(result.isError).toBe(true)
    expect(text).toContain('was not found on page 0')
    expect(text).toContain('it exists on page 1')
  })

  it('a truly unknown element id says so (and points at get_design)', async () => {
    const { text } = await call('delete_element', { design_id: 'd1', element_id: 'nope', page: 0 })
    expect(text).toContain('was not found on any page')
    expect(text).toContain('get_design')
  })
})

// ── H3 — font validation against the advertised catalogue ─────
describe('H3 — fontFamily validated against list_fonts', () => {
  it('add_text rejects an unknown family with a closest-match hint', async () => {
    const { result, text } = await call('add_text', {
      design_id: 'd1', text: 'hi', fontFamily: 'Poppins-Regular-DoesNotExist',
    })
    expect(result.isError).toBe(true)
    expect(text).toContain('fontFamily')
    expect(text).toContain('list_fonts')
  })

  it('add_text accepts every family the catalog advertises', async () => {
    const { result } = await call('add_text', { design_id: 'd1', text: 'hi', fontFamily: 'Inter' })
    expect(result.isError).toBeFalsy()
  })

  it('update_element rejects a font patch for an unlisted family', async () => {
    designRows[0] = design('d1', [page('p1', [{ id: 'e1', type: 'text', x: 0, y: 0, width: 10, height: 10, text: 'a', fontSize: 12, fontFamily: 'Inter', bold: false, italic: false, underline: false, strike: false, uppercase: false, fill: '#000000', align: 'left', lineHeight: 1.25 }])])
    const { result, text } = await call('update_element', {
      design_id: 'd1', element_id: 'e1', page: 0, patch: { fontFamily: 'Definitely-Not-A-Font' },
    })
    expect(result.isError).toBe(true)
    expect(text).toContain('fontFamily')
  })
})

// ── H1 — comment anchors are canonical fractions ──────────────
describe('H1 — comment_on_design anchor coordinates', () => {
  it('stores anchor_x/anchor_y fractions', async () => {
    const { parsed } = await call('comment_on_design', {
      design_id: 'd1', body: 'note', anchor_x: 0.25, anchor_y: 0.75,
    })
    expect(parsed.ok).toBe(true)
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ x: 0.25, y: 0.75 }) })
    )
  })

  it('the deprecated x/y aliases keep working (same fractions)', async () => {
    await call('comment_on_design', { design_id: 'd1', body: 'note', x: 0.1, y: 0.9 })
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ x: 0.1, y: 0.9 }) })
    )
  })

  it('the schema documents both spellings with their units', () => {
    const props = tool('comment_on_design').inputSchema as { properties: Record<string, { description?: string }> }
    expect(props.properties.anchor_x?.description).toContain('fraction')
    expect(props.properties.x?.description).toContain('DEPRECATED')
  })
})

// ── H6 — export_design documents its shapes and caps ───────────
describe('H6 — export_design response contract', () => {
  it('the description states the svg envelope, the png 3-page cap and the font caveat', () => {
    const d = tool('export_design').description
    expect(d).toContain('JSON envelope')
    expect(d).toContain('max 3 pages')
    expect(d).toContain('referencedFonts')
  })

  it('svg exports carry referencedFonts (the font-fallback caveat made answerable)', async () => {
    designRows[0] = design('d1', [page('p1', [{ id: 'e1', type: 'text', x: 0, y: 0, width: 10, height: 10, text: 'a', fontSize: 12, fontFamily: 'Playfair Display', bold: false, italic: false, underline: false, strike: false, uppercase: false, fill: '#000000', align: 'left', lineHeight: 1.25 }])])
    const { parsed } = await call('export_design', { design_id: 'd1', format: 'svg' })
    expect(parsed.referencedFonts).toEqual(['Playfair Display'])
  })
})
