'use client'

// ─────────────────────────────────────────────────────────────
// AssistantApp (v0.28) — the Canvix design agent panel.
//
// The v0.28 overhaul (docs/AGENT-ARCHITECTURE.md):
//  · MODE CHIPS — create/edit/review/improve/explain/plan/discuss;
//    pinned modes ride the request; read-only modes are also
//    enforced server-side (zero write tools in the surface)
//  · LIVE RUN VIEW — mode, active skills, the Design Brief
//    Contract, steps (thought → tool → observation), usage
//    telemetry (turns/tools/time) and compaction notices
//  · CLIENT BRIEF VALIDATION (Phase 5 partner) — validate_brief
//    and the done-gate call back into the panel, which computes
//    the result against the LIVE document and answers on the bridge
//  · PER-CALL APPROVALS — destructive calls ask once per callId
//    batch (not per tool name); a session-approved tool name still
//    auto-applies within the SAME run only
//  · VISION CRITIQUE (Phase 7) — after a create/improve run the
//    panel captures the canvas (the export pipeline's captureStage)
//    and asks the vision slot for grounded findings; when no vision
//    model is configured it says so plainly (never pretends)
//  · Stop mid-run (completed work kept) + "Undo agent work"
// ─────────────────────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Loader2, Send, Sparkles, User, Square, Undo2, ShieldAlert, ListChecks, Gauge, Scissors, CheckCircle2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { turnOutcome } from '@/lib/agent/outcome'
import type { AnyElement, TextElement } from '@/lib/types'
import { useEditorStore } from '@/store/editor-store'
import { AppHeader, type AppPanelProps } from './registry'
import { applyDesignAction, describeAction, type DesignAction } from '@/lib/design-actions'
import type { AgentEvent, AgentMode } from '@/lib/agent/protocol'
import { validateBrief, type DesignBrief } from '@/lib/agent/brief'
import { heuristicMode, MODE_TOOL_RISK } from '@/lib/agent/router'
import type { HybridMode, InferenceEvent } from '@/lib/hybrid/agent-client'
import { contrastBetween } from '@/lib/agent/audit'

// ── types ────────────────────────────────────────────────────

interface RunStep {
  index: number
  thought: string
  tool: string
  observation?: string
}

interface Finding {
  severity: 'P0' | 'P1' | 'P2' | 'P3'
  issue: string
  fix?: string
}

interface Turn {
  role: 'user' | 'assistant'
  content: string
  steps?: RunStep[]
  appliedActions?: number
  baseline?: number
  mode?: AgentMode
  /** v0.32.7: what the run wanted done to the existing design
   *  (add / replace / reposition / restyle / redesign / remove /
   *  refine / review — deterministic, intent.ts) */
  intent?: string
  plan?: string[]
  findings?: Finding[]
  verification?: string
  usage?: { turns: number; toolCalls: number; elapsedMs: number; modelCalls: number; promptTokens?: number; completionTokens?: number }
}

const SUGGESTIONS = [
  'Design a bold Instagram post for a coffee launch',
  'Make this design more professional',
  'What is wrong with this design?',
  'Add a CTA button',
  'Build a 3-slide pitch deck for a startup idea',
  'Explain what fonts this design uses',
]

const READ_ONLY_MODES: AgentMode[] = ['review', 'explain', 'plan', 'discuss']

/** v0.33: the NO-OP prefixes applyDesignAction returns (as strings,
 *  never throws) for unresolved assets and malformed actions. A no-op
 *  must FAIL the ack: the NEON 2027 poster claimed four stickers while
 *  two never existed because these strings were acked {ok:true} and
 *  the loop counted them as applied. Deliberately exhaustive, not a
 *  blanket /^No / — "No overlaps or off-canvas elements found — the
 *  layout is clean" is a SUCCESS message and must keep acking ok. */
const NO_ACK_MSG_RE =
  /^(Bad |Grouping needs|Sticker missing|Table needs|Chart needs|Unknown |QR generation failed|Nothing|No QR |No elements from this app|No font specified|No group elements|No icon|No illustration|No image|No language|No matching|No page to fix|No photo|No size change|No text|No video)/

/** Flatten elements (groups included). */
function flatElements(els: AnyElement[], out: AnyElement[] = []): AnyElement[] {
  for (const el of els) {
    out.push(el)
    if (el.type === 'group') flatElements(el.children, out)
  }
  return out
}

