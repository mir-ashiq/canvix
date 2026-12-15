import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { withLogging } from '@/lib/observability'
import { isSameOrigin, CSRF_REJECTED } from '@/lib/auth/csrf'
import { resolveCommentAuthor, isCommentAuthor } from '@/lib/comments/author'

export const runtime = 'nodejs'
export const maxDuration = 30

/**
 * PATCH /api/comments/[id] — resolve / reopen / edit own comment.
 * DELETE /api/comments/[id] — delete own comment (or thread with replies).
 *
 * v0.36.1 (security): authorization is derived SERVER-SIDE — the
 * session user id when logged in, the HttpOnly guest token otherwise.
 * The client-supplied `actorId` body field / query param is IGNORED:
 * it was forgeable, so anyone could claim to be any comment author.
 * Resolve/reopen stays open to all viewers (canva parity — toggling a
 * flag is not an integrity problem); edit/delete require the
 * server-derived identity to match the row's authorId.
 */
async function __canvix_patch(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isSameOrigin(req)) return NextResponse.json(CSRF_REJECTED, { status: 403 })
  try {
    const body = (await req.json().catch(() => ({}))) as {
      resolved?: boolean
      body?: string
      /** @deprecated v0.36.1 — ignored; identity is server-derived */
      actorId?: string
    }

    const existing = await db.comment.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ error: 'Comment not found.' }, { status: 404 })

    const actor = await resolveCommentAuthor(req)

    // resolve/reopen: anyone viewing the design can toggle (canva
    // parity) — a boolean flag, not content; attribution is logged
    // under the server-derived identity
    if (typeof body.resolved === 'boolean') {
      const updated = await db.comment.update({ where: { id }, data: { resolved: body.resolved } })
      await db.designEvent
        .create({ data: { designId: updated.designId, actorId: actor.id, kind: 'comment:activity', payload: { commentId: id } } })
        .catch(() => { /* best-effort */ })
      const res = NextResponse.json({ ok: true, resolved: updated.resolved })
      if (actor.setCookieHeader) res.headers.append('Set-Cookie', actor.setCookieHeader)
      return res
    }

    // body edit: only the author — server-side identity match, never
    // a client-supplied actorId
    if (typeof body.body === 'string') {
      if (!isCommentAuthor(existing.authorId, actor)) {
        return NextResponse.json({ error: 'Only the author can edit this comment.' }, { status: 403 })
      }
      const text = body.body.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, 2000)
      if (!text) return NextResponse.json({ error: 'A comment body is required.' }, { status: 400 })
      await db.comment.update({ where: { id }, data: { body: text } })
      await db.designEvent
        .create({ data: { designId: existing.designId, actorId: actor.id, kind: 'comment:activity', payload: { commentId: id } } })
        .catch(() => { /* best-effort */ })
      const res = NextResponse.json({ ok: true })
      if (actor.setCookieHeader) res.headers.append('Set-Cookie', actor.setCookieHeader)
      return res
    }

    return NextResponse.json({ error: 'Nothing to update.' }, { status: 400 })
  } catch (err) {
    console.error('[comments PATCH]', err)
    return NextResponse.json({ error: 'Could not update the comment.' }, { status: 502 })
  }
}

async function __canvix_delete(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isSameOrigin(req)) return NextResponse.json(CSRF_REJECTED, { status: 403 })
  try {
    const existing = await db.comment.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ error: 'Comment not found.' }, { status: 404 })

    // v0.36.1: the ?actorId= query param is ignored; the server-derived
    // identity is the only authorization source
    const actor = await resolveCommentAuthor(req)

    // only the author may delete
    if (!isCommentAuthor(existing.authorId, actor)) {
      return NextResponse.json({ error: 'Only the author can delete this comment.' }, { status: 403 })
    }

    // delete the whole thread when a root comment goes
    if (existing.parentId) {
      await db.comment.delete({ where: { id } })
    } else {
      await db.comment.deleteMany({ where: { OR: [{ id }, { parentId: id }] } })
    }

    await db.designEvent
      .create({ data: { designId: existing.designId, actorId: actor.id, kind: 'comment:activity', payload: { commentId: id, deleted: true } } })
      .catch(() => { /* best-effort */ })

    const res = NextResponse.json({ ok: true })
    if (actor.setCookieHeader) res.headers.append('Set-Cookie', actor.setCookieHeader)
    return res
  } catch (err) {
    console.error('[comments DELETE]', err)
    return NextResponse.json({ error: 'Could not delete the comment.' }, { status: 502 })
  }
}

// v0.12.5 (H7): opt-in request logging wrapper — passthrough
// unless CANVIX_LOG=requests (see src/lib/observability.ts)
export const PATCH = withLogging('PATCH /api/comments/[id]', __canvix_patch)
export const DELETE = withLogging('DELETE /api/comments/[id]', __canvix_delete)
