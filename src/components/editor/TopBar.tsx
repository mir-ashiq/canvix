'use client'

import { useState } from 'react'
import { useToast } from '@/hooks/use-toast'
import { Home, MessageCircle, Play, Presentation, Share2, ChevronDown, Undo2, Redo2, Download, Github, Cloud, Check, Loader2, Ruler, History, Languages, Wand2, Zap, MousePointer2, Brush, Eye, BookMarked, Lock, CloudUpload } from 'lucide-react'
import { useAppStore } from '@/store/app-store'
import { useEditorStore } from '@/store/editor-store'
import { interactionMode } from '@/lib/editor-utils'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { HYBRID_COMPETITION_BUILD } from '@/lib/hybrid/competition-flag'
import { ExportDialog } from './ExportDialog'
import { ResizeDialog } from './ResizeDialog'
import { ShareDialog } from './ShareDialog'
import { VersionHistoryDialog } from './VersionHistoryDialog'
import { SaveAsTemplateDialog } from './SaveAsTemplateDialog'
import { TranslateDialog } from './TranslateDialog'
import { MagicLayersDialog } from './MagicLayersDialog'
import { PresenceAvatars } from './PresenceAvatars'
import { useCommentsStore } from '@/lib/comments-store'
import { markAllCommentsRead } from '@/hooks/use-comments'
import { ContextToolbar } from './PropertiesBar'