/** The tiered design context (selection full → page summary → spatial). */
function buildDesignContext() {
  const s = useEditorStore.getState()
  const page = s.pages[s.currentPage]
  // v0.29.3: real text metrics — the same canvas measureText the
  // renderer and the measure_text tool use. The audit's overflow
  // check consumes measuredWidth instead of a glyph-average guess.
  let measureCtx: CanvasRenderingContext2D | null = null
  const measureText = (t: TextElement): number | undefined => {
    try {
      if (!measureCtx) {
        const c = document.createElement('canvas')
        measureCtx = c.getContext('2d')
      }
      if (!measureCtx) return undefined
      measureCtx.font = `${t.bold ? 'bold ' : ''}${Math.max(6, Math.round(t.fontSize))}px ${t.fontFamily || 'Poppins'}`
      const single = t.text.split('\n')[0] ?? ''
      if (!single) return undefined
      return Math.round(measureCtx.measureText(single).width)
    } catch {
      return undefined
    }
  }
  const elements = (page?.elements ?? []).slice(0, 80).map((el) => {
    const base: Record<string, unknown> = {
      id: el.id,
      type: el.type,
      x: Math.round(el.x),
      y: Math.round(el.y),
      width: Math.round(el.width),
      height: Math.round(el.height),
      locked: el.locked,
    }
    // v0.32.7: rotation rides the context — the server's spatial map
    // expands rotated elements to their true AABB footprint
    if ('rotation' in el && typeof (el as { rotation?: unknown }).rotation === 'number') {
      const rot = (el as { rotation: number }).rotation
      if (Math.abs(rot) >= 0.5) base.rotation = Math.round(rot * 10) / 10
    }
    if (el.type === 'text') {
      const t = el as TextElement
      base.text = t.text.slice(0, 80)
      base.fill = t.fill
      base.fontSize = Math.round(t.fontSize)
      base.bold = t.bold
      base.fontFamily = t.fontFamily
      if (t.effect && t.effect !== 'none') base.textEffect = t.effect
      const w = measureText(t)
      if (w !== undefined) base.measuredWidth = w
    } else if ('fill' in el) {
      base.fill = (el as { fill: string }).fill
    }
    // v0.33: the native effects surface on the context — the brief's
    // feature validation (gradients/effects/shadows) and the audit's
    // visibility checks consume these; before, nothing could see them
    // and "brief validated" said nothing about the visual features.
    if ('fillGradient' in el && (el as { fillGradient?: unknown }).fillGradient) base.hasGradient = true
    if ('effect' in el) {
      const eff = (el as { effect?: unknown }).effect
      if (typeof eff === 'string' && eff !== 'none') base.textEffect = eff
    }
    if (el.shadow?.enabled) base.hasShadow = true
    if ('stroke' in el && typeof (el as { stroke?: unknown }).stroke === 'string') {
      const stroke = (el as { stroke: string }).stroke
      if (stroke.trim()) base.stroke = stroke
    }
    if (el.name) base.name = el.name.slice(0, 30)
    return base
  })
  const texts = flatElements(page?.elements ?? []).filter((e) => e.type === 'text') as TextElement[]

  // spatial analysis (v0.26 logic, client-computed for the agent context)
  // v0.29.3: text-on-card layering is INTENTIONAL — a pair is only an
  // overlap problem when the text is NOT readable on the shape: not
  // contained, or the contrast against the shape fill is too low.
  const boxes = (page?.elements ?? [])
    .filter((e) => (e.width ?? 0) > 0 && (e.height ?? 0) > 0)
    .map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height, fill: 'fill' in e ? String((e as { fill?: unknown }).fill ?? '') : '' }))
  const overlaps: string[] = []
  for (let i = 0; i < boxes.length && overlaps.length < 12; i++) {
    for (let j = i + 1; j < boxes.length && overlaps.length < 12; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
      const inter = ix * iy
      const minArea = Math.min(a.w * a.h, b.w * b.h)
      if (minArea > 0 && inter / minArea > 0.08) {
        const smaller = a.w * a.h <= b.w * b.h ? a : b
        const bigger = smaller === a ? b : a
        if (smaller.type === 'text') {
          // text vs its card: contained + readable = fine layering
          const contained = inter / minArea > 0.7
          if (contained) {
            const readable = contrastBetween(smaller.fill, bigger.fill) >= 3
            if (readable || isSemiTransparent(bigger.fill)) continue
          }
        }
        overlaps.push(`${a.type}#${a.id} × ${b.type}#${b.id} (${Math.round((inter / minArea) * 100)}%)`)
      }
    }
  }
  const offCanvas = boxes
    .filter((b) => b.x < -8 || b.y < -8 || b.x + b.w > s.width + 8 || b.y + b.h > s.height + 8)
    .slice(0, 8)
    .map((b) => `${b.type}#${b.id} @(${Math.round(b.x)},${Math.round(b.y)}) ${Math.round(b.w)}x${Math.round(b.h)} outside the page`)

  // brand kit (if set) — the agent respects it before inventing
  const brand =
    s.brand && (s.brand.colors?.length || s.brand.headingFont)
      ? { colors: s.brand.colors, headingFont: s.brand.headingFont, bodyFont: s.brand.bodyFont }
      : null

  // v0.29.3: the REAL page background — the audit's contrast math and
  // strip detection read this field; it is never guessed server-side.
  const bg = page?.background
  let backgroundHex: string | undefined
  if (bg?.type === 'solid' && /^#?[0-9a-f]{6}$/i.test(bg.color)) {
    backgroundHex = bg.color.startsWith('#') ? bg.color.toLowerCase() : `#${bg.color}`.toLowerCase()
  } else if (bg?.type === 'gradient' && /^#?[0-9a-f]{6}$/i.test(bg.from)) {
    // gradient: report the top-of-list stop; per-text backdrops still
    // handle cards, and the audit treats it as the page base
    backgroundHex = bg.from.startsWith('#') ? bg.from.toLowerCase() : `#${bg.from}`.toLowerCase()
  }

  return {
    name: s.designName,
    // v0.32.1: the design id lets the route read the AUTHORITATIVE
    // stored brief from the database — the posted aiBrief copy is
    // only a fallback
    designId: s.designId,
    width: s.width,
    height: s.height,
    templateType: (s as unknown as { templateType?: string }).templateType,
    pageCount: s.pages.length,
    currentPageIndex: s.currentPage,
    selectedIds: s.selectedIds.slice(0, 20),
    elements,
    // v0.32 (Unified Canvix AI): the design's STORED brief contract —
    // an applied autonomous generation's verified requirements. The
    // route merges it into the run's brief so refinement of the SAME
    // design cannot silently drop a required text or color.
    aiBrief: s.aiBrief ?? null,
    colorsInUse: [
      ...new Set(
        texts
          .map((t) => t.fill)
          .concat((page?.elements ?? []).filter((e) => 'fill' in e).map((e) => (e as { fill: string }).fill)),
      ),
    ].slice(0, 12),
    fontsInUse: [...new Set(texts.map((t) => t.fontFamily))].slice(0, 8),
    brand,
    overlaps,
    offCanvas,
    ...(backgroundHex ? { background: backgroundHex } : {}),
    otherPages: s.pages
      .filter((_, i) => i !== s.currentPage)
      .slice(0, 8)
      .map((p, i) => `p${i}: ${(p.elements ?? []).length} elements`),
  }
}

/** rgba/semi-transparent fill → the element is a glass layer, not a
 *  solid occluder (text on it is intentional layering). */
