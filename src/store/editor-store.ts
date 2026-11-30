'use client'

import { create } from 'zustand'
import {
  uid,
  type AnyElement,
  type Background,
  type BrandKit,
  createGroupElement,
  DEFAULT_BRAND,
  type DesignRecord,
  type DesignVersion,
  type ManualGuide,
  type PageData,
} from '@/lib/types'
import type { TemplateDef } from '@/lib/templates'
import type { DesignBrief } from '@/lib/agent/brief'
import { magicRelayoutPages } from '@/lib/magic'
import {
  clearPageAnimations,
  magicAnimatePage,
} from '@/lib/animations'
import type { ElementAnimation, PageTransition } from '@/lib/types'
import type { CollabOp, DesignEventRow } from '@/lib/collab/protocol'
import type { Collaborator, CollabStatus } from '@/lib/collab/protocol'
import { distributeEvenly } from '@/lib/distribute'

export type PanelId =
  | 'templates'
  | 'elements'
  | 'text'
  | 'brand'
  | 'uploads'
  | 'photos'
  | 'videos'
  | 'audio'
  | 'tools'
  | 'projects'
  | 'apps'
  | 'background'
  | 'layers'
  | null

interface HistoryEntry {
  pages: PageData[]
  currentPage: number
}

// module-level clipboard (not reactive)
let clipboard: AnyElement[] = []

// ── v0.10 offline merge: stamping choke points ────────────────
// Local mutations that create/modify/delete elements stamp the change with
// the session's hybrid logical clock; full-replace ops (undo, resize,
// restore…) stamp the *broadcast copy* only, so local history snapshots keep
// their O(1) structural sharing (unstamped local state is content-equal to
// the stamped replicas — epoch loses to any stamped write, which is exactly
// the replace-op's intent). See src/lib/collab/{hlc,merge}.ts.
import { getClock } from '@/lib/collab/hlc'
import { mergePages, stampPage, stampPages } from '@/lib/collab/merge'
import { eventHlc } from '@/lib/collab/protocol'

function nowHlc(): string {
  return getClock().nowHlc()
}

// ── v0.5 collaboration: op emission ─────────────────
// The store is the single source of truth for local mutations. After every
// LOCAL mutation it emits an op through the registered emitter (set by
// use-collab). Remote ops flow back through `applyRemoteOp`, which never
// emits — so there is no feedback loop and no re-entry flag needed.

type OpEmitter = (op: CollabOp) => void
let emitOp: OpEmitter | null = null

/** Register (or clear) the collaboration op emitter. */
export function setOpEmitter(fn: OpEmitter | null) {
  emitOp = fn
}

function emit(op: CollabOp) {
  try {
    emitOp?.(op)
  } catch {
    /* collab emission must never break local editing */
  }
}

interface EditorState {
  designId: string | null
  /** v0.35 hybrid (v4 P0-1): a private local document (hybrid-* id or
   *  flagged on load). True → no server autosave, no collab, no
   *  comments, no content telemetry; IndexedDB is the store of truth
   *  until an explicit Save-to-cloud promotes it. */
  privateLocal: boolean
  designName: string
  width: number
  height: number
  pages: PageData[]
  currentPage: number
  selectedIds: string[]
  zoom: number
  panel: PanelId
  past: HistoryEntry[]
  future: HistoryEntry[]
  dirty: boolean
  savedAt: number | null
  saving: boolean
  /** increments on every content mutation — used by autosave */
  version: number

  // canva-2026 chrome
  /** read-only toggle (top bar) — viewing wins over any tool. v0.11.6:
   *  the top bar now labels the COMBINED mode (see interactionMode() in
   *  lib/editor-utils) so this field and `tool` can no longer be read as
   *  disagreeing controls (QA finding F3). */
  editingMode: 'editing' | 'viewing'
  previewOpen: boolean
  /** v0.18 (Wave 3): presenter view — fullscreen present + speaker notes */
  presentOpen: boolean
  /** v0.18 (Wave 3): grid overlay (editor preference — never document data) */
  showGrid: boolean
  /** v0.18 (Wave 3): grid cell size in page px (8..160) */
  gridSize: number
  /** v0.18 (Wave 3): snap element drags to the grid */
  snapToGrid: boolean
  /** freehand draw tool — activating one also leaves viewing mode (F3) */
  tool: 'select' | 'draw'
  drawColor: string
  drawSize: number
  brand: BrandKit

  // v0.3.1: rulers & manual guides
  showRulers: boolean
  manualGuides: ManualGuide[]
  toggleRulers: () => void
  addManualGuide: (axis: 'x' | 'y', position: number) => string
  moveManualGuide: (id: string, position: number) => void
  removeManualGuide: (id: string) => void
  clearManualGuides: () => void

  // v0.3.1: version history (server-backed on Postgres since v0.4; localStorage fallback)
  versions: DesignVersion[]
  saveVersion: (label?: string) => void
  /** v0.24 (D5): snapshot automatically before a destructive op — the
   *  caller names the operation so the label says what it protects. */
  autoVersion: (reason: string) => void
  restoreVersion: (id: string) => void
  deleteVersion: (id: string) => void

  // v0.3.1: image crop dialog target (set from context menu / toolbar)
  cropTargetId: string | null
  openCrop: (id: string) => void
  closeCrop: () => void

  // v0.9: read-only mode — the open design belongs to another account;
  // autosave is disabled and the editor shows a view-only banner
  readOnly: boolean

  // v0.32 (Unified Canvix AI): the design's stored brief contract (AI
  // provenance) — hydrates from the design GET, set at DesignAgent
  // Apply. Carried by the chat agent's design context so refinement
  // runs on this design stay gated on the verified requirements.
  aiBrief: DesignBrief | null
  setAIBrief: (brief: DesignBrief | null) => void
  /** v0.32.1: the contract waiting to be persisted. Set at Apply;
   *  the design save carries it to the server (PUT /api/designs/[id]
   *  body.aiProvenance), where it is normalized in 'reject' mode and
   *  verified against the saved pages; cleared once the save answers
   *  (stored or rejected — a rejection is surfaced, never silent). */
  aiPendingProvenance: { prompt: string; outcome: string; brief: DesignBrief } | null
  setAIPendingProvenance: (pending: { prompt: string; outcome: string; brief: DesignBrief } | null) => void

  // lifecycle
  loadDesign: (d: DesignRecord) => void
  rename: (name: string) => void

  // history
  pushHistory: () => void
  undo: () => void
  redo: () => void

  // selection
  setSelection: (ids: string[]) => void
  selectToggle: (id: string) => void
  clearSelection: () => void

