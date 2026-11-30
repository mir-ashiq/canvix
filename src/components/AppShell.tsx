'use client'

import dynamic from 'next/dynamic'
import { useEffect } from 'react'
import { useAppStore } from '@/store/app-store'
import { Landing } from '@/components/landing/Landing'
import { Dashboard } from '@/components/dashboard/Dashboard'
import { ErrorBoundary, DevCrashHook, DevCrashProbe } from '@/components/ErrorBoundary'
import { readDesignIdFromLocation, isDesignPath, replaceUrl } from '@/lib/design-url'

const Editor = dynamic(() => import('@/components/editor/Editor'), {
  ssr: false,
  loading: () => (
    <div className="h-screen w-full flex items-center justify bg-[#E9EAF0]">
      <div className="flex flex-col items-center gap-4">
        <div className="h-10 w-10 rounded-full border-4 border-[#00C4CC] border-t-transparent animate-spin" />
        <p className="text-sm text-muted-foreground font-medium">Loading editor…</p>
      </div>
    </div>
  ),
})

// v0.35 hybrid (#BuildHybridAI): the competition surface. Dynamic for
// the same reason as the editor — it pulls the Firebase SDK and the
// heavy design-engine preview path; the landing page must not.
const HybridPage = dynamic(() => import('@/components/hybrid/HybridPage'), {
  ssr: false,
  loading: () => (
    <div className="flex h-screen w-full items-center justify-center">
      <div className="flex flex-col items-center gap-4">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-violet-500 border-t-transparent" />
        <p className="text-sm font-medium text-muted-foreground">Loading Canvix Hybrid…</p>
      </div>
    </div>
  ),
})

/**
 * v0.5: collaboration deep links — /design/<id> (canonical, v0.11.4) or the
 * legacy /?design=<id> / /?d=<id> query forms open the editor directly.
 */
function DeepLinkHandler() {
  useEffect(() => {
    try {
      const designId = readDesignIdFromLocation()
      if (!designId) return
      const openEditor = useAppStore.getState().openEditor
      // v4 P0-1: private hybrid-* documents are recovered from the
      // local IndexedDB mirror, NEVER from the server (there is no
      // server row; asking would 404 and, worse, is a request keyed
      // to the private design). This is what makes "refresh keeps my
      // local design" true for private documents.
      if (designId.startsWith('hybrid-')) {
        void import('@/lib/collab/offline-store')
          .then(({ getDoc }) => getDoc(designId))
          .then((doc) => {
            if (doc && doc.pages?.length) {
              openEditor({
                id: doc.designId,
                name: doc.name,
                width: doc.width,
                height: doc.height,
                pages: doc.pages,
                thumbnail: null,
                source: 'hybrid-private',
                createdAt: new Date(doc.savedAt).toISOString(),
                updatedAt: new Date(doc.savedAt).toISOString(),
                privateLocal: true,
              })
            } else if (isDesignPath()) {
              replaceUrl('/')
              useAppStore.getState().goLanding()
            }
          })
          .catch(() => {
            /* IndexedDB unavailable — stay on landing */
          })
        return
      }
      void fetch(`/api/designs/${encodeURIComponent(designId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((design) => {
          if (design && Array.isArray(design.pages)) {
            openEditor(design)
          } else if (isDesignPath()) {
            // /design/<unknown-id> — an honest reset to the landing page
            // instead of a dead URL that renders nothing.
            replaceUrl('/')
            useAppStore.getState().goLanding()
          }
        })
        .catch(() => {
          /* bad link — stay on landing */
        })
    } catch {
      /* SSR guard */
    }
  }, [])
  return null
}

/**
 * The single-page Canvix shell — shared by / (landing + dashboard) and
 * /design/<id> (deep link). The view switch is client-side; the URL is
 * kept in sync by the app store (see src/store/app-store.ts).
 */
export function AppShell() {
  const view = useAppStore((s) => s.view)

  // v0.12.2 (H4): per-surface error boundaries — a render-time crash
  // in the editor (or dashboard) shows the recovery UI instead of a
  // white screen; “Back to dashboard” remounts the crashed surface.
  // The dev-only crash probe lives inside the editor boundary (the
  // e2e target); production builds compile it out entirely.
  if (view === 'editor') {
    return (
      <ErrorBoundary label="editor">
        <Editor />
        <DevCrashProbe />
      </ErrorBoundary>
    )
  }
  // v0.35 hybrid (#BuildHybridAI): rendered inside this tree so
  // openEditor() can mount the real editor directly from it.
  if (view === 'hybrid') {
    return (
      <ErrorBoundary label="hybrid">
        <HybridPage />
      </ErrorBoundary>
    )
  }
  if (view === 'dashboard') {
    return (
      <ErrorBoundary label="dashboard">
        <Dashboard />
      </ErrorBoundary>
    )
  }
  return (
    <>
      <DeepLinkHandler />
      <DevCrashHook />
      <Landing />
    </>
  )
}
