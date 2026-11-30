'use client'

// ─────────────────────────────────────────────────────────────
// v4 P0-5: ONE shared lazy Editor instance.
//
// Two separate next/dynamic() call sites (AppShell's mount and the
// hybrid page's offline warm-up) each keep their own loader state —
// warming one did NOT warm the other, and offline the second loader
// threw ChunkLoadError. A single shared instance means: if the hybrid
// page warmed it, the AppShell mount reuses the SAME resolved module.
// ─────────────────────────────────────────────────────────────

import dynamic from 'next/dynamic'

export const EditorLazy = dynamic(() => import('@/components/editor/Editor'), {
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