function isSemiTransparent(fill: string): boolean {
  const m = /^rgba?\(\s*\d{1,3}[\s,]+\d{1,3}[\s,]+\d{1,3}(?:[\s,/]+([\d.]+%?))?\s*\)/i.exec(String(fill).trim())
  if (!m) return false
  if (m[1] === undefined) return false
  const a = m[1].endsWith('%') ? Number(m[1].slice(0, -1)) / 100 : Number(m[1])
  return Number.isFinite(a) && a <= 0.85
}

/** Client-side brief validation against the LIVE document (Phase 5).
 *  Pure — reads the store, returns the validation shape the loop
 *  expects on the bridge.
 *  v0.29.3: flattened elements ride along so composite deliverables
 *  (editor mockup, feature cards, glassmorphism) validate structurally. */
function computeBriefValidation(brief: DesignBrief): { satisfied: boolean; unmet: string[] } {
  const s = useEditorStore.getState()
  const page = s.pages[s.currentPage]
  const els = flatElements(page?.elements ?? [])
  const texts = els.filter((e) => e.type === 'text').map((e) => (e as TextElement).text)
  const colors = new Set<string>()
  for (const el of els) {
    if ('fill' in el && typeof (el as { fill?: unknown }).fill === 'string') {
      colors.add(((el as { fill: string }).fill).toLowerCase())
    }
    if ('stroke' in el && typeof (el as { stroke?: unknown }).stroke === 'string') {
      colors.add(((el as { stroke: string }).stroke).toLowerCase())
    }
  }
  if (page?.background?.type === 'solid') colors.add(page.background.color.toLowerCase())
  if (page?.background?.type === 'gradient') {
    colors.add(page.background.from.toLowerCase())
    colors.add(page.background.to.toLowerCase())
  }
  const elements = els.slice(0, 120).map((e) => ({
    type: e.type,
    x: Math.round(e.x),
    y: Math.round(e.y),
    width: Math.round(e.width),
    height: Math.round(e.height),
    ...( 'fill' in e && typeof (e as { fill?: unknown }).fill === 'string' ? { fill: (e as { fill: string }).fill } : {}),
    ...('stroke' in e && typeof (e as { stroke?: unknown }).stroke === 'string' ? { stroke: (e as { stroke: string }).stroke } : {}),
    ...(e.type === 'text' ? { text: (e as TextElement).text } : {}),
    // v0.34: the asset's library name/alt — the brief's semantic
    // verification reads these (illustration relevance)
    ...(e.name ? { name: String(e.name).slice(0, 60) } : {}),
    ...('alt' in e && typeof (e as { alt?: unknown }).alt === 'string' ? { alt: String((e as { alt?: string }).alt).slice(0, 60) } : {}),
    // v0.33: the effects surface — the feature validation reads these
    ...('fillGradient' in e && (e as { fillGradient?: unknown }).fillGradient ? { hasGradient: true } : {}),
    ...(e.shadow?.enabled ? { hasShadow: true } : {}),
    ...('effect' in e && typeof (e as { effect?: unknown }).effect === 'string' && (e as { effect?: string }).effect !== 'none'
      ? { textEffect: (e as { effect?: string }).effect }
      : {}),
  }))
  const result = validateBrief(brief, {
    texts,
    colors: [...colors],
    width: s.width,
    height: s.height,
    elements,
  })
  return { satisfied: result.satisfied, unmet: result.unmet }
}

// ── the component ────────────────────────────────────────────