  // element ops — live (no history) vs committed (history)
  addElement: (el: AnyElement) => void
  updateElementsLive: (ids: string[], patch: Partial<Record<string, unknown>>) => void
  updateElements: (ids: string[], patch: Partial<Record<string, unknown>>) => void
  deleteSelection: () => void
  duplicateSelection: () => void
  copySelection: () => void
  cutSelection: () => void
  pasteClipboard: () => void
  pasteElements: (elements: AnyElement[]) => void
  hasInternalClipboard: () => boolean
  moveLayer: (id: string, dir: 'up' | 'down' | 'front' | 'back') => void
  reorderLayer: (dragId: string, targetIndex: number) => void
  setLock: (ids: string[], locked: boolean) => void
  setVisible: (ids: string[], visible: boolean) => void
  groupSelection: () => void
  ungroupSelection: () => void
  alignElements: (ids: string[], mode: 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom') => void
  distributeElements: (ids: string[], axis: 'x' | 'y') => void
  flipSelection: (axis: 'h' | 'v') => void

  // page ops
  addPage: () => void
  deletePage: (index: number) => void
  duplicatePage: (index: number) => void
  /** v0.19 (Wave 4): append fully-prepared pages (agentic plan apply).
   *  Coarse pages:replace sync — same event undo rides. */
  appendPages: (newPages: PageData[]) => void
  setCurrentPage: (index: number) => void
  setPageBackground: (bg: Background) => void
  applyTemplate: (t: TemplateDef) => void

  // zoom
  setZoom: (z: number) => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  fitToScreen: () => void
  /** workspace viewport size (set by CanvasStage for fit-to-screen) */
  viewport: { width: number; height: number }
  setViewport: (v: { width: number; height: number }) => void

  // canva-2026 chrome
  setEditingMode: (m: 'editing' | 'viewing') => void
  setPreviewOpen: (open: boolean) => void
  setPresentOpen: (open: boolean) => void
  setShowGrid: (on: boolean) => void
  setGridSize: (n: number) => void
  setSnapToGrid: (on: boolean) => void
  /** v0.18 (Wave 3): resize ONE page (per-page size override) */
  resizePage: (pageId: string, width: number, height: number) => void
  /** v0.18 (Wave 3): speaker notes for one page */
  setPageNotes: (pageId: string, notes: string) => void
  setTool: (t: 'select' | 'draw') => void
  setDrawColor: (c: string) => void
  setDrawSize: (n: number) => void
  setBrand: (b: BrandKit) => void
  resizeDesign: (width: number, height: number) => void

  // v0.4: magic translate — batch-update text elements across ALL pages
  translateTexts: (updates: { id: string; text: string }[]) => void

  // v0.5: magic layers — bulk element insertion + page replacement
  addElementsBulk: (els: AnyElement[]) => void
  replaceCurrentPage: (page: PageData) => void
  appendPage: (page: PageData) => void

  // v0.5: collaboration runtime state (not persisted — per-tab)
  collaborators: Collaborator[]
  collabStatus: CollabStatus
  setCollaborators: (list: Collaborator[]) => void
  setCollabStatus: (s: CollabStatus) => void
  /** apply a remote op (never emits, never pushes history) */
  applyRemoteOp: (event: DesignEventRow) => void

  // v0.10: offline merge bookkeeping
  /** server `updatedAt` our pages are based on (sent with every autosave so
   *  the server can merge instead of clobber when we were offline) */
  baseUpdatedAt: string | null
  setBaseUpdatedAt: (t: string | null) => void
  /** true when the editor opened with locally persisted offline work */
  offlineRestored: boolean
  /** collab ops queued but not yet accepted by the server (offline badge) */
  pendingOps: number

  // v0.5: comments mode
  commentsOpen: boolean
  toggleComments: () => void
  setCommentsOpen: (open: boolean) => void

  // v0.5: animations
  setElementAnimation: (ids: string[], animation: ElementAnimation | null) => void
  setPageTransition: (transition: PageTransition | null) => void
  magicAnimateCurrentPage: (speed?: 'slow' | 'medium' | 'fast') => void
  clearPageAnimations: () => void
  animateOpen: boolean
  toggleAnimate: () => void
  setAnimateOpen: (open: boolean) => void

  // panels & save
  setPanel: (p: PanelId) => void
  markSaving: () => void
  markSaved: () => void
  /**
   * v4 P0-1: explicit, consented promotion of a PRIVATE document to a
   * server row. Creates the row from the CURRENT editor state (every
   * local edit rides along), then swaps designId to the server id —
   * autosave/collab resume normally afterwards. Returns the new id, or
   * null when the server is unreachable (the doc stays private, edits
   * preserved — promotion can be retried).
   */
  promoteToServer: () => Promise<string | null>
}

const clone = <T,>(v: T): T => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)))

// ── v0.7 rendering performance: structural sharing ────────────
// Every mutation below builds NEW page/element objects and never mutates
// existing ones. Untouched pages and elements keep referential identity,
// so memoized canvas nodes skip re-rendering and undo/redo history can
// share structure (snapshots are plain references — no deep clones).

/** fresh page object with individually-cloned elements */
const clonePage = (p: PageData): PageData => ({ ...p, elements: p.elements.map((e) => clone(e)) })

/** new pages array where only `index` gets a fresh page object (safe for
 *  call sites that still mutate that page's element list in place) */
const editPage = (pages: PageData[], index: number): PageData[] =>
  pages.map((p, i) => (i === index ? clonePage(p) : p))

/** new array of pages where every page is a fresh copy */
const cloneAllPages = (pages: PageData[]): PageData[] => pages.map(clonePage)

const ZOOM_MIN = 0.05
const ZOOM_MAX = 8
const HISTORY_LIMIT = 60