/** Canva-2026 editor topbar: 56px cyan→purple gradient, white text, File/Resize/Editing left, Preview/Share right. */
export function TopBar({ onSave, onShortcuts }: { onSave: () => Promise<void>; onShortcuts: () => void }) {
  const goDashboard = useAppStore((s) => s.goDashboard)
  const { toast } = useToast()
  const name = useEditorStore((s) => s.designName)
  const rename = useEditorStore((s) => s.rename)
  const undo = useEditorStore((s) => s.undo)
  const redo = useEditorStore((s) => s.redo)
  const canUndo = useEditorStore((s) => s.past.length > 0)
  const canRedo = useEditorStore((s) => s.future.length > 0)
  const dirty = useEditorStore((s) => s.dirty)
  const saving = useEditorStore((s) => s.saving)
  const savedAt = useEditorStore((s) => s.savedAt)
  // v4 P0-1: private-document status + the explicit Save-to-cloud door
  const privateLocal = useEditorStore((s) => s.privateLocal)
  const [promoting, setPromoting] = useState(false)
  const savePrivateToCloud = async () => {
    setPromoting(true)
    try {
      const id = await useEditorStore.getState().promoteToServer()
      if (id) {
        window.history.replaceState(null, '', `/design/${encodeURIComponent(id)}`)
        toast({ title: 'Saved to your workspace', description: 'This design now has a permanent link and autosaves.' })
      } else {
        toast({ title: 'Could not reach the server', description: 'The design stays private on this device — your edits are preserved. Try again when online.', variant: 'destructive' })
      }
    } finally {
      setPromoting(false)
    }
  }
  const editingMode = useEditorStore((s) => s.editingMode)
  const setEditingMode = useEditorStore((s) => s.setEditingMode)
  // v0.11.6 (F3): the mode control also needs the active tool — both derive
  // from the same store via interactionMode(), so the top bar can never
  // read "Editing" while the canvas is in Draw mode again
  const tool = useEditorStore((s) => s.tool)
  const setTool = useEditorStore((s) => s.setTool)
  const setPreviewOpen = useEditorStore((s) => s.setPreviewOpen)
  const setPanel = useEditorStore((s) => s.setPanel)
  const selectedIds = useEditorStore((s) => s.selectedIds)
  const showRulers = useEditorStore((s) => s.showRulers)
  const toggleRulers = useEditorStore((s) => s.toggleRulers)
  const commentsOpen = useEditorStore((s) => s.commentsOpen)
  const toggleComments = useEditorStore((s) => s.toggleComments)
  const animateOpen = useEditorStore((s) => s.animateOpen)
  const toggleAnimate = useEditorStore((s) => s.toggleAnimate)
  const designId = useEditorStore((s) => s.designId)
  const unreadCount = useCommentsStore((s) => s.unreadIds.size)

  const [exportOpen, setExportOpen] = useState(false)
  const [resizeOpen, setResizeOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [translateOpen, setTranslateOpen] = useState(false)
  const [saveTplOpen, setSaveTplOpen] = useState(false)
  const [magicLayersOpen, setMagicLayersOpen] = useState(false)

  const item = 'h-10 px-3 rounded-xl text-white/95 hover:bg-white/15 transition-colors text-sm font-semibold flex items-center gap-1.5 select-none'

  // v0.11.6 (F3): one derivation drives the label — the top bar and the
  // Tools panel can no longer disagree about the canvas mode
  const mode = interactionMode(editingMode, tool)

  // canva behaviour: an element selection replaces the topbar middle section with the context toolbar
  const hasSelection = selectedIds.length > 0

  return (
    <header className="h-14 cv-topbar-gradient flex items-center gap-1 px-2 sm:px-3 z-40 shrink-0 shadow-[0_1px_0_rgba(0,0,0,0.15)]">
      <Button variant="ghost" size="icon" className="rounded-full text-white hover:bg-white/15 hover:text-white shrink-0" onClick={goDashboard} aria-label="Back to home" title="Home">
        <Home size={19} />
      </Button>

      {hasSelection ? (
        /* context toolbar occupies the middle (desktop only; mobile gets the bottom bar) */
        <div className="hidden md:flex flex-1 min-w-0 overflow-hidden">
          <ContextToolbar />
        </div>
      ) : (
        <>
      {/* File menu */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button className={item} aria-label="File menu">
            File <ChevronDown size={12} className="opacity-70" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56 bg-[#16181D] border-white/10 text-white">
          <DropdownMenuItem className="gap-2" onClick={goDashboard}>
            <Home size={15} /> Home
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onClick={() => void onSave()}>
            <Cloud size={15} /> Save changes
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onClick={() => setResizeOpen(true)}>
            <Play size={15} /> Magic Resize
          </DropdownMenuItem>
          {!HYBRID_COMPETITION_BUILD && (
            <DropdownMenuItem className="gap-2" onClick={() => setMagicLayersOpen(true)}>
              <Wand2 size={15} /> Magic Layers — edit a flat design
            </DropdownMenuItem>
          )}
          {!HYBRID_COMPETITION_BUILD && (
            <DropdownMenuItem className="gap-2" onClick={() => setTranslateOpen(true)}>
              <Languages size={15} /> Translate design…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className="gap-2" onClick={toggleRulers}>
            <Ruler size={15} /> {showRulers ? 'Hide rulers' : 'Show rulers'}
            <span className="ml-auto text-[10px] text-white/40 font-semibold">⇧R</span>
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onClick={() => setVersionsOpen(true)}>
            <History size={15} /> Version history
          </DropdownMenuItem>
          {/* v0.17 (Wave 2): save the open design as a reusable template */}
          <DropdownMenuItem className="gap-2" onClick={() => setSaveTplOpen(true)}>
            <BookMarked size={15} /> Save as template…
          </DropdownMenuItem>
          <DropdownMenuSeparator className="bg-white/10" />
          <DropdownMenuItem className="gap-2" onClick={() => setExportOpen(true)}>
            <Download size={15} /> Download
          </DropdownMenuItem>
          <DropdownMenuSeparator className="bg-white/10" />
          <DropdownMenuItem className="gap-2" onClick={onShortcuts}>
            Keyboard shortcuts
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" asChild>
            <a href="https://github.com/mir-ashiq/canvix" target="_blank" rel="noreferrer">
              <Github size={15} /> GitHub repository
            </a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Magic Layers (hidden in the competition build — hackathon
          rules require Firebase AI Logic to be the only AI rail) */}
      {!HYBRID_COMPETITION_BUILD && (
        <button className={cn(item, 'hidden sm:flex')} onClick={() => setMagicLayersOpen(true)} aria-label="Magic Layers">
          <Wand2 size={13} className="text-white/80" /> Magic Layers
        </button>
      )}

      {/* Magic Resize */}
      <button className={cn(item, 'hidden md:flex')} onClick={() => setResizeOpen(true)} aria-label="Magic Resize">
        Magic Resize
      </button>

      {/* Editing / Draw / Viewing mode — v0.11.6 (F3): ONE derivation
          (interactionMode) drives this label, and the menu can activate
          drawing directly, where previously only the Tools panel could */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button className={item} aria-label="Editing mode">
            {mode === 'viewing' ? <Eye size={13} className="text-white/80" /> : mode === 'draw' ? <Brush size={13} className="text-white/80" /> : <MousePointer2 size={13} className="text-white/80" />}
            {mode === 'viewing' ? 'Viewing' : mode === 'draw' ? 'Draw' : 'Editing'} <ChevronDown size={12} className="opacity-70" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44 bg-[#16181D] border-white/10 text-white">
          <DropdownMenuItem className="gap-2" onClick={() => { setEditingMode('editing'); setTool('select') }}>
            <MousePointer2 size={15} /> Editing — select & edit
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onClick={() => { setEditingMode('editing'); setTool('draw') }}>
            <Brush size={15} /> Draw — freehand brush
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onClick={() => setEditingMode('viewing')}>
            <Eye size={15} /> Viewing — read only
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* title + save state */}
      <div className="flex items-center gap-2 min-w-0 ml-1">
        <input
          value={name}
          onChange={(e) => rename(e.target.value)}
          onBlur={() => void onSave()}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          className="text-sm font-semibold bg-transparent text-white outline-none rounded-lg px-2 py-1.5 hover:bg-white/15 focus:bg-white/20 min-w-0 w-32 sm:w-48 truncate placeholder:text-white/60"
          aria-label="Design name"
          maxLength={80}
          placeholder="Untitled design"
        />
        <span className="hidden md:inline-flex items-center gap-1 text-xs text-white/85 shrink-0">
          {privateLocal ? (
            // v4 P0-1: honest status for PRIVATE documents — nothing
            // leaves the device; the only door to the cloud is the
            // explicit consent button next to it.
            <>
              <Lock size={12} /> Private — saved on this device
            </>
          ) : saving ? (
            <>
              <Loader2 size={12} className="animate-spin" /> Saving…
            </>
          ) : dirty ? (
            <>
              <Cloud size={12} /> Unsaved
            </>
          ) : savedAt ? (
            <>
              <Check size={12} /> All changes saved
            </>
          ) : null}
        </span>
        {privateLocal && (
          <Button
            variant="ghost"
            size="sm"
            className="hidden md:inline-flex h-6 px-2 text-xs text-white hover:bg-white/15 hover:text-white"
            onClick={() => void savePrivateToCloud()}
            disabled={promoting}
            title="Upload this design to your workspace (explicit consent)"
          >
            {promoting ? <Loader2 size={12} className="animate-spin" /> : <CloudUpload size={12} />}
            Save to cloud
          </Button>
        )}
      </div>
      </>
      )}

      <div className="ml-auto flex items-center gap-0.5 sm:gap-1 shrink-0">
        {/* v0.5: collaborators + connection status */}
        <PresenceAvatars />
        <Button variant="ghost" size="icon" className="rounded-lg text-white hover:bg-white/15 hover:text-white" onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
          <Undo2 size={17} />
        </Button>
        <Button variant="ghost" size="icon" className="rounded-lg text-white hover:bg-white/15 hover:text-white" onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
          <Redo2 size={17} />
        </Button>
        <Button variant="ghost" size="icon" className={cn('relative rounded-lg hover:bg-white/15 hover:text-white', commentsOpen ? 'text-white bg-white/15' : 'text-white')} onClick={() => { toggleComments(); if (!commentsOpen && designId) markAllCommentsRead(designId) }} aria-label="Comments" title="Comments">
          <MessageCircle size={17} className={cn(commentsOpen && 'fill-white/20')} />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#FF5C8A] text-white text-[9px] font-bold flex items-center justify-center">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </Button>
        <button className={cn(item, 'hidden sm:flex')} onClick={toggleAnimate} aria-label="Animate">
          <Zap size={13} className={cn(animateOpen && 'text-[#02C0CC]')} /> Animate
        </button>
        <button className={cn(item, 'hidden sm:flex')} onClick={() => setPreviewOpen(true)} aria-label="Preview design">
          <Play size={14} /> Preview
        </button>
        {/* v0.18 (Wave 3): present with speaker notes */}
        <button
          className={cn(item, 'hidden md:flex')}
          onClick={() => useEditorStore.getState().setPresentOpen(true)}
          aria-label="Present with speaker notes"
          title="Present with speaker notes"
          data-testid="present-notes-button"
        >
          <Presentation size={14} /> Present
        </button>
        <Button size="sm" className="btn-cv-white h-10 px-4 sm:px-5 gap-1.5 font-semibold" onClick={() => setShareOpen(true)}>
          <Share2 size={15} /> <span className="hidden sm:inline">Share</span>
        </Button>
        <Button size="icon" variant="ghost" className="rounded-lg text-white hover:bg-white/15 hover:text-white" onClick={() => setExportOpen(true)} aria-label="Download" title="Download">
          <Download size={17} />
        </Button>
      </div>

      <ExportDialog open={exportOpen} onOpenChange={setExportOpen} />
      <ResizeDialog open={resizeOpen} onOpenChange={setResizeOpen} />
      <ShareDialog open={shareOpen} onOpenChange={setShareOpen} />
      <VersionHistoryDialog open={versionsOpen} onOpenChange={setVersionsOpen} />
      <SaveAsTemplateDialog open={saveTplOpen} onOpenChange={setSaveTplOpen} />
      <TranslateDialog open={translateOpen} onOpenChange={setTranslateOpen} />
      <MagicLayersDialog open={magicLayersOpen} onOpenChange={setMagicLayersOpen} />
    </header>
  )
}
