'use client'

// /hybrid — thin entry for the Canvix Hybrid competition surface
// (#BuildHybridAI 2026). The real surface is a client view inside
// the AppShell tree (see src/components/hybrid/HybridPage.tsx);
// this route just selects that view, so deep links and refreshes
// land in the right place and openEditor() keeps working.

import { useEffect } from 'react'
import { AppShell } from '@/components/AppShell'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { useAppStore } from '@/store/app-store'

export default function HybridRoute() {
  const goHybrid = useAppStore((s) => s.goHybrid)

  // Mount-only: entering /hybrid directly (deep link / refresh) selects
  // the hybrid view. Deliberately NOT reactive on `view` — once the
  // user opens a design, openEditor() switches the store to 'editor'
  // and this route's tree stays mounted (replaceState navigation); a
  // reactive effect here would drag them straight back to hybrid.
  useEffect(() => {
    if (useAppStore.getState().view !== 'hybrid') goHybrid()
  }, [])

  return (
    <ErrorBoundary label="app">
      <AppShell />
    </ErrorBoundary>
  )
}
