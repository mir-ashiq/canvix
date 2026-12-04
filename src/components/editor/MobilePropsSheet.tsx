'use client'

import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { useEditorStore } from '@/store/editor-store'
import { Button } from '@/components/ui/button'

/**
 * v0.35 (M2): the mobile bottom-sheet properties. The contextual
 * toolbar's full control set as a wrap-layout sheet with canva-mobile
 * chrome (grab handle, element-type title, close) — replacing the old
 * single-row horizontal scroll bar, because a 40-icon scroll row is not
 * a touch UI. The canvas stays interactive (no backdrop): tapping empty
 * canvas deselects (existing touch behaviour) and the sheet follows the
 * selection away; the X button does the same explicitly.
 */
const TYPE_LABELS: Record<string, string> = {
  text: 'Text',
  image: 'Image',
  rect: 'Rectangle',
  rounded: 'Rounded',
  ellipse: 'Ellipse',
  triangle: 'Triangle',
  star: 'Star',
  polygon: 'Polygon',
  path: 'Shape',
  line: 'Line',
  stroke: 'Drawing',
  table: 'Table',
  group: 'Group',
  video: 'Video',
  audio: 'Audio',
  chart: 'Chart',
  sticker: 'Sticker',
  frame: 'Frame',
  embed: 'Embed',
  plugin: 'App',
}

export function MobilePropsSheet({ children }: { children: ReactNode }) {
  const clearSelection = useEditorStore((s) => s.clearSelection)
  const title = useEditorStore((s) => {
    const ids = s.selectedIds
    if (ids.length === 0) return ''
    if (ids.length > 1) return `${ids.length} selected`
    const el = s.pages[s.currentPage]?.elements.find((e) => e.id === ids[0])
    const type = el?.type ?? ''
    return TYPE_LABELS[type] ?? (type ? type[0].toUpperCase() + type.slice(1) : '')
  })

  return (
    <section
      className="fixed inset-x-0 bottom-14 z-40 flex max-h-[46vh] flex-col rounded-t-3xl border-t border-white/[0.09] bg-[#16181D] shadow-2xl shadow-black/50"
      aria-label="Element properties"
      data-testid="mobile-props-sheet"
    >
      <div className="flex shrink-0 justify-center pt-2 pb-1">
        <div className="h-1 w-10 rounded-full bg-white/20" aria-hidden="true" />
      </div>
      <div className="flex shrink-0 items-center justify-between px-4 pb-1">
        <h2 className="text-[13px] font-bold text-white/90">{title}</h2>
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 rounded-full text-white/80 hover:bg-white/10 hover:text-white"
          onClick={clearSelection}
          aria-label="Close properties"
        >
          <X size={16} />
        </Button>
      </div>
      {/* the toolbar content grows; this one container scrolls */}
      <div className="cv-scroll-dark min-h-0 overflow-y-auto">{children}</div>
    </section>
  )
}
