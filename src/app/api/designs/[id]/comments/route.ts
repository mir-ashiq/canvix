import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { withLogging } from '@/lib/observability'
import { isSameOrigin, CSRF_REJECTED } from '@/lib/auth/csrf'
import { resolveCommentAuthor, isCommentAuthor } from '@/lib/comments/author'
import { sanitizeCommentDisplayName, guestDisplayName, namesMatch } from '@/lib/comments/display-name'

export const runtime = 'nodejs'
export const maxDuration = 30

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** F-03: the display name already belongs to someone else in this thread. */
const NAME_TAKEN =
  'That display name is already used by a participant in this thread — pick another.'

/**
 * GET /api/designs/[id]/comments — all comment threads for a design.
 * POST — add a comment (top-level pin or reply via parentId).
 *
 * v0.36.1 (security): the author identity is DERIVED SERVER-SIDE — the
 * session user id when logged in, an HttpOnly server-issued guest token
 * otherwise. Client-supplied `authorId` is ignored entirely (it was
 * forgeable, which let anyone edit/delete/impersonate another
 * participant's comments — see the v0.36.1 changelog).
 */
async function __canvix_get(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    const comments = await db.comment.findMany({
      where: { designId: id },
      orderBy: [{ createdAt: 'asc' }],
      take: 500,
    })
    return NextResponse.json(
      comments.map((c) => ({
        id: c.id,
        designId: c.designId,
        pageId: c.pageId,
        x: c.x,
        y: c.y,
        elementId: c.elementId,
        authorId: c.authorId,
        authorName: c.authorName,
        authorColor: c.authorColor,
        body: c.body,
        parentId: c.parentId,
        resolved: c.resolved,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      }))
    )
  } catch (err) {
    console.error('[comments GET]', err)
    return NextResponse.json({ error: 'Could not load comments.' }, { status: 502 })
  }
}

interface CommentBody {
  pageId?: string
  x?: number
  y?: number
  elementId?: string
  /** @deprecated v0.36.1 — ignored; identity comes from the session or HttpOnly cookie */
  authorId?: string
  authorName?: string
  authorColor?: string
  body?: string
  parentId?: string
}

async function __canvix_post(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: designId } = await params
  if (!isSameOrigin(req)) return NextResponse.json(CSRF_REJECTED, { status: 403 })
  // v0.12.3 (H5): comment spam brake — humans don't post 60/min.
  const limit = checkRateLimit(req, 'comments:create')
  if (!limit.ok) return rateLimitResponse(limit)
  try {
    const body = (await req.json().catch(() => ({}))) as CommentBody

    const text = (body.body ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, 2000)
    if (!text) return NextResponse.json({ error: 'A comment body is required.' }, { status: 400 })

    // v0.36.1: server-side identity — the ONLY authorId that exists
    const author = await resolveCommentAuthor(req)
    const authorId = author.id
    const isGuest = !authorId.startsWith('user:')

    // v0.36.5 (F-03): display-name validation — the name a comment
    // renders under is provenance, and it used to be fully caller-
    // chosen on both rails, so anyone (guest or agent) could post as
    // "Alice" and read as Alice. Three rules now hold:
    //   1. guests are visibly badged ("Guest · <name>") — a guest can
    //      never render exactly as a named participant;
    //   2. logged-in users fall back to their own username, not "Guest";
    //   3. nobody may take a name that already belongs to a DIFFERENT
    //      author in this thread, or the design owner's username.
    const authorName = isGuest
      ? guestDisplayName(body.authorName ?? '')
      : sanitizeCommentDisplayName(body.authorName ?? '') || author.username || authorId.slice(5)
    const authorColor = HEX_COLOR.test(body.authorColor ?? '') ? body.authorColor! : '#7630D7'

    // anchor: page must belong to the design
    const design = await db.design.findUnique({ where: { id: designId }, select: { pages: true, ownerId: true } })
    if (!design) return NextResponse.json({ error: 'Design not found.' }, { status: 404 })

    // F-03 rule 3: the name must not already belong to someone else in
    // this thread (or the owner). Same author re-using their own name
    // (and a guest re-using "their" name) is fine.
    const participants = await db.comment.findMany({
      where: { designId },
      select: { authorId: true, authorName: true },
      take: 500,
    })
    const clashing = participants.some((p) => p.authorId !== authorId && namesMatch(p.authorName, authorName))
    if (!clashing && design.ownerId) {
      const owner = await db.user.findUnique({ where: { id: design.ownerId }, select: { username: true } })
      if (owner && namesMatch(owner.username, authorName)) return NextResponse.json({ error: NAME_TAKEN }, { status: 400 })
    }
    if (clashing) return NextResponse.json({ error: NAME_TAKEN }, { status: 400 })

    const parentId = body.parentId ? String(body.parentId).slice(0, 40) : null
    let pageId = (body.pageId ?? '').slice(0, 40)
    let x = Number(body.x)
    let y = Number(body.y)
    let elementId = body.elementId ? String(body.elementId).slice(0, 40) : null

    if (parentId) {
      // reply: inherit the thread's anchor
      const parent = await db.comment.findFirst({ where: { id: parentId, designId } })
      if (!parent) return NextResponse.json({ error: 'Parent comment not found.' }, { status: 400 })
      pageId = parent.pageId
      x = parent.x
      y = parent.y
      elementId = parent.elementId
    } else {
      const pages = (design.pages as unknown as { id?: string }[]) ?? []
      if (!pageId || !pages.some((p) => p.id === pageId)) {
        return NextResponse.json({ error: 'A valid pageId is required.' }, { status: 400 })
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return NextResponse.json({ error: 'Valid anchor coordinates are required.' }, { status: 400 })
      }
      // normalized fractions 0..1
      x = Math.min(1, Math.max(0, x))
      y = Math.min(1, Math.max(0, y))
    }

    const created = await db.comment.create({
      data: {
        designId,
        pageId,
        x,
        y,
        elementId,
        authorId,
        authorName,
        authorColor,
        body: text,
        parentId,
      },
    })

    // broadcast comment activity through the collab event log so live
    // sessions refetch (kind is inert to the document model)
    await db.designEvent
      .create({ data: { designId, actorId: author.id, kind: 'comment:activity', payload: { commentId: created.id } } })
      .catch(() => { /* best-effort */ })

    const res = NextResponse.json({
      id: created.id,
      designId: created.designId,
      pageId: created.pageId,
      x: created.x,
      y: created.y,
      elementId: created.elementId,
      authorId: created.authorId,
      authorName: created.authorName,
      authorColor: created.authorColor,
      body: created.body,
      parentId: created.parentId,
      resolved: created.resolved,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    })
    if (author.setCookieHeader) res.headers.append('Set-Cookie', author.setCookieHeader)
    return res
  } catch (err) {
    console.error('[comments POST]', err)
    return NextResponse.json({ error: 'Could not create the comment.' }, { status: 502 })
  }
}

// v0.12.5 (H7): opt-in request logging wrapper — passthrough
// unless CANVIX_LOG=requests (see src/lib/observability.ts)
export const GET = withLogging('GET /api/designs/[id]/comments', __canvix_get)
export const POST = withLogging('POST /api/designs/[id]/comments', __canvix_post)