export function AssistantApp({ onClose }: AppPanelProps) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  /** live steps of the in-flight run */
  const [liveSteps, setLiveSteps] = useState<RunStep[]>([])
  /** live mode + skills + brief of the in-flight run */
  const [liveMode, setLiveMode] = useState<AgentMode | null>(null)
  /** v0.32.7: the live run's edit intent (add/replace/restyle/…) */
  const [liveIntent, setLiveIntent] = useState<string | null>(null)
  const [liveSkills, setLiveSkills] = useState<string[]>([])
  const [liveBrief, setLiveBrief] = useState<DesignBrief | null>(null)
  const [liveUsage, setLiveUsage] = useState<{ turns: number; toolCalls: number; elapsedMs: number; modelCalls: number; promptTokens?: number; completionTokens?: number } | null>(null)
  /** pending destructive confirmation */
  const [pendingConfirm, setPendingConfirm] = useState<{ tool: string; actions: DesignAction[]; callId: string } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const runIdRef = useRef<string | null>(null)
  const confirmedRef = useRef<Set<string>>(new Set())
  /** the tools the SERVER got in this run's body.confirmed (pre-approved) */
  const serverConfirmedRef = useRef<Set<string>>(new Set())
  const briefRef = useRef<DesignBrief | null>(null)
  // v0.34.2 · AUTO-DELETE (optional, default OFF): the user may let the
  // agent run the destructive tools (delete_elements / clear_page /
  // delete_page) WITHOUT the per-call approval gate. Pre-approved for
  // the whole run when on at send time; a mid-run flip auto-approves
  // the calls that still ask. Persisted per browser.
  const DESTRUCTIVE_TOOLS = ['delete_elements', 'clear_page', 'delete_page'] as const
  const [autoDelete, setAutoDelete] = useState(() => {
    if (typeof window === 'undefined') return false
    try {
      return window.localStorage.getItem('canvix-agent-autodelete') === '1'
    } catch {
      return false
    }
  })
  const autoDeleteRef = useRef(autoDelete)
  useEffect(() => {
    autoDeleteRef.current = autoDelete
    try {
      window.localStorage.setItem('canvix-agent-autodelete', autoDelete ? '1' : '0')
    } catch {
      /* private mode — the toggle just won't persist */
    }
  }, [autoDelete])
  const canUndo = useEditorStore((s) => s.past.length > 0)

  // ── Firebase AI Logic (competition build) ────────────────────
  // Inference policy (persisted per browser): auto = on-device first,
  // cloud fallback; local-only = privacy mode (prompts never leave the
  // device); cloud-only = strongest planner. The device model status
  // and App Check state drive the honest badges in the composer.
  const [hybridMode, setHybridMode] = useState<HybridMode>(() => {
    if (typeof window === 'undefined') return 'auto'
    try {
      const v = window.localStorage.getItem('canvix-agent-mode')
      return v === 'local-only' || v === 'cloud-only' || v === 'auto' ? v : 'auto'
    } catch {
      return 'auto'
    }
  })
  const hybridModeRef = useRef(hybridMode)
  useEffect(() => {
    hybridModeRef.current = hybridMode
    try {
      window.localStorage.setItem('canvix-agent-mode', hybridMode)
    } catch {
      /* private mode */
    }
  }, [hybridMode])
  /** live inference truth: one row per Firebase call */
  const [inferenceLog, setInferenceLog] = useState<InferenceEvent[]>([])
  /** the active destructive confirm's resolver (client runner) */
  const confirmRef = useRef<((ok: boolean) => void) | null>(null)
  const [appCheckOk, setAppCheckOk] = useState<boolean | null>(null)
  useEffect(() => {
    void (async () => {
      try {
        const { subscribeAppCheckState, ensureAppCheck, getAppCheckState } = await import(
          '@/lib/hybrid/firebase-client'
        )
        subscribeAppCheckState((st) => setAppCheckOk(st.state === 'token-ok'))
        // actively verify: the exchange runs on mount so the badge
        // shows the real state instead of waiting for the first call
        setAppCheckOk(getAppCheckState().state === 'token-ok' ? true : null)
        await ensureAppCheck()
      } catch {
        setAppCheckOk(false)
      }
    })()
  }, [])

  /** Phase 7 on Firebase rails: visual critique of the rendered page. */
  const visionCritiqueLocal = useCallback(
    async (brief: DesignBrief | null, signal?: AbortSignal): Promise<{ findings: Finding[]; note: string } | null> => {
      try {
        const { captureStage } = await import('@/components/editor/canvas/canvas-bridge')
        const dataUrl = await captureStage({ pixelScale: 0.5, mimeType: 'image/jpeg', quality: 0.7 })
        const { firebaseVisionCritique } = await import('@/lib/hybrid/agent-client')
        const { VISION_CRITIQUE_SYSTEM, visionBriefPreamble } = await import('@/lib/agent/vision')
        const { getHybridAI } = await import('@/lib/hybrid/firebase-client')
        const ai = await getHybridAI()
        const commaIdx = dataUrl.indexOf(',')
        const mimeType = dataUrl.slice(5, dataUrl.indexOf(';'))
        const data = dataUrl.slice(commaIdx + 1)
        const preamble = visionBriefPreamble(brief ?? undefined)
        const raw = await firebaseVisionCritique({
          mode: hybridModeRef.current === 'local-only' ? 'auto' : hybridModeRef.current,
          ai,
          system: VISION_CRITIQUE_SYSTEM,
          prompt: `${preamble}Critique the rendered design in this screenshot. Findings must be concrete and visual (what you see, where). Check: required strings fully readable; clipping; overlap; contrast; spacing/hierarchy; balance. Reply with JSON only.`,
          image: { mimeType, data },
          signal,
          onInference: (e) => setInferenceLog((log) => [...log.slice(-40), e]),
        })
        const cleaned = raw.replace(/```(?:json)?/gi, '').trim()
        const start = cleaned.indexOf('{')
        const end = cleaned.lastIndexOf('}')
        if (start === -1 || end <= start) return null
        const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
          findings?: Finding[]
          overall?: string
        }
        return {
          findings: (parsed.findings ?? []).filter((f) => f && typeof f.issue === 'string'),
          note: parsed.overall ?? 'Visual critique completed against the rendered canvas.',
        }
      } catch {
        return null
      }
    },
    [],
  )

  // auto-scroll the thread
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [turns, liveSteps, pendingConfirm])

  const applyActions = useCallback(async (actions: DesignAction[]): Promise<{ ok: boolean; message?: string }> => {
    let lastMsg = ''
    for (const a of actions) {
      try {
        // the __validateBrief pseudo-action is answered separately
        if (a.type === '__validateBrief') {
          lastMsg = 'validated'
          continue
        }
        // v0.34 · AUTHORITATIVE ADDS: an add action is confirmed
        // against the store — the element count must actually grow.
        // Never acknowledge an action that produced no change (the
        // NEON poster claimed four stickers while two never existed
        // because no-op strings were acked as success; this closes
        // the last path where an apply could "succeed" without a
        // canvas change). addStockPhoto downloads asynchronously and
        // is disclosed as such; addPage adds a page, not an element.
        const countsAsAdd =
          a.type.startsWith('add') && a.type !== 'addPage' && a.type !== 'addStockPhoto'
        const store = useEditorStore.getState()
        const beforeCount = countsAsAdd
          ? (store.pages[store.currentPage]?.elements.length ?? 0)
          : -1
        lastMsg = await applyDesignAction(a)
        if (countsAsAdd && beforeCount >= 0) {
          const after = useEditorStore.getState()
          const afterCount = after.pages[after.currentPage]?.elements.length ?? 0
          if (afterCount <= beforeCount) {
            return { ok: false, message: `${a.type} produced no element on the canvas — ${lastMsg}` }
          }
        }
        // v0.33: a NO-OP IS NOT SUCCESS (see NO_ACK_MSG_RE above).
        if (NO_ACK_MSG_RE.test(lastMsg)) {
          return { ok: false, message: lastMsg }
        }
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : 'Action failed' }
      }
    }
    return { ok: true, message: lastMsg }
  }, [])



  const send = async (message: string) => {
    const text = message.trim()
    if (!text || busy) return
    setInput('')
    const history = turns.slice(-8).map((t) => ({ role: t.role, content: t.content }))
    const baseline = useEditorStore.getState().past.length
    setTurns((ts) => [...ts, { role: 'user', content: text }])
    setBusy(true)
    setLiveSteps([])
    setLiveSkills([])
    setLiveBrief(null)
    setLiveUsage(null)
    confirmedRef.current = new Set()
    // v0.34.2 · AUTO-DELETE pre-approval: with the toggle on, the
    // destructive tools enter the run pre-confirmed — the server skips
    // awaitConfirm (body.confirmed) and the client applies without the
    // dialog. "Undo agent work" and version history remain the safety
    // net behind every delete.
    if (autoDeleteRef.current) {
      for (const t of DESTRUCTIVE_TOOLS) confirmedRef.current.add(t)
    }
    // what the SERVER knows as pre-approved this run (body.confirmed)
    // — the action handler answers a confirm only for tools NOT in
    // this set (the server gates every destructive it was not told about)
    serverConfirmedRef.current = new Set(confirmedRef.current)

    // v0.32.6: NO mode selector — the agent classifies every message
    // itself and does everything by itself (create, edit, review,
    // explain…). The hint shows what it classified before the server
    // answers.
    const expectedMode = heuristicMode(text).mode
    setLiveMode(expectedMode)

    const controller = new AbortController()
    abortRef.current = controller
    const collectedSteps: RunStep[] = []
    let appliedCount = 0
    let summary = ''
    let mode = expectedMode
    let turnIntent: string | undefined
    let plan: string[] | undefined
    let findings: Finding[] | undefined
    let verification: string | undefined
    let runBrief: DesignBrief | null = null

    // ── Firebase run (competition build): the SAME agent loop, in the
    // browser, on Firebase AI Logic (App Check enforced per call).
    // Confirm/apply/capture resolve through local promises — no SSE
    // stream, no HTTP bridge.
    const confirmResolvers = new Map<string, (ok: boolean) => void>()
    // holder object — TS cannot narrow a closure-written let at read
    // sites (the 743 error); the wrapper keeps the type honest.
    const apply = { resolve: null as ((r: { ok: boolean; message?: string }) => void) | null }

    try {
      const { runClientAgent } = await import('@/lib/hybrid/agent-client')
      const handleEvent = async (event: AgentEvent) => {
        switch (event.type) {
          case 'start':
            if (event.runId) {
              runIdRef.current = event.runId
            } else {
              // v1-style start: runId arrives via the observation below
            }
            break
          case 'mode':
            mode = event.mode
            setLiveMode(event.mode)
            break
          case 'intent':
            // v0.32.7: what this message wants DONE to the existing
            // design — shown live under the mode
            turnIntent = event.intent
            setLiveIntent(event.intent)
            break
          case 'skill':
            setLiveSkills((s) => [...s, event.name])
            break
          case 'brief':
            runBrief = event.brief as unknown as DesignBrief
            briefRef.current = runBrief
            setLiveBrief(runBrief)
            break
          case 'plan':
            plan = event.steps
            break
          case 'step': {
            collectedSteps.push({ index: event.index, thought: event.thought, tool: event.tool })
            setLiveSteps([...collectedSteps])
            break
          }
          case 'observation': {
            const last = collectedSteps[collectedSteps.length - 1]
            if (last) last.observation = event.message
            setLiveSteps([...collectedSteps])
            break
          }
          case 'usage':
            setLiveUsage({
              turns: event.turns,
              toolCalls: event.toolCalls,
              elapsedMs: event.elapsedMs,
              modelCalls: event.modelCalls,
              ...(event.promptTokens !== undefined ? { promptTokens: event.promptTokens } : {}),
              ...(event.completionTokens !== undefined ? { completionTokens: event.completionTokens } : {}),
            })
            break
          case 'capture': {
            // v0.29.3: the loop asks for the REAL rendered canvas
            // BEFORE completion — the client runner fulfills it via
            // its captureCanvas dep (local promise, no bridge).
            break
          }
          case 'compact':
            collectedSteps.push({
              index: collectedSteps.length,
              thought: 'Context trimmed',
              tool: 'compact',
              observation: `Older steps summarized (${event.fromMessages} → ${event.toMessages} messages) — the run continues.`,
            })
            setLiveSteps([...collectedSteps])
            break
          case 'action': {
            const actions = event.actions as DesignAction[]
            // the brief-validation pseudo-action never touches the doc
            if (event.tool === 'validate_brief') {
              const brief = briefRef.current
              const result = brief
                ? computeBriefValidation(brief)
                : { satisfied: true, unmet: [] }
              apply.resolve?.({ ok: true, message: JSON.stringify(result) })
              return
            }
            // v0.34.2 · AUTO-DELETE / approved-once skip the dialog;
            // anything else pauses for the user (the runner's
            // awaitConfirm promise waits).
            const preApproved = confirmedRef.current.has(event.tool) || autoDeleteRef.current
            if (event.risk === 'destructive' && !preApproved) {
              confirmRef.current = confirmResolvers.get(event.tool) ?? null
              setPendingConfirm({ tool: event.tool, actions, callId: event.callId })
              return
            }
            const ack = await applyActions(actions)
            if (ack.ok) {
              appliedCount += actions.length
              if (event.risk === 'destructive') confirmedRef.current.add(event.tool)
            }
            apply.resolve?.({ ok: ack.ok, message: ack.message })
            break
          }
        }
      }

      const result = await runClientAgent({
        message: text,
        history,
        design: buildDesignContext() as never,
        confirmed: [...confirmedRef.current],
        refreshedContext: () => buildDesignContext() as never,
        validateBriefOnClient: async () => {
          const brief = briefRef.current
          if (!brief) return null
          return computeBriefValidation(brief)
        },
        hybridMode: hybridModeRef.current,
        signal: controller.signal,
        onInference: (e) => setInferenceLog((log) => [...log.slice(-40), e]),
        emit: (event) => {
          void handleEvent(event)
        },
        awaitConfirm: (tool) =>
          new Promise<boolean>((resolve) => {
            if (confirmedRef.current.has(tool) || autoDeleteRef.current) {
              resolve(true)
              return
            }
            confirmResolvers.set(tool, resolve)
          }),
        // the dialog path: the action event handler sets pendingConfirm;
        // resolveConfirm releases it through confirmRef.
        awaitApply: () =>
          new Promise<{ ok: boolean; message?: string }>((resolve) => {
            apply.resolve = resolve
          }),
        captureCanvas: async () => {
          try {
            const { captureStage } = await import('@/components/editor/canvas/canvas-bridge')
            return await captureStage({ pixelScale: 0.5, mimeType: 'image/jpeg', quality: 0.7 })
          } catch {
            return null // the loop discloses honestly
          }
        },
      })
      mode = result.mode
      summary = result.summary
      if (result.verification) verification = result.verification

      // Phase 7: after create/improve runs, one visual critique pass.
      // v0.32.5: only when the run actually APPLIED changes — the P0
      // run died at three infeasible plans with zero elements and the
      // client still critiqued the EMPTY canvas ("vision model
      // returned no parseable critique"). A zero-action run has
      // nothing to verify visually; the honest status is "nothing
      // was created", not a critique of a blank page.
      let critiqueNote: string | undefined
      if ((mode === 'create' || mode === 'improve') && summary && appliedCount > 0 && !controller.signal.aborted) {
        const critique = await visionCritiqueLocal(runBrief ?? briefRef.current, controller.signal)
        if (critique) {
          critiqueNote = critique.note
          if (critique.findings.length) {
            findings = [...(findings ?? []), ...critique.findings]
          }
        }
      }

      setTurns((ts) => [
        ...ts,
        {
          role: 'assistant',
          content: summary || 'Done.',
          steps: collectedSteps,
          appliedActions: appliedCount,
          intent: turnIntent,
          baseline,
          mode,
          plan,
          findings,
          verification: verification ?? critiqueNote,
          usage: liveUsage ?? undefined,
        },
      ])
    } catch (err) {
      const msg = err instanceof Error && err.name === 'AbortError' ? 'Stopped — applied work is kept.' : err instanceof Error ? err.message : 'The agent failed.'
      setTurns((ts) => [...ts, { role: 'assistant', content: msg, steps: collectedSteps, appliedActions: appliedCount, baseline, mode, intent: turnIntent }])
    } finally {
      for (const r of confirmResolvers.values()) r(false)
      apply.resolve?.({ ok: false, message: 'run ended' })
      setBusy(false)
      setLiveSteps([])
      setLiveMode(null)
      setLiveSkills([])
      setLiveBrief(null)
      setLiveUsage(null)
      setPendingConfirm(null)
      abortRef.current = null
      runIdRef.current = null
    }
  }

  /** destructive-tool gate — resolves the runner's local promise */
  const resolveConfirm = async (ok: boolean) => {
    const pending = pendingConfirm
    if (!pending) return
    setPendingConfirm(null)
    if (!ok) {
      confirmRef.current?.(false)
      confirmRef.current = null
      return
    }
    // apply immediately so the user sees the result, then release the
    // confirm. The approval only persists on SUCCESS (per-run scope).
    const ack = await applyActions(pending.actions)
    if (ack.ok) confirmedRef.current.add(pending.tool)
    confirmRef.current?.(true)
    confirmRef.current = null
  }

  /** rewind to the run baseline — every agent action was one undo step */
  const undoAgentWork = () => {
    const last = [...turns].reverse().find((t) => t.role === 'assistant' && t.baseline !== undefined)
    if (!last?.baseline) return
    const store = useEditorStore.getState()
    const target = last.baseline
    while (useEditorStore.getState().past.length > target && useEditorStore.getState().past.length > 0) {
      store.undo()
    }
  }

  const stop = () => abortRef.current?.abort()

  return (
    <div className="flex flex-col h-full">
      <AppHeader icon={Sparkles} title="Canvix agent" onClose={onClose} />

      {/* Firebase AI Logic status — the honest badges (App Check,
          inference source per call) the competition rules ask for */}
      <div className="mx-3 mt-2 flex flex-wrap items-center gap-1.5" data-testid="agent-firebase-status">
        <span
          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
            appCheckOk === null
              ? 'bg-white/5 text-white/50'
              : appCheckOk
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-red-500/15 text-red-300'
          }`}
          title="Firebase App Check exchange state for this deployment"
        >
          {appCheckOk === null ? 'App Check…' : appCheckOk ? 'App Check OK' : 'App Check failed'}
        </span>
        {inferenceLog.length > 0 && (
          <>
            {(['on_device', 'in_cloud'] as const).map((path) => {
              const n = inferenceLog.filter((e) => e.path === path).length
              if (!n) return null
              return (
                <span
                  key={path}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                    path === 'on_device' ? 'bg-violet-500/15 text-violet-300' : 'bg-sky-500/15 text-sky-300'
                  }`}
                  title={`${n} Firebase AI Logic call(s) served ${path === 'on_device' ? 'on-device (Gemini Nano)' : 'in the cloud (Gemini)'}`}
                >
                  {path === 'on_device' ? `Nano ×${n}` : `Cloud ×${n}`}
                </span>
              )
            })}
            {(() => {
              const last = inferenceLog[inferenceLog.length - 1]
              return (
                <span className="px-1.5 py-0.5 rounded bg-white/5 text-white/40 text-[10px]" title="last inference call latency">
                  {last.ms}ms
                </span>
              )
            })()}
          </>
        )}
      </div>

      {/* thread */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto min-h-0 space-y-3 pr-0.5 px-3 py-3" data-testid="agent-thread">
        {turns.length === 0 && !busy && (
          <div className="pt-6 text-center">
            <div className="mx-auto mb-3 w-11 h-11 rounded-2xl bg-[#7630D7]/15 flex items-center justify-center">
              <Bot size={20} className="text-[#a78bfa]" />
            </div>
            <p className="text-[13px] font-bold text-white/90">Your design agent</p>
            <p className="text-[11px] text-white/40 mt-1 max-w-[240px] mx-auto">
              Describe what to build or change. The agent plans, edits real elements, validates against your brief, and can critique the result visually.
            </p>
            <div className="flex flex-wrap gap-1.5 justify-center mt-4">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => send(s)} className="px-2.5 py-1.5 rounded-full bg-white/5 hover:bg-white/10 text-[11px] text-white/70 transition-colors">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn, i) =>
          turn.role === 'user' ? (
            <div key={i} className="flex gap-2 justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[#7630D7] px-3 py-2 text-[12.5px] text-white leading-relaxed">
                {turn.content}
              </div>
              <div className="w-6 h-6 shrink-0 rounded-full bg-white/10 flex items-center justify-center">
                <User size={12} className="text-white/70" />
              </div>
            </div>
          ) : (
            <div key={i} className="flex gap-2">
              <div className="w-6 h-6 shrink-0 rounded-full bg-[#7630D7]/20 flex items-center justify-center">
                <Bot size={12} className="text-[#a78bfa]" />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                {turn.mode && (
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-white/40">
                    <Scissors size={10} /> {turn.mode} mode
                    {READ_ONLY_MODES.includes(turn.mode) && <span className="text-[#02C0CC]">· read-only</span>}
                  </div>
                )}
                {turn.steps && turn.steps.length > 0 && (
                  <details className="rounded-xl border border-white/8 bg-white/[0.03] overflow-hidden">
                    <summary className="px-3 py-2 text-[11px] font-semibold text-white/60 cursor-pointer flex items-center gap-1.5">
                      <ListChecks size={12} /> {turn.steps.length} steps · {turn.appliedActions ?? 0} actions{turn.intent ? ` · ${turn.intent}` : ''}
                    </summary>
                    <ol className="px-3 pb-2 space-y-1.5">
                      {turn.steps.map((s, j) => (
                        <li key={j} className="text-[11px] text-white/50 leading-relaxed">
                          <span className="text-white/80 font-mono">{s.tool}</span>
                          {s.thought && <span> — {s.thought}</span>}
                          {s.observation && <div className="text-white/40">{s.observation}</div>}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
                {turn.plan && turn.plan.length > 0 && (
                  <div className="rounded-xl border border-[#02C0CC]/25 bg-[#02C0CC]/8 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-[#02C0CC] mb-1">Proposed plan</p>
                    <ol className="space-y-0.5">
                      {turn.plan.map((p, j) => (
                        <li key={j} className="text-[11.5px] text-white/75">{j + 1}. {p}</li>
                      ))}
                    </ol>
                  </div>
                )}
                {turn.findings && turn.findings.length > 0 && (
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-white/50">Findings</p>
                    {turn.findings.slice(0, 8).map((f, j) => (
                      <div key={j} className="text-[11.5px] leading-relaxed">
                        <span
                          className={cn(
                            'inline-block px-1.5 rounded text-[10px] font-bold mr-1.5',
                            f.severity === 'P0' && 'bg-red-500/20 text-red-300',
                            f.severity === 'P1' && 'bg-amber-500/20 text-amber-300',
                            f.severity === 'P2' && 'bg-blue-500/20 text-blue-300',
                            f.severity === 'P3' && 'bg-white/10 text-white/50',
                          )}
                        >
                          {f.severity}
                        </span>
                        <span className="text-white/80">{f.issue}</span>
                        {f.fix && <span className="text-white/45"> → {f.fix}</span>}
                      </div>
                    ))}
                  </div>
                )}
                <div className="text-[12.5px] text-white/85 leading-relaxed whitespace-pre-wrap">{turn.content}</div>
                {/* v0.32.5: honest outcome tone — the P0 run's failures
                    rendered with the same emerald check as successes. A
                    disclosed failure gets the amber alert; only a clean
                    verification keeps the green check. */}
                {(() => {
                  const outcome = turnOutcome({ mode: turn.mode, verification: turn.verification, content: turn.content, appliedActions: turn.appliedActions })
                  if (!turn.verification && outcome !== 'failure') return null
                  if (outcome === 'failure') {
                    const status = turn.verification
                      ?? (turn.mode === 'create' || turn.mode === 'improve'
                        ? 'Run did not produce any design changes.'
                        : 'Run stopped without a verified outcome.')
                    return (
                      <div className="flex items-start gap-1.5 text-[11px] text-amber-300/90">
                        <ShieldAlert size={12} className="mt-0.5 shrink-0" />
                        <span>{status}</span>
                      </div>
                    )
                  }
                  return (
                    <div className="flex items-start gap-1.5 text-[11px] text-emerald-300/80">
                      <CheckCircle2 size={12} className="mt-0.5 shrink-0" />
                      <span>{turn.verification}</span>
                    </div>
                  )
                })()}
                {turn.usage && (
                  <div className="flex items-center gap-2 text-[10px] text-white/35">
                    <Gauge size={10} />
                    <span>
                      {turn.usage.turns} turns · {turn.usage.toolCalls} tools · {Math.round(turn.usage.elapsedMs / 1000)}s · {turn.usage.modelCalls} model calls{turn.usage.promptTokens !== undefined ? ` · ${((turn.usage.promptTokens + (turn.usage.completionTokens ?? 0)) / 1000).toFixed(1)}k tokens` : ''}
                    </span>
                  </div>
                )}
                {turn.appliedActions ? (
                  turn.baseline !== undefined && (
                    <button onClick={undoAgentWork} className="flex items-center gap-1 text-[11px] font-semibold text-white/50 hover:text-white transition-colors">
                      <Undo2 size={11} /> Undo agent work
                    </button>
                  )
                ) : null}
              </div>
            </div>
          ),
        )}

        {/* the live run */}
        {busy && (
          <div className="flex gap-2">
            <div className="w-6 h-6 shrink-0 rounded-full bg-[#7630D7]/20 flex items-center justify-center animate-pulse">
              <Bot size={12} className="text-[#a78bfa]" />
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              {liveMode && (
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-white/40">
                  <span>
                {liveMode} mode{liveIntent ? ` · ${liveIntent}` : ''}
              </span>
                  {liveSkills.map((s) => (
                    <span key={s} className="px-1.5 rounded bg-[#02C0CC]/10 text-[#02C0CC] normal-case">{s}</span>
                  ))}
                </div>
              )}
              {liveBrief && ((liveBrief.requiredTexts ?? []).length > 0 || (liveBrief.requiredColors ?? []).length > 0) && (
                <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-white/50 mb-1">Brief contract (exact)</p>
                  <div className="flex flex-wrap gap-1.5">
                    {(liveBrief.requiredTexts ?? []).map((t, i) => (
                      <span key={i} className="px-1.5 py-0.5 rounded bg-white/8 text-[10.5px] text-white/80 font-medium">&ldquo;{t.text}&rdquo;</span>
                    ))}
                    {(liveBrief.requiredColors ?? []).map((c, i) => (
                      <span key={i} className="px-1.5 py-0.5 rounded bg-white/8 text-[10.5px] text-white/80 font-mono flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: c.hex }} />
                        {c.hex.toUpperCase()}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {liveSteps.map((s, i) => (
                <div key={i} className="rounded-lg border border-white/8 bg-white/[0.02] px-2.5 py-1.5">
                  <div className="text-[11px] font-mono text-white/75">{s.tool}</div>
                  {s.thought && <div className="text-[10.5px] text-white/45">{s.thought}</div>}
                  {s.observation && <div className="text-[10.5px] text-emerald-300/70 mt-0.5">{s.observation}</div>}
                </div>
              ))}
              <div className="flex items-center gap-2 text-[11px] text-white/40">
                <Loader2 size={12} className="animate-spin" />
                {pendingConfirm ? 'Waiting for your approval…' : 'Working…'}
                {liveUsage && (
                  <span className="text-white/30">
                    · {liveUsage.toolCalls} tools · {Math.round(liveUsage.elapsedMs / 1000)}s
                  </span>
                )}
                <button onClick={stop} className="ml-auto flex items-center gap-1 px-2 h-6 rounded-full bg-red-500/15 text-red-300 text-[10.5px] font-semibold hover:bg-red-500/25 transition-colors">
                  <Square size={9} /> Stop
                </button>
              </div>
            </div>
          </div>
        )}

        {/* destructive confirmation */}
        {pendingConfirm && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5" data-testid="agent-confirm">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-amber-200 mb-1">
              <ShieldAlert size={13} /> Approve {pendingConfirm.tool.replace(/_/g, ' ')}?
            </div>
            <ul className="mb-2 space-y-0.5">
              {pendingConfirm.actions.map((a, i) => (
                <li key={i} className="text-[11px] text-amber-100/70">· {describeAction(a)}</li>
              ))}
            </ul>
            <div className="flex gap-2">
              <button onClick={() => resolveConfirm(true)} className="px-3 h-7 rounded-lg bg-amber-500 text-black text-[11.5px] font-bold hover:bg-amber-400 transition-colors">
                Approve once
              </button>
              <button onClick={() => resolveConfirm(false)} className="px-3 h-7 rounded-lg bg-white/10 text-white/80 text-[11.5px] font-semibold hover:bg-white/15 transition-colors">
                Decline
              </button>
            </div>
          </div>
        )}
      </div>

      {/* composer */}
      <div className="p-3 border-t border-white/5">
        {/* Firebase AI Logic: inference mode — auto (Nano first, cloud
            fallback), local-only (privacy — never leaves the device),
            cloud-only (strongest planner) */}
        <div className="flex items-center gap-1 mb-2" data-testid="agent-mode-selector">
          {([
            { id: 'auto', label: 'Auto', title: 'On-device Gemini Nano first, automatic cloud fallback' },
            { id: 'local-only', label: 'On-device', title: 'Privacy mode — prompts never leave this device; no cloud fallback' },
            { id: 'cloud-only', label: 'Cloud', title: 'Always the cloud Gemini model (strongest planner)' },
          ] as const).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setHybridMode(m.id)}
              title={m.title}
              aria-pressed={hybridMode === m.id}
              className={`px-2 h-6 rounded-full text-[10.5px] font-semibold transition-colors ${
                hybridMode === m.id
                  ? m.id === 'local-only'
                    ? 'bg-violet-500/25 text-violet-200 border border-violet-400/40'
                    : 'bg-[#7630D7]/25 text-[#c4b5fd] border border-[#7630D7]/50'
                  : 'text-white/40 hover:text-white/70 border border-transparent'
              }`}
            >
              {m.id === 'local-only' ? `🔒 ${m.label}` : m.label}
            </button>
          ))}
          <span className="ml-auto text-[10px] text-white/25 truncate">Firebase AI Logic · Gemini</span>
        </div>
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send(input)
              }
            }}
            rows={1}
            placeholder="Describe what to design or change — the agent figures out the rest…"
            className="flex-1 resize-none max-h-28 rounded-xl bg-white/[0.05] border border-white/10 px-3 py-2 text-[12.5px] text-white placeholder:text-white/30 outline-none focus:border-[#7630D7]"
            data-testid="agent-input"
          />
          <button
            onClick={() => send(input)}
            disabled={busy || !input.trim()}
            className="w-9 h-9 shrink-0 rounded-xl bg-[#7630D7] flex items-center justify-center text-white disabled:opacity-30 transition-opacity"
            aria-label="Send"
            data-testid="agent-send"
          >
            <Send size={15} />
          </button>
        </div>
        <div className="flex items-center justify-between mt-1.5 text-[10px] text-white/30">
          <div className="flex items-center gap-2 min-w-0">
            {/* v0.34.2 · AUTO-DELETE: optional pre-approval of the destructive tools */}
            <button
              type="button"
              role="switch"
              aria-checked={autoDelete}
              onClick={() => setAutoDelete((v) => !v)}
              title="When on, the agent may delete elements and pages without asking for approval each time. Off by default. Undo agent work and version history remain the safety net."
              data-testid="agent-autodelete"
              className={`flex items-center gap-1.5 px-2 h-5 rounded-full border transition-colors shrink-0 ${
                autoDelete
                  ? 'bg-red-500/20 border-red-400/40 text-red-200'
                  : 'border-white/10 text-white/40 hover:text-white/70'
              }`}
            >
              <span
                className={`w-3.5 h-2 rounded-full transition-colors ${autoDelete ? 'bg-red-400/80' : 'bg-white/15'}`}
              />
              Auto-delete
            </button>
            <span className="truncate hidden sm:inline">
              Firebase AI Logic · maps the canvas, plans geometry, builds, checks, verifies — in your browser
            </span>
          </div>
          {canUndo && <span className="shrink-0">Undo available</span>}
        </div>
      </div>
    </div>
  )
}
