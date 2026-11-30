'use client'

import { create } from 'zustand'
import type { DesignRecord } from '@/lib/types'
import { designPath, replaceUrl } from '@/lib/design-url'

export type AppView = 'landing' | 'dashboard' | 'editor' | 'hybrid'

interface AppStore {
  view: AppView
  /** design to open in the editor (already fetched) */
  pendingDesign: DesignRecord | null
  goLanding: () => void
  goDashboard: () => void
  goHybrid: () => void
  openEditor: (design: DesignRecord) => void
}

export const useAppStore = create<AppStore>((set) => ({
  // v4 deployment: the COMPETITION build opens the Hybrid creative
  // workspace at "/" — that IS the product for judges. The production
  // Canvix build keeps its landing page (flag unset → unchanged).
  view: process.env.NEXT_PUBLIC_HYBRID_COMPETITION === '1' ? 'hybrid' : 'landing',
  pendingDesign: null,
  // v0.11.4: the address bar follows the view — the editor lives at
  // /design/<id>, everything else resets to /. replaceState (not push)
  // because popstate is not routed in this SPA shell.
  // v0.27.2: every view switch also resets the window scroll — the
  // swap is client-side (no navigation), so without this the browser
  // keeps the offset: a landing page scrolled to the FAQ opened the
  // dashboard (or editor) mid-page. Instant, not smooth: the reset
  // must land before React commits the shorter view, or the browser
  // clamps a stale offset to the new page's max scroll.
  goLanding: () => {
    // v4 deployment: in the competition build the hybrid workspace IS
    // the landing surface — "back to home" lands there, not on the
    // (hidden) production marketing page.
    set({ view: process.env.NEXT_PUBLIC_HYBRID_COMPETITION === '1' ? 'hybrid' : 'landing' })
    replaceUrl('/')
    window.scrollTo(0, 0)
  },
  goDashboard: () => {
    set({ view: 'dashboard' })
    replaceUrl('/')
    window.scrollTo(0, 0)
  },
  // v0.35 hybrid (#BuildHybridAI): the competition surface is a
  // client view inside the AppShell tree (NOT a standalone route —
  // openEditor only mounts Editor.tsx inside this tree), reachable
  // at /hybrid which simply sets this view.
  goHybrid: () => {
    set({ view: 'hybrid' })
    replaceUrl('/hybrid')
    window.scrollTo(0, 0)
  },
  openEditor: (design) => {
    set({ view: 'editor', pendingDesign: design })
    if (design?.id) replaceUrl(designPath(design.id))
    window.scrollTo(0, 0)
  },
}))
