// F-03 regression tests — the MCP comment rail.
//
// comment_on_design used to accept ANY `author` display name and store
// it verbatim (authorId was the fixed agent:mcp, but the UI keys display
// on authorName) — an agent could post as "Alice", the owner, and the
// thread rendered it exactly like Alice's own comment.
//
// Invariants under test:
//   1. every stored agent name carries a visible badge —
//      "AI Agent" when unnamed, "AI Agent (<name>)" when named
//   2. a name equal to the design owner's or an existing participant's
//      name can still never render bare (the badge is structural)
//   3. hostile input inside the name (control chars, bidi overrides,
//      emoji, >40 chars) is sanitized by the shared helper
//   4. the tool's response reports the badged name it stored

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── db mock — just what comment_on_design touches ──────────────
const commentCreate = vi.hoisted(() => vi.fn())
const designFindUnique = vi.hoisted(() => vi.fn())
const designEventCreate = vi.hoisted(() => vi.fn())
vi.mock('@/lib/db', () => ({
  db: {
    comment: { create: commentCreate },
    design: { findUnique: designFindUnique },
    designEvent: { create: designEventCreate },
  },
}))
vi.mock('@/lib/ai/provider', () => ({
  hasProvider: vi.fn().mockResolvedValue(false),
  getClientForSlot: vi.fn().mockResolvedValue(null),
  getClientForSlotForUser: vi.fn().mockResolvedValue(null),
  recordUsage: vi.fn(),
  rateLimit: vi.fn().mockResolvedValue({ ok: true }),
  DEFAULT_VISION_MODEL: 'test-model',
}))

import { buildTools } from './tools'

const DESIGN = {
  id: 'd1',
  name: 'Owner poster',
  ownerId: 'user_owner',
  deletedAt: null,
  pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [] }],
}

function findTool(name: string) {
  const tool = buildTools({ req: { headers: new Headers({ host: 'localhost' }) } }).find((t) => t.name === name)
  if (!tool) throw new Error(`tool ${name} not found`)
  return tool
}

async function comment(args: Record<string, unknown>) {
  const tool = findTool('comment_on_design')
  const result = await tool.handler({ design_id: 'd1', body: 'note', ...args })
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
  designFindUnique.mockResolvedValue(DESIGN)
  designEventCreate.mockResolvedValue({})
  commentCreate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: 'c_new', ...data }))
})

describe('comment_on_design — F-03 display-name provenance', () => {
  it('stores plain "AI Agent" when no author is supplied', async () => {
    const { result } = await comment({})
    expect(result.isError).toBeFalsy()
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: 'AI Agent', authorId: 'agent:mcp' }) })
    )
  })

  it('wraps any author in a visible "AI Agent (<name>)" badge', async () => {
    await comment({ author: 'Helper' })
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: 'AI Agent (Helper)' }) })
    )
  })

  it('the agent can never render exactly as the owner or a participant ("Alice")', async () => {
    const { parsed } = await comment({ author: 'Alice' }) // the owner's name
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: 'AI Agent (Alice)' }) })
    )
    expect(parsed.author).toBe('AI Agent (Alice)')
  })

  it('sanitizes hostile input inside the badge (bidi override, control chars)', async () => {
    await comment({ author: 'Bob\u202E' })
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: 'AI Agent (Bob)' }) })
    )
    await comment({ author: '***' })
    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: 'AI Agent' }) })
    )
  })

  it('the stored name never exceeds the 40-char column cap', async () => {
    await comment({ author: 'A'.repeat(300) })
    const stored = commentCreate.mock.calls[0]![0] as { data: { authorName: string } }
    expect(stored.data.authorName.length).toBeLessThanOrEqual(40)
  })

  it('reports the badged name in its response', async () => {
    const { parsed } = await comment({ author: 'Helper' })
    expect(parsed.author).toBe('AI Agent (Helper)')
    expect(parsed.ok).toBe(true)
  })
})
