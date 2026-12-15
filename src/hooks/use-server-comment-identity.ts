'use client'

/**
 * Server-side comment identity for the client (v0.36.1).
 *
 * The comment routes no longer trust the localStorage participant id —
 * the server derives the author from the session or the HttpOnly
 * guest cookie. This hook asks the server "who am I?" so the UI can
 * gate edit/delete affordances on the SAME identity the server will
 * authorize, instead of the (now unrelated) localStorage id.
 *
 * The hook never sees the guest token itself (HttpOnly) — only the
 * derived author id, which is safe to expose (it is already public in
 * every comment listing).
 */

import { useEffect, useState } from 'react'

/** One-shot promise helper for non-React callers (e.g. refetch loops). */
let promise: Promise<string | null> | null = null
export function serverCommentAuthorId(): Promise<string | null> {
  if (promise) return promise
  promise = fetch('/api/comments/whoami', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { authorId?: string } | null) => {
      const id = d?.authorId ?? null
      cached = id
      return id
    })
    .catch(() => {
      cached = null
      return null
    })
  return promise
}

export interface ServerCommentIdentity {
  /** the exact authorId the server will attribute our comments to */
  authorId: string | null
  /** true once the /whoami call has settled */
  loaded: boolean
}

let cached: string | null | undefined

export function useServerCommentIdentity(): ServerCommentIdentity {
  const [authorId, setAuthorId] = useState<string | null>(
    cached === undefined ? null : cached
  )
  const [loaded, setLoaded] = useState(cached !== undefined)

  useEffect(() => {
    let cancelled = false
    fetch('/api/comments/whoami', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { authorId?: string } | null) => {
        if (cancelled) return
        cached = d?.authorId ?? null
        setAuthorId(cached)
        setLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  return { authorId, loaded }
}