export const useEditorStore = create<EditorState>((set, get) => ({
  designId: null,
  privateLocal: false,
  designName: 'Untitled design',
  width: 1080,
  height: 1080,
  pages: [{ id: uid('page'), background: { type: 'solid', color: '#FFFFFF' }, elements: [] }],
  currentPage: 0,
  selectedIds: [],
  zoom: 1,
  panel: null,
  past: [],
  future: [],
  dirty: false,
  savedAt: null,
  saving: false,
  version: 0,

  editingMode: 'editing',
  previewOpen: false,
  presentOpen: false,
  showGrid: false,
  gridSize: 40,
  snapToGrid: false,
  tool: 'select',
  drawColor: '#FFFFFF',
  drawSize: 6,
  brand: DEFAULT_BRAND,

  // v0.32 (Unified Canvix AI): the design's stored brief contract
  // (AI provenance). Hydrated from the design GET when the editor
  // opens; set when a DesignAgent run is applied. The chat agent's
  // requests carry it so refinement runs stay gated on it.
  aiBrief: null,
  aiPendingProvenance: null,

  // v0.5: collaboration runtime
  collaborators: [],
  collabStatus: 'offline',
  commentsOpen: false,
  animateOpen: false,
  baseUpdatedAt: null,
  offlineRestored: false,
  pendingOps: 0,

  showRulers: false,
  manualGuides: [],
  versions: [],
  cropTargetId: null,
  readOnly: false,

  loadDesign: (d) => {
    set({
      designId: d.id,
      // v4 P0-1: privacy follows the DOCUMENT. A hybrid-* id or an
      // explicitly flagged record is private no matter which inference
      // mode the generator UI happens to be in now.
      privateLocal: d.privateLocal === true || d.id.startsWith('hybrid-'),
      designName: d.name,
      width: d.width,
      height: d.height,
      pages: d.pages.length ? d.pages : [{ id: uid('page'), background: { type: 'solid', color: '#FFFFFF' }, elements: [] }],
      currentPage: 0,
      selectedIds: [],
      zoom: 1,
      past: [],
      future: [],
      dirty: false,
      savedAt: Date.now(),
      saving: false,
      previewOpen: false,
      tool: 'select',
      cropTargetId: null,
      readOnly: d.readOnly === true,
      baseUpdatedAt: d.updatedAt ?? null,
      offlineRestored: false,
      // v0.32: the stored brief contract rides the load — null for
      // designs without AI provenance (behaviour unchanged).
      // v0.32.1: hydrate from the PAYLOAD's brief (the GET returns
      // {prompt?, brief, verified…} — the old code stored the whole
      // payload as the brief, silently breaking reload continuation)
      aiBrief: d.aiProvenance?.brief ?? null,
      aiPendingProvenance: null,
    })
    // v4 P0-1: PRIVATE documents mirror to IndexedDB at OPEN time —
    // a refresh before the first edit must also recover (the dirty-
    // triggered mirror only fires after a mutation).
    if ((d.privateLocal === true || d.id.startsWith('hybrid-')) && typeof indexedDB !== 'undefined') {
      const st = get()
      void import('@/lib/collab/offline-store').then(({ putDoc }) =>
        putDoc({
          designId: st.designId!,
          name: st.designName,
          width: st.width,
          height: st.height,
          pages: st.pages,
          baseUpdatedAt: st.baseUpdatedAt,
          seq: 0,
          savedAt: Date.now(),
        }),
      ).catch(() => undefined)
    }
    // v0.10: seed the collab replay cursor from the server's current seq —
    // our freshly loaded document already contains every persisted edit,
    // so replaying older log events is pure staleness (the _m gates would
    // skip them anyway; the cursor avoids the wasted bandwidth).
    try {
      const seq = (d as { seq?: unknown }).seq
      if (typeof seq === 'number' && seq >= 0) {
        localStorage.setItem(`canvix-seq-${d.id}`, String(Math.floor(seq)))
      }
    } catch {
      /* storage unavailable — since=0 replay is gate-protected */
    }
    // v0.10: offline restore — if this browser holds unsynced work for this
    // design (persisted while offline), it wins over the server copy and its
    // op queue replays on reconnect. Fire-and-forget: the editor renders the
    // server copy immediately and swaps when the local state is newer.
    if (!d.readOnly && typeof indexedDB !== 'undefined') {
      void (async () => {
        const { getDoc, getQueue, decideRestore, purge } = await import('@/lib/collab/offline-store')
        const [doc, queue] = await Promise.all([getDoc(d.id), getQueue(d.id)])
        const decision = decideRestore(doc, d.updatedAt, queue.length)
        if (!decision.restore) {
          // server copy is authoritative — drop the stale local mirror
          // (queue empty by the decision rule; nothing unsynced to keep)
          if (doc || queue.length) void purge(d.id)
          return
        }
        if (doc && Array.isArray(doc.pages) && doc.pages.length) {
          const s = get()
          if (s.designId !== d.id) return // user moved on
          set({
            designName: doc.name || s.designName,
            width: doc.width || s.width,
            height: doc.height || s.height,
            pages: doc.pages,
            past: [],
            future: [],
            selectedIds: [],
            dirty: true,
            baseUpdatedAt: doc.baseUpdatedAt ?? s.baseUpdatedAt,
            offlineRestored: true,
          })
          try {
            localStorage.setItem(`canvix-seq-${d.id}`, String(doc.seq || 0))
          } catch {
            /* keep the seeded cursor */
          }
        }
      })()
    }
    // v0.4: load server-side versions (Postgres); local list is the offline fallback
    const local = loadVersions(d.id)
    set({ versions: local })
    fetch(`/api/designs/${d.id}/versions`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: unknown) => {
        if (Array.isArray(list) && list.length) {
          set({
            versions: list.map((v: Record<string, unknown>) => ({
              id: String(v.id),
              label: String(v.label ?? 'Version'),
              at: Date.parse(String(v.createdAt ?? '')) || Date.now(),
              name: String(v.name ?? d.name),
              width: Number(v.width) || d.width,
              height: Number(v.height) || d.height,
              pages: (v.pages ?? []) as PageData[],
            })),
          })
        }
      })
      .catch(() => { /* offline — keep local list */ })
  },

  rename: (name) => {
    set({ designName: name, dirty: true })
    emit({ kind: 'design:rename', name: name.slice(0, 80) })
  },

  // v0.32: set/clear the design's stored brief contract. DesignAgent
  // Apply sets it right after appending the pages (and persists it
  // via /ai-provenance); loadDesign hydrates it from the design GET
  // on open.
  setAIBrief: (brief) => set({ aiBrief: brief }),

  // v0.32.1: queue the contract for the next design save (Apply) /
  // clear it once the save answered (stored or rejected)
  setAIPendingProvenance: (pending) => set({ aiPendingProvenance: pending }),

  pushHistory: () => {
    // v0.7: snapshots share structure — pages are never mutated in place,
    // so storing the reference is safe and keeps history O(1) per push.
    const { pages, currentPage, past } = get()
    set({
      past: [...past.slice(-HISTORY_LIMIT + 1), { pages, currentPage }],
      future: [],
      dirty: true,
      version: get().version + 1,
    })
  },

  undo: () => {
    const { past, future, pages, currentPage, version } = get()
    if (!past.length) return
    const prev = past[past.length - 1]
    set({
      pages: prev.pages,
      currentPage: Math.min(prev.currentPage, prev.pages.length - 1),
      past: past.slice(0, -1),
      future: [...future, { pages, currentPage }],
      selectedIds: [],
      dirty: true,
      version: version + 1,
    })
    // undo restores snapshots — op-level undo replay is out of scope (see
    // COLLABORATION-ARCHITECTURE.md §7), so sync coarse. v0.10: the broadcast
    // copy is stamped fresh (deterministic winner vs concurrent edits); the
    // local set keeps the snapshot reference for O(1) structural sharing.
    emit({ kind: 'pages:replace', pages: stampPages(prev.pages, nowHlc()), width: get().width, height: get().height })
  },

  redo: () => {
    const { past, future, pages, currentPage, version } = get()
    if (!future.length) return
    const next = future[future.length - 1]
    set({
      pages: next.pages,
      currentPage: Math.min(next.currentPage, next.pages.length - 1),
      future: future.slice(0, -1),
      past: [...past, { pages, currentPage }],
      selectedIds: [],
      dirty: true,
      version: version + 1,
    })
    emit({ kind: 'pages:replace', pages: stampPages(next.pages, nowHlc()), width: get().width, height: get().height })
  },

  setSelection: (ids) => set({ selectedIds: ids }),
  selectToggle: (id) => {
    const { selectedIds } = get()
    set({
      selectedIds: selectedIds.includes(id) ? selectedIds.filter((i) => i !== id) : [...selectedIds, id],
    })
  },
  clearSelection: () => set({ selectedIds: [] }),

  addElement: (el) => {
    get().pushHistory()
    const { pages, currentPage } = get()
    const next = editPage(pages, currentPage)
    const stamped = { ...el, _m: nowHlc() } as AnyElement
    next[currentPage].elements.push(stamped)
    set({ pages: next, selectedIds: [stamped.id], dirty: true, version: get().version + 1 })
    emit({ kind: 'element:add', pageId: next[currentPage].id, element: stamped })
  },

  updateElementsLive: (ids, patch) => {
    // v0.7 hot path (typing, slider drags, remote/MCP live edits):
    // pure immutable update — only the patched elements get new identities,
    // every other page/element keeps its reference so memoized nodes skip.
    // v0.10: the patch carries an HLC stamp (_m) — it lands on the element
    // locally AND rides the broadcast, so replicas gate stale replays by it.
    const { pages, currentPage, version } = get()
    const stampedPatch = { ...patch, _m: nowHlc() } as Partial<Record<string, unknown>>
    const idSet = ids.length > 4 ? new Set(ids) : null
    const hit = idSet ? (id: string) => idSet.has(id) : (id: string) => ids.includes(id)
    const next = pages.map((p, i) =>
      i !== currentPage
        ? p
        : {
            ...p,
            elements: p.elements.map((e) => (hit(e.id) ? ({ ...e, ...stampedPatch } as AnyElement) : e)),
          }
    )
    set({ pages: next, version: version + 1, dirty: true })
    emit({ kind: 'elements:update', pageId: next[currentPage].id, ids: [...ids], patch: stampedPatch })
  },

  updateElements: (ids, patch) => {
    get().pushHistory()
    get().updateElementsLive(ids, patch)
  },

  deleteSelection: () => {
    const { selectedIds } = get()
    if (!selectedIds.length) return
    get().pushHistory()
    const { pages, currentPage } = get()
    const next = editPage(pages, currentPage)
    next[currentPage].elements = next[currentPage].elements.filter((e) => !selectedIds.includes(e.id))
    // v0.10: tombstone the deletion so it merges deterministically against
    // concurrent edits of the same elements (delete wins while it is the
    // newer write; a later re-add clears it).
    const h = nowHlc()
    const tombs: Record<string, string> = {}
    for (const id of selectedIds) tombs[id] = h
    next[currentPage] = { ...next[currentPage], tombstones: { ...(next[currentPage].tombstones ?? {}), ...tombs } }
    set({ pages: next, selectedIds: [], dirty: true, version: get().version + 1 })
    emit({ kind: 'element:delete', pageId: next[currentPage].id, ids: [...selectedIds] })
  },

  duplicateSelection: () => {
    const { selectedIds, pages, currentPage } = get()
    if (!selectedIds.length) return
    get().pushHistory()
    const page = pages[currentPage]
    const clones = page.elements
      .filter((e) => selectedIds.includes(e.id))
      .map((e) => ({ ...clone(e), id: uid(e.type), x: e.x + 32, y: e.y + 32, _m: nowHlc() }) as AnyElement)
    const next = editPage(pages, currentPage)
    next[currentPage].elements = [...next[currentPage].elements, ...clones]
    set({ pages: next, selectedIds: clones.map((c) => c.id), dirty: true, version: get().version + 1 })
    emit({ kind: 'elements:add', pageId: next[currentPage].id, elements: clones })
  },

  copySelection: () => {
    const { selectedIds, pages, currentPage } = get()
    clipboard = clone(pages[currentPage].elements.filter((e) => selectedIds.includes(e.id)))
    // v0.14 (D2): mirror to the SYSTEM clipboard (custom MIME + text
    // fallback) so another tab — or another Canvix window — can paste.
    // Best-effort: no permissions → internal clipboard still works.
    if (clipboard.length && typeof navigator !== 'undefined') {
      void import('@/lib/clipboard/system-clipboard').then((m) =>
        m.copySelectionToSystem(clipboard),
      ).catch(() => { /* internal clipboard still covers same-tab */ })
    }
  },

  cutSelection: () => {
    const { selectedIds, pages, currentPage } = get()
    if (!selectedIds.length) return
    clipboard = clone(pages[currentPage].elements.filter((e) => selectedIds.includes(e.id)))
    // v0.14 (D2): cut mirrors to the system clipboard too
    if (typeof navigator !== 'undefined') {
      void import('@/lib/clipboard/system-clipboard').then((m) =>
        m.copySelectionToSystem(clipboard),
      ).catch(() => { /* internal clipboard still covers same-tab */ })
    }
    get().deleteSelection()
  },

  pasteClipboard: () => {
    if (!clipboard.length) return
    get().pasteElements(clipboard)
  },

  // v0.14 (D2): the single insertion path for pasted elements —
  // internal clipboard, system-clipboard envelope, whatever. Ids are
  // ALWAYS remapped (a paste never reuses an existing element id) and
  // the paste offset keeps stacks visually separated.
  pasteElements: (elements: AnyElement[]) => {
    if (!elements.length) return
    get().pushHistory()
    const clones = elements.map((e) => ({ ...clone(e), id: uid(e.type), x: e.x + 32, y: e.y + 32, _m: nowHlc() }) as AnyElement)
    const { pages, currentPage } = get()
    const next = editPage(pages, currentPage)
    next[currentPage].elements = [...next[currentPage].elements, ...clones]
    set({ pages: next, selectedIds: clones.map((c) => c.id), dirty: true, version: get().version + 1 })
    emit({ kind: 'elements:add', pageId: next[currentPage].id, elements: clones })
  },

  // v0.14 (D2): does the internal (same-tab) clipboard hold anything?
  // The paste handler prefers system-clipboard content; this decides
  // the internal fallback.
  hasInternalClipboard: () => clipboard.length > 0,

  moveLayer: (id, dir) => {
    get().pushHistory()
    const { pages, currentPage } = get()
    const next = editPage(pages, currentPage)
    const els = next[currentPage].elements
    const i = els.findIndex((e) => e.id === id)
    if (i === -1) return
    let j = i
    if (dir === 'up') j = Math.min(els.length - 1, i + 1)
    if (dir === 'down') j = Math.max(0, i - 1)
    if (dir === 'front') j = els.length - 1
    if (dir === 'back') j = 0
    els.splice(j, 0, ...els.splice(i, 1))
    set({ pages: next })
    emit({ kind: 'elements:reorder', pageId: next[currentPage].id, orderedIds: els.map((e) => e.id) })
  },

  reorderLayer: (dragId, targetIndex) => {
    const { pages, currentPage } = get()
    const els = pages[currentPage].elements
    const i = els.findIndex((e) => e.id === dragId)
    if (i === -1) return
    if (i === targetIndex) return
    get().pushHistory()
    const next = editPage(pages, currentPage)
    const arr = next[currentPage].elements
    arr.splice(targetIndex, 0, ...arr.splice(i, 1))
    set({ pages: next })
    emit({ kind: 'elements:reorder', pageId: next[currentPage].id, orderedIds: arr.map((e) => e.id) })
  },

  setLock: (ids, locked) => get().updateElements(ids, { locked }),
  setVisible: (ids, visible) => get().updateElements(ids, { visible }),

  groupSelection: () => {
    const { selectedIds, pages, currentPage } = get()
    const page = pages[currentPage]
    const children = page.elements.filter((e) => selectedIds.includes(e.id) && !e.locked)
    if (children.length < 2) return
    get().pushHistory()
    const group = createGroupElement(children)
    const next = editPage(pages, currentPage)
    next[currentPage].elements = [...next[currentPage].elements.filter((e) => !selectedIds.includes(e.id)), group]
    set({ pages: next, selectedIds: [group.id], dirty: true, version: get().version + 1 })
    // v0.10: structural page change — broadcast a fully stamped copy
    emit({ kind: 'page:replace', pageId: next[currentPage].id, page: stampPage(next[currentPage], nowHlc()) })
  },

  ungroupSelection: () => {
    const { selectedIds, pages, currentPage } = get()
    const page = pages[currentPage]
    const groups = page.elements.filter((e) => selectedIds.includes(e.id) && e.type === 'group')
    if (!groups.length) return
    get().pushHistory()
    const next = editPage(pages, currentPage)
    let released: string[] = []
    for (const g of groups) {
      if (g.type !== 'group') continue
      next[currentPage].elements = next[currentPage].elements.filter((e) => e.id !== g.id)
      // v0.3.1: children live in the group's local (unrotated) space — when the
      // group has a rotation, orbit each child around the group origin and pass
      // the rotation on, so nothing jumps on ungroup.
      const rad = ((g.rotation || 0) * Math.PI) / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      const releasedEls = g.children.map((c) => {
        if (!rad) return { ...clone(c) }
        const cx = c.x + c.width / 2 - g.x
        const cy = c.y + c.height / 2 - g.y
        const nx = g.x + cx * cos - cy * sin - c.width / 2
        const ny = g.y + cx * sin + cy * cos - c.height / 2
        return {
          ...clone(c),
          x: Math.round(nx),
          y: Math.round(ny),
          rotation: (c.rotation + (g.rotation || 0)) % 360,
        }
      })
      next[currentPage].elements.push(...releasedEls)
      released = [...released, ...releasedEls.map((c) => c.id)]
    }
    set({ pages: next, selectedIds: released, dirty: true, version: get().version + 1 })
    emit({ kind: 'page:replace', pageId: next[currentPage].id, page: stampPage(next[currentPage], nowHlc()) })
  },

  alignElements: (ids, mode) => {
    if (!ids.length) return
    get().pushHistory()
    const { pages, currentPage, width, height, version } = get()
    const h = nowHlc()
    const next = pages.map((p, i) =>
      i !== currentPage
        ? p
        : {
            ...p,
            elements: p.elements.map((el) => {
              if (!ids.includes(el.id)) return el
              // v0.10: only the ALIGNED elements get a fresh stamp — untouched
              // elements keep theirs so concurrent remote edits still win
              const touched = (() => {
                switch (mode) {
                  case 'left': return { x: 0 }
                  case 'cx': return { x: Math.round((width - el.width) / 2) }
                  case 'right': return { x: width - el.width }
                  case 'top': return { y: 0 }
                  case 'cy': return { y: Math.round((height - el.height) / 2) }
                  case 'bottom': return { y: height - el.height }
                }
              })()
              return { ...el, ...touched, _m: h } as AnyElement
            }),
          }
    )
    set({ pages: next, dirty: true, version: version + 1 })
    emit({ kind: 'page:replace', pageId: next[currentPage].id, page: next[currentPage] })
  },

  // v0.14 (D3): even distribution — Canva/Figma "spacing". Equal gaps
  // between element edges, extremes stay fixed; ONE history entry and
  // one collab page:replace (the assistant path used to do N separate
  // updateElements calls = N undo steps — this is the house pattern).
  distributeElements: (ids, axis) => {
    if (ids.length < 3) return
    get().pushHistory()
    const { pages, currentPage, version } = get()
    const h = nowHlc()
    const next = pages.map((p, i) =>
      i !== currentPage
        ? p
        : {
            ...p,
            elements: (() => {
              const targets = p.elements.filter((el) => ids.includes(el.id))
              if (targets.length < 3) return p.elements
              const positions = distributeEvenly(targets, axis)
              const byId = new Map(targets.map((el, idx) => [el.id, positions[idx]]))
              return p.elements.map((el) => {
                const pos = byId.get(el.id)
                // v0.10: only the DISTRIBUTED elements get a fresh stamp —
                // untouched elements keep theirs so concurrent remote edits win
                return pos ? ({ ...el, ...pos, _m: h } as AnyElement) : el
              })
            })(),
          }
    )
    set({ pages: next, dirty: true, version: version + 1 })
    emit({ kind: 'page:replace', pageId: next[currentPage].id, page: next[currentPage] })
  },

  flipSelection: (axis) => {
    const { selectedIds, pages, currentPage, version } = get()
    if (!selectedIds.length) return
    get().pushHistory()
    const h = nowHlc()
    const next = pages.map((p, i) =>
      i !== currentPage
        ? p
        : {
            ...p,
            elements: p.elements.map((el) => {
              if (!selectedIds.includes(el.id)) return el
              if (el.type === 'image') return { ...el, flipH: axis === 'h' ? !el.flipH : el.flipH, flipV: axis === 'v' ? !el.flipV : el.flipV, _m: h } as AnyElement
              // shapes/text: mirror via negative scale is not in the model; rotate 180 for symmetric flip feel
              return { ...el, rotation: (el.rotation + (axis === 'h' ? 0 : 180)) % 360, _m: h } as AnyElement
            }),
          }
    )
    set({ pages: next, dirty: true, version: version + 1 })
    emit({ kind: 'page:replace', pageId: next[currentPage].id, page: next[currentPage] })
  },

  addPage: () => {
    get().pushHistory()
    const { pages } = get()
    const page: PageData = { id: uid('page'), background: { type: 'solid', color: '#FFFFFF' }, elements: [] }
    set({ pages: [...pages, page] })
    emit({ kind: 'page:add', page })
  },

  appendPages: (newPages) => {
    if (!Array.isArray(newPages) || !newPages.length) return
    get().pushHistory()
    const { pages } = get()
    const stamped = stampPages(newPages, nowHlc())
    const next = [...pages, ...stamped]
    set({ pages: next, currentPage: pages.length, selectedIds: [] })
    emit({ kind: 'pages:replace', pages: next, width: get().width, height: get().height })
  },

  deletePage: (index) => {
    const { pages } = get()
    if (pages.length <= 1) return
    get().autoVersion('page delete')
    get().pushHistory()
    const removedId = pages[index].id
    const next = [...pages]
    next.splice(index, 1)
    set({ pages: next, currentPage: Math.min(index, next.length - 1), selectedIds: [] })
    emit({ kind: 'page:delete', pageId: removedId })
  },

  duplicatePage: (index) => {
    get().pushHistory()
    const { pages } = get()
    const next = [...pages]
    const copy = clonePage(pages[index])
    copy.id = uid('page')
    copy.elements = copy.elements.map((e) => ({ ...e, id: uid(e.type) }))
    next.splice(index + 1, 0, copy)
    set({ pages: next, currentPage: index + 1, selectedIds: [] })
    emit({ kind: 'page:add', page: copy, afterId: next[index].id })
  },

  setCurrentPage: (index) => set({ currentPage: index, selectedIds: [] }),

  setPageBackground: (bg) => {
    get().pushHistory()
    const { pages, currentPage, version } = get()
    const h = nowHlc()
    const next = pages.map((p, i) => (i !== currentPage ? p : { ...p, background: bg, _pm: h }))
    set({ pages: next, dirty: true, version: version + 1 })
    emit({ kind: 'page:background', pageId: next[currentPage].id, background: bg })
  },

  applyTemplate: (t) => {
    get().autoVersion('template apply')
    get().pushHistory()
    const pages = clone(t.pages.map((p) => ({ ...p, id: uid('page') })))
    set({
      pages,
      width: t.width,
      height: t.height,
      currentPage: 0,
      selectedIds: [],
      dirty: true,
      version: get().version + 1,
    })
    emit({ kind: 'pages:replace', pages: stampPages(pages, nowHlc()), width: t.width, height: t.height })
  },

  setZoom: (z) => set({ zoom: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) }),
  zoomIn: () => set({ zoom: Math.min(ZOOM_MAX, get().zoom * 1.2) }),
  zoomOut: () => set({ zoom: Math.max(ZOOM_MIN, get().zoom / 1.2) }),
  resetZoom: () => set({ zoom: 1 }),
  fitToScreen: () => {
    const { width, height, viewport } = get()
    if (!viewport.width || !viewport.height) { set({ zoom: 1 }); return }
    const z = Math.min((viewport.width - 96) / width, (viewport.height - 96) / height)
    set({ zoom: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) })
  },
  viewport: { width: 0, height: 0 },
  setViewport: (v) => set({ viewport: v }),

  setEditingMode: (m) => set({ editingMode: m }),
  setPreviewOpen: (open) => set({ previewOpen: open }),
  setPresentOpen: (open) => set({ presentOpen: open }),
  setShowGrid: (on) => set({ showGrid: on }),
  setGridSize: (n) => set({ gridSize: Math.min(160, Math.max(8, Math.round(n))) }),
  setSnapToGrid: (on) => set({ snapToGrid: on }),

  // v0.18 (Wave 3): per-page size — history-stamped like every other page op.
  // Values are clamped by pageSize() on read; here we just round + store.
  resizePage: (pageId, width, height) => {
    get().pushHistory()
    const { pages, version } = get()
    const h = nowHlc()
    const next = pages.map((p) => (p.id !== pageId ? p : { ...p, width: Math.round(width), height: Math.round(height), _pm: h }))
    set({ pages: next, dirty: true, version: version + 1 })
    const replaced = next.find((p) => p.id === pageId)
    if (replaced) emit({ kind: 'page:replace', pageId, page: replaced })
  },

  // v0.18 (Wave 3): speaker notes — debounced by the caller (typing);
  // history only once per editing session (the notes panel commits on blur).
  setPageNotes: (pageId, notes) => {
    const { pages, version } = get()
    const h = nowHlc()
    const next = pages.map((p) => (p.id !== pageId ? p : { ...p, notes, _pm: h }))
    set({ pages: next, dirty: true, version: version + 1 })
    const replaced = next.find((p) => p.id === pageId)
    if (replaced) emit({ kind: 'page:replace', pageId, page: replaced })
  },
  // v0.11.6 (F3): activating a tool also leaves read-only viewing — the
  // Tools-panel toggle used to show "Draw" pressed while the canvas stayed
  // read-only, because editingMode and tool were set from separate controls
  // that never reconciled. One store write now covers both.
  setTool: (t) => set({ tool: t, selectedIds: [], editingMode: 'editing' }),
  setDrawColor: (c) => set({ drawColor: c }),
  setDrawSize: (n) => set({ drawSize: Math.min(64, Math.max(1, n)) }),
  setBrand: (b) => set({ brand: b }),

  // ── v0.3.1: rulers & manual guides (per-page since v0.3.2) ─
  toggleRulers: () => set({ showRulers: !get().showRulers }),
  addManualGuide: (axis, position) => {
    const id = uid('guide')
    const pageId = get().pages[get().currentPage]?.id ?? ''
    set({ manualGuides: [...get().manualGuides, { id, axis, position: Math.round(position), pageId }] })
    return id
  },
  moveManualGuide: (id, position) => {
    set({
      manualGuides: get().manualGuides.map((g) => (g.id === id ? { ...g, position: Math.round(position) } : g)),
    })
  },
  removeManualGuide: (id) => set({ manualGuides: get().manualGuides.filter((g) => g.id !== id) }),
  clearManualGuides: () => {
    // clears only the current page's guides
    const pageId = get().pages[get().currentPage]?.id ?? ''
    set({ manualGuides: get().manualGuides.filter((g) => g.pageId !== pageId) })
  },

  // ── version history (server-backed; localStorage fallback) ─
  saveVersion: (label) => {
    const { designId, designName, width, height, pages, versions } = get()
    if (!designId) return
    const v: DesignVersion = {
      id: uid('ver'),
      label: label?.trim() || `Version ${versions.length + 1}`,
      at: Date.now(),
      name: designName,
      width,
      height,
      pages, // v0.7: immutable snapshot — reference shares structure, no deep clone
    }
    const next = [v, ...versions].slice(0, 30) // keep the 30 most recent
    set({ versions: next })
    persistVersions(designId, next)
    // server snapshot (best-effort; replaces the optimistic entry on success)
    fetch(`/api/designs/${designId}/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: v.label, name: designName, width, height, pages }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((saved: { id?: string } | null) => {
        if (!saved?.id) return
        set({ versions: [{ ...v, id: saved.id }, ...get().versions.filter((x) => x.id !== v.id)].slice(0, 30) })
        persistVersions(designId, get().versions)
      })
      .catch(() => { /* offline — local entry already stored */ })
  },
  /** v0.24 (D5): auto-snapshot before a destructive op. Same shape as
   *  saveVersion but: (a) the label names the incoming operation, (b)
   *  the snapshot is flagged `auto`, and (c) when the 30-slot list is
   *  full an OLD AUTO is evicted first — a manual snapshot is never
   *  dropped to make room for one. No network hop: these fire on
   *  hot paths (the op itself already saves), so the optimistic local
   *  entry is the record; restore works from it exactly like a manual
   *  snapshot. */
  autoVersion: (reason) => {
    const { designId, designName, width, height, pages, versions } = get()
    if (!designId) return
    // throttle: a repeated op of the same kind within 60 s refreshes
    // nothing — one protective snapshot is enough, and a user clicking
    // through five template previews must not evict five slots.
    const [head] = versions
    if (head?.auto && head.label === `Auto — before ${reason}` && Date.now() - head.at < 60_000) return
    const v: DesignVersion = {
      id: uid('ver'),
      label: `Auto — before ${reason}`,
      at: Date.now(),
      name: designName,
      width,
      height,
      pages, // immutable snapshot — reference shares structure, no deep clone
      auto: true,
    }
    let next = [v, ...versions]
    if (next.length > 30) {
      // preferential prune: drop the OLDEST auto (scanning from the
      // tail — the list is newest-first, and index 0 is the snapshot
      // we just made); if there is none, fall back to the plain
      // 30-most-recent cut (all-manual list, original behavior)
      const victim = findIndexRight(next.slice(1), (x) => x.auto === true)
      next = victim === -1 ? next.slice(0, 30) : next.filter((_, i) => i !== victim + 1)
    }
    set({ versions: next })
    persistVersions(designId, next)
  },
  restoreVersion: (id) => {
    const v = get().versions.find((x) => x.id === id)
    if (!v) return
    get().pushHistory()
    set({
      pages: cloneAllPages(v.pages), // detach from the stored version snapshot
      width: v.width,
      height: v.height,
      designName: v.name,
      currentPage: 0,
      selectedIds: [],
      dirty: true,
    })
    emit({ kind: 'pages:replace', pages: stampPages(v.pages, nowHlc()), width: v.width, height: v.height })
  },
  deleteVersion: (id) => {
    const { designId, versions } = get()
    const next = versions.filter((v) => v.id !== id)
    set({ versions: next })
    if (designId) persistVersions(designId, next)
    // server snapshots have cuid ids; local ones use the ver_ prefix
    if (!id.startsWith('ver_')) {
      fetch(`/api/versions/${id}`, { method: 'DELETE' }).catch(() => {})
    }
  },

  // v0.3.1: image crop dialog
  openCrop: (id) => set({ cropTargetId: id }),
  closeCrop: () => set({ cropTargetId: null }),

  resizeDesign: (width, height) => {
    get().autoVersion('Magic Resize')
    get().pushHistory()
    const { pages, width: oldW, height: oldH } = get()
    // v0.4 magic resize: smart re-layout — elements scale & keep their relative
    // position instead of all being dumped in the centre
    const next = magicRelayoutPages(cloneAllPages(pages), oldW, oldH, width, height)
    set({ width, height, pages: next, selectedIds: [], zoom: 1, dirty: true, version: get().version + 1 })
    emit({ kind: 'pages:replace', pages: stampPages(next, nowHlc()), width, height })
  },

  // ── v0.4: magic translate ────────────────────────────
  translateTexts: (updates) => {
    if (!updates.length) return
    get().autoVersion('Translate')
    get().pushHistory()
    const { pages, version } = get()
    const map = new Map(updates.map((u) => [u.id, u.text]))
    const h = nowHlc()
    const applyTexts = (els: AnyElement[]): AnyElement[] =>
      els.map((el) => {
        if (el.type === 'group') return { ...el, children: applyTexts(el.children) }
        return map.has(el.id) ? ({ ...el, text: map.get(el.id)!, _m: h } as AnyElement) : el
      })
    const next = pages.map((p) => ({ ...p, elements: applyTexts(p.elements) }))
    set({ pages: next, version: version + 1, dirty: true })
    emit({ kind: 'pages:replace', pages: next })
  },

  // ── v0.5: magic layers insertion ────────────────────
  addElementsBulk: (els) => {
    if (!els.length) return
    get().pushHistory()
    const { pages, currentPage } = get()
    const next = editPage(pages, currentPage)
    const stamped = els.map((e) => ({ ...clone(e), _m: nowHlc() }) as AnyElement)
    next[currentPage].elements = [...next[currentPage].elements, ...stamped]
    set({ pages: next, selectedIds: stamped.map((e) => e.id), dirty: true, version: get().version + 1 })
    emit({ kind: 'elements:add', pageId: next[currentPage].id, elements: stamped })
  },
  replaceCurrentPage: (page) => {
    get().autoVersion('Magic Layers')
    get().pushHistory()
    const { pages, currentPage } = get()
    const next = [...pages]
    next[currentPage] = clonePage(page)
    set({ pages: next, selectedIds: [], dirty: true, version: get().version + 1 })
    emit({ kind: 'page:replace', pageId: page.id, page: stampPage(clonePage(page), nowHlc()) })
  },
  appendPage: (page) => {
    get().pushHistory()
    const { pages } = get()
    set({ pages: [...pages, clonePage(page)], currentPage: pages.length, selectedIds: [] })
    emit({ kind: 'page:add', page })
  },

  setPanel: (p) => set({ panel: get().panel === p ? null : p }),

  // ── v0.5: comments mode ─────────────────
  toggleComments: () => set({ commentsOpen: !get().commentsOpen, panel: null }),
  setCommentsOpen: (open) => set({ commentsOpen: open }),

  // ── v0.5: animations ─────────────────
  toggleAnimate: () => set({ animateOpen: !get().animateOpen }),
  setAnimateOpen: (open) => set({ animateOpen: open }),
  setElementAnimation: (ids, animation) => {
    if (!ids.length) return
    get().pushHistory()
    const { pages, currentPage, version } = get()
    const h = nowHlc()
    const next = pages.map((p, i) =>
      i !== currentPage
        ? p
        : {
            ...p,
            elements: p.elements.map((e) =>
              ids.includes(e.id) ? ({ ...e, animation: animation ?? undefined, _m: h } as AnyElement) : e
            ),
          }
    )
    set({ pages: next, dirty: true, version: version + 1 })
    emit({
      kind: 'page:replace',
      pageId: next[currentPage].id,
      page: next[currentPage],
    })
  },
  setPageTransition: (transition) => {
    get().pushHistory()
    const { pages, currentPage, version } = get()
    const h = nowHlc()
    const next = pages.map((p, i) => (i !== currentPage ? p : { ...p, transition: transition ?? undefined, _pm: h }))
    set({ pages: next, dirty: true, version: version + 1 })
    emit({ kind: 'page:replace', pageId: next[currentPage].id, page: next[currentPage] })
  },
  magicAnimateCurrentPage: (speed = 'medium') => {
    get().pushHistory()
    const { pages, currentPage, height, version } = get()
    const next = pages.map((p, i) => (i !== currentPage ? p : magicAnimatePage(p, height, speed)))
    const animated = next[currentPage]
    set({ pages: next, dirty: true, version: version + 1 })
    emit({ kind: 'page:replace', pageId: animated.id, page: stampPage(animated, nowHlc()) })
  },
  clearPageAnimations: () => {
    get().pushHistory()
    const { pages, currentPage, version } = get()
    const next = pages.map((p, i) => (i !== currentPage ? p : clearPageAnimations(p)))
    const cleared = next[currentPage]
    set({ pages: next, dirty: true, version: version + 1 })
    emit({ kind: 'page:replace', pageId: cleared.id, page: stampPage(cleared, nowHlc()) })
  },

  // ── v0.5: collaboration runtime state ─────────
  setCollaborators: (list) => set({ collaborators: list }),
  setCollabStatus: (s) => set({ collabStatus: s }),
  setBaseUpdatedAt: (t) => set({ baseUpdatedAt: t }),
  applyRemoteOp: (event) => {
    const payload = event.payload as Record<string, unknown> | null
    if (!payload) return
    const { pages, version } = get()

    // v0.10: absorb the event's HLC into the local clock (causality moves
    // forward), then read it as this event's write-stamp.
    const evHlc = eventHlc(event)
    if (evHlc) getClock().observe(evHlc)

    const findPage = (pageId: unknown): number => pages.findIndex((p) => p.id === pageId)

    // v0.7: immutable update — only the touched page gets a new object;
    // untouched pages/elements keep identity so memoized nodes skip re-render.
    const mapPage = (pageId: unknown, fn: (page: PageData) => PageData): PageData[] => {
      const i = findPage(pageId)
      if (i < 0) return pages
      return pages.map((p, k) => (k === i ? fn(p) : p))
    }

    let next = pages

    switch (event.kind) {
      case 'elements:update': {
        const ids = (payload.ids as string[]) ?? []
        const patch = (payload.patch as Record<string, unknown>) ?? {}
        // v0.10 LWW gate: the write-stamp travels in the patch (_m) or, for
        // server-stamped legacy events, at the payload root (_h). Apply only
        // to elements whose current stamp is strictly older. No stamp at all
        // = pre-v0.10 event → legacy passthrough (today's behaviour).
        const stamp = (typeof patch._m === 'string' && patch._m) || evHlc
        const gate = (el: AnyElement): boolean => !stamp || !el._m || stamp > el._m
        next = mapPage(payload.pageId, (page) => ({
          ...page,
          elements: page.elements.map((e) =>
            ids.includes(e.id) && gate(e) ? ({ ...e, ...patch, ...(stamp ? { _m: stamp } : {}) } as AnyElement) : e,
          ),
        }))
        break
      }
      case 'element:add': {
        const el = payload.element as AnyElement | undefined
        if (el?.id) {
          const stampedEl = { ...el, _m: el._m ?? evHlc } as AnyElement
          next = mapPage(payload.pageId, (page) => {
            const existing = page.elements.find((e) => e.id === el.id)
            if (!existing) {
              // re-add clears any tombstone that is older than this write
              const tombs = { ...(page.tombstones ?? {}) }
              let mutated = false
              for (const [id, h] of Object.entries(tombs)) {
                if (id === el.id && (!stampedEl._m || stampedEl._m > h)) {
                  delete tombs[id]
                  mutated = true
                }
              }
              return {
                ...page,
                elements: [...page.elements, clone(stampedEl)],
                ...(mutated ? { tombstones: tombs } : {}),
              }
            }
            // exists: a newer re-add replaces it; an older one is stale
            if (stampedEl._m && existing._m && stampedEl._m <= existing._m) return page
            return {
              ...page,
              elements: page.elements.map((e) => (e.id === el.id ? clone(stampedEl) : e)),
            }
          })
        }
        break
      }
      case 'elements:add': {
        const els = (payload.elements as AnyElement[]) ?? []
        if (els.length) {
          next = mapPage(payload.pageId, (page) => {
            const known = new Map(page.elements.map((e) => [e.id, e]))
            const tombs = { ...(page.tombstones ?? {}) }
            let tombsChanged = false
            const additions: AnyElement[] = []
            const replacements = new Map<string, AnyElement>()
            for (const raw of els) {
              if (!raw?.id) continue
              const el = { ...raw, _m: raw._m ?? evHlc } as AnyElement
              const existing = known.get(raw.id)
              if (!existing) {
                const t = tombs[raw.id]
                if (t && el._m && el._m <= t) continue // tombstone newer — stays deleted
                if (t && el._m) {
                  delete tombs[raw.id]
                  tombsChanged = true
                }
                additions.push(clone(el))
              } else if (!el._m || !existing._m || el._m > existing._m) {
                replacements.set(raw.id, clone(el))
              }
            }
            if (!additions.length && !replacements.size) return page
            return {
              ...page,
              elements: [
                ...page.elements.map((e) => replacements.get(e.id) ?? e),
                ...additions,
              ],
              ...(tombsChanged ? { tombstones: tombs } : {}),
            }
          })
        }
        break
      }
      case 'element:delete': {
        const ids = new Set((payload.ids as string[]) ?? [])
        next = mapPage(payload.pageId, (page) => {
          const tombs = { ...(page.tombstones ?? {}) }
          let changed = false
          for (const id of ids) {
            if (!evHlc) continue // legacy event — no stamp, no tombstone
            const prev = tombs[id]
            if (!prev || evHlc > prev) {
              tombs[id] = evHlc
              changed = true
            }
          }
          // a delete only removes elements it is NOT older than (a stale
          // offline delete must not kill a newer re-add)
          const survivors = page.elements.filter((e) => {
            if (!ids.has(e.id)) return true
            return !!(evHlc && e._m && evHlc < e._m)
          })
          if (!changed && survivors.length === page.elements.length) return page
          return { ...page, elements: survivors, tombstones: tombs }
        })
        break
      }
      case 'elements:reorder': {
        const orderedIds = (payload.orderedIds as string[]) ?? []
        next = mapPage(payload.pageId, (page) => {
          const byId = new Map(page.elements.map((e) => [e.id, e]))
          const ordered = orderedIds.map((id) => byId.get(id)).filter((e): e is AnyElement => !!e)
          const rest = page.elements.filter((e) => !orderedIds.includes(e.id))
          return { ...page, elements: [...rest, ...ordered] }
        })
        break
      }
      case 'page:add': {
        const page = clone(payload.page as PageData)
        if (page?.id && !pages.some((p) => p.id === page.id)) {
          const afterIdx = payload.afterId ? findPage(payload.afterId) : -1
          next = [...pages]
          next.splice(afterIdx >= 0 ? afterIdx + 1 : next.length, 0, page)
        }
        break
      }
      case 'page:delete': {
        if (pages.length > 1) {
          const i = findPage(payload.pageId)
          if (i >= 0) next = pages.filter((_, k) => k !== i)
        }
        break
      }
      case 'page:background': {
        next = mapPage(payload.pageId, (page) =>
          !evHlc || !page._pm || evHlc > page._pm
            ? { ...page, background: clone(payload.background as Background), _pm: evHlc ?? page._pm }
            : page,
        )
        break
      }
      case 'page:replace': {
        const page = clone(payload.page as PageData)
        if (page?.id) {
          const i = findPage(page.id)
          if (i < 0) {
            next = [...pages, page]
          } else {
            // v0.10: merge per element by stamp instead of blind replace —
            // same rule as the server's divergent-PUT merge (merge.ts)
            const merged = mergePages([pages[i]], [page])[0]
            next = pages.map((p, k) => (k === i ? merged : p))
          }
        }
        break
      }
      case 'pages:replace': {
        const replaced = clone((payload.pages as PageData[]) ?? [])
        if (replaced.length) {
          // v0.10: full-replace ops are stamped broadcasts — merge them per
          // element/page by stamp so concurrent newer local edits survive
          // (identical rule to the server-side PUT merge → convergence).
          next = mergePages(pages, replaced)
          const currentPage = Math.min(get().currentPage, next.length - 1)
          set({ pages: next, currentPage, selectedIds: [], version: version + 1, dirty: true })
          const w = Number(payload.width)
          const h = Number(payload.height)
          if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) set({ width: w, height: h })
          return
        }
        break
      }
      case 'design:rename': {
        const name = String(payload.name ?? '').slice(0, 80)
        if (name) set({ designName: name, dirty: true })
        return
      }
      default:
        return // unknown op — ignore (forward/backward compatibility)
    }

    const currentPage = Math.min(get().currentPage, next.length - 1)
    set({ pages: next, currentPage, version: version + 1, dirty: true })
  },

  markSaving: () => set({ saving: true }),
  markSaved: () => set({ saving: false, dirty: false, savedAt: Date.now() }),

  promoteToServer: async () => {
    const state = get()
    if (!state.designId || !state.privateLocal) return null
    set({ saving: true })
    try {
      const res = await fetch('/api/designs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: state.designName,
          width: state.width,
          height: state.height,
          pages: state.pages,
          source: 'hybrid',
        }),
      })
      if (!res.ok) throw new Error('create failed')
      const created = (await res.json()) as { id?: string }
      if (!created.id) throw new Error('no id')
      // swap the live editor onto the real row: same pages, real id,
      // privacy off (this WAS the user's explicit consent), clean save
      // state so the next autosave PUT targets a row that exists.
      set({
        designId: created.id,
        privateLocal: false,
        saving: false,
        dirty: true, // first autosave persists baseUpdatedAt/seq bookkeeping
        baseUpdatedAt: null,
      })
      // the local mirror moves to the new id so offline restore keeps
      // working for the promoted document from now on
      try {
        const { putDoc, purge } = await import('@/lib/collab/offline-store')
        await putDoc({
          designId: created.id,
          name: state.designName,
          width: state.width,
          height: state.height,
          pages: state.pages,
          baseUpdatedAt: null,
          seq: 0,
          savedAt: Date.now(),
        })
        await purge(state.designId)
      } catch {
        /* mirror migration is best-effort; the server row exists */
      }
      return created.id
    } catch {
      set({ saving: false })
      return null
    }
  },
}))

// ── selectors ────────────────────────────────────────────────

export function currentPageData(s: Pick<EditorState, 'pages' | 'currentPage'>): PageData {
  return s.pages[Math.min(s.currentPage, s.pages.length - 1)] ?? s.pages[0]
}

export function selectedElements(s: Pick<EditorState, 'pages' | 'currentPage' | 'selectedIds'>): AnyElement[] {
  return currentPageData(s).elements.filter((e) => s.selectedIds.includes(e.id))
}

// ── v0.3.1: version persistence (localStorage, per design) ──

const VERSIONS_KEY = (designId: string) => `canvix-versions-${designId}`
const VERSIONS_LIMIT_JSON = 4.5 * 1024 * 1024 // ~4.5 MB safety budget

function loadVersions(designId: string): DesignVersion[] {
  try {
    const raw = localStorage.getItem(VERSIONS_KEY(designId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as DesignVersion[]) : []
  } catch {
    return []
  }
}

/** v0.24 (D5): last index matching pred — the versions list is newest-
 *  first, so the LAST auto is the OLDEST one, the eviction candidate. */
function findIndexRight<T>(list: T[], pred: (x: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (pred(list[i])) return i
  return -1
}

function persistVersions(designId: string, versions: DesignVersion[]) {
  try {
    // guard against quota errors: drop oldest versions until we fit
    let list = versions
    while (list.length > 1) {
      try {
        localStorage.setItem(VERSIONS_KEY(designId), JSON.stringify(list))
        return
      } catch {
        list = list.slice(0, -1)
      }
    }
    localStorage.setItem(VERSIONS_KEY(designId), JSON.stringify(list))
  } catch {
    /* localStorage unavailable (private mode) — versions stay in memory */
  }
}

/** drop stored versions above the size budget (called after big saves) */
export function pruneVersionsIfNeeded(designId: string) {
  try {
    const raw = localStorage.getItem(VERSIONS_KEY(designId))
    if (raw && raw.length > VERSIONS_LIMIT_JSON) {
      const list = (JSON.parse(raw) as DesignVersion[]).slice(0, -1)
      persistVersions(designId, list)
    }
  } catch {
    /* ignore */
  }
}
