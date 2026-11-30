// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — the orchestration layer the /hybrid UI calls.
//
// One function per user-visible capability, each with honest
// outcomes: every result reports which inference path served it
// (from real SDK responses), and failures are surfaced, never
// papered over with simulated success.
//
// generatePoster() runs the FULL DesignAgent pipeline on hybrid
// rails: brief extraction (deterministic) → planner (Firebase AI
// Logic, structured output) → spec parse/coercion (deterministic)
// → compile + checks (deterministic) → bounded revision when the
// checks fail. The deterministic layers are Canvix's pre-existing
// anti-hallucination system, reused unchanged.
// ─────────────────────────────────────────────────────────────

import { extractBrief } from '@/lib/agent/brief'
import { runDesignAgent } from '@/lib/design-agent/pipeline'
import type { DesignAgentRun, DesignRenderer } from '@/lib/design-agent/pipeline'
import type { DesignAgentModel } from '@/lib/design-agent/model'
import { specFromBrief } from '@/lib/design-spec/from-brief'
import { compileSpec, type CompileResult } from '@/lib/design-engine/compile'
import type { PageData } from '@/lib/types'
import { createPage } from '@/lib/types'
import {
  getHybridAI,
  readFirebaseConfig,
  probeDeviceModel,
  subscribeAppCheckState,
  getAppCheckState,
  type DeviceModelStatus,
  type AppCheckState,
} from './firebase-client'
import {
  firebaseDesignAgentModel,
  planSteps,
  rewriteText,
  translateText,
  runSelfTest,
  type HybridMode,
  type InferenceEvent,
  type InferencePath,
} from './ai-logic-adapter'

export type { HybridMode, InferenceEvent, InferencePath }
export type { DesignAgentRun }

export interface HybridSession {
  ai: Awaited<ReturnType<typeof getHybridAI>>
  mode: HybridMode
}

/** Create a hybrid session (Firebase init + App Check + AI handle). */
export async function createSession(mode: HybridMode): Promise<HybridSession> {
  const ai = await getHybridAI()
  return { ai, mode }
}

export interface GeneratePosterInput {
  prompt: string
  mode: HybridMode
  signal?: AbortSignal
  onInference?: (event: InferenceEvent) => void
  /** visual-verification renderer (SVG→PNG of the real page) */
  renderer?: DesignRenderer
}

export interface GeneratePosterResult {
  run: DesignAgentRun
  inferenceEvents: InferenceEvent[]
  /** True when every model call served on-device. */
  allLocal: boolean
}

/**
 * The flagship workflow: prompt → validated, editable design.
 * Reuses the entire DesignAgent pipeline with the Firebase adapter
 * as the model seam. Privacy: in 'local-only' mode the SDK is
 * configured ONLY_ON_DEVICE — the prompt never leaves the device;
 * if the device model is missing, the run fails honestly.
 */
export async function generatePoster(input: GeneratePosterInput): Promise<GeneratePosterResult> {
  const ai = await getHybridAI()
  const events: InferenceEvent[] = []
  const onInference = (e: InferenceEvent) => {
    events.push(e)
    input.onInference?.(e)
  }
  const model: DesignAgentModel = firebaseDesignAgentModel({
    ai,
    mode: input.mode,
    signal: input.signal,
    onInference,
  })
  // Cancellation (v2 review defect): the pipeline's signal is read
  // LIVE — a {aborted} snapshot taken here would freeze the cancel
  // state at call time and a later Stop press would be ignored.
  // This getter object forwards to the real AbortSignal on every
  // check; the SDK call itself receives the raw signal for
  // mid-flight network cancellation.
  const liveSignal = input.signal
    ? ({
        get aborted() {
          return input.signal!.aborted
        },
      } as { aborted: boolean })
    : undefined
  const run = await runDesignAgent({
    prompt: input.prompt,
    model,
    signal: liveSignal,
    ...(input.renderer ? { renderer: input.renderer } : {}),
  })
  return {
    run,
    inferenceEvents: events,
    allLocal: events.length > 0 && events.every((e) => e.path === 'on_device'),
  }
}

/** Re-run the deterministic path with NO model at all — Canvix's
 *  model-free fallback, exposed in the UI as the offline-safe
 *  "deterministic draft" when the device model is unavailable and
 *  cloud is not allowed. Honest: labeled as not AI-generated. */
export function deterministicDraft(prompt: string, pageWidth?: number, pageHeight?: number): {
  pages: PageData[]
  compile: CompileResult
} {
  const brief = extractBrief(prompt, pageWidth, pageHeight)
  const spec = specFromBrief(brief)
  const compiled = compileSpec(spec)
  return { pages: compiled.pages, compile: compiled }
}

export { compileSpec }
export type { CompileResult }

/** A blank single page for offline manual editing. */
export function blankPage(): PageData {
  return createPage()
}

export { rewriteText, translateText, planSteps, runSelfTest }
export { readFirebaseConfig, probeDeviceModel, subscribeAppCheckState, getAppCheckState }
export type { DeviceModelStatus, AppCheckState }

// ── helpers for the UI ─────────────────────────────────────────

/**
 * Build an in-memory DesignRecord and hand it to the full editor
 * via the app store — the "editable AI-generated design" bridge.
 * No DB round-trip: the design opens instantly and the user can
 * save it from the editor if they want a shareable id.
 */
export function toDesignRecord(
  pages: PageData[],
  name: string,
  width: number,
  height: number,
): {
  id: string
  name: string
  width: number
  height: number
  pages: PageData[]
  source: string
  createdAt: string
  updatedAt: string
} {
  const now = new Date().toISOString()
  return {
    id: `hybrid-${Date.now().toString(36)}`,
    name,
    width,
    height,
    pages,
    source: 'hybrid',
    createdAt: now,
    updatedAt: now,
  }
}

// ═══════════════════════════════════════════════════════════════
// Competition-grade capabilities (v2, 30 Nov 2026)
// ═══════════════════════════════════════════════════════════════

/** Campaign formats — each becomes one design in one shared run. */
export interface CampaignFormat {
  id: string
  label: string
  width: number
  height: number
}

export const CAMPAIGN_FORMATS: CampaignFormat[] = [
  { id: 'instagram-post', label: 'Instagram post', width: 1080, height: 1080 },
  { id: 'instagram-story', label: 'Instagram story', width: 1080, height: 1920 },
  { id: 'web-banner', label: 'Web banner', width: 1200, height: 628 },
]

/** The brand kit — a small, LOCAL-ONLY piece of user context. */
export interface BrandKit {
  name: string
  /** hex colors, #RRGGBB */
  colors: string[]
  /** font family names (matched against the editor catalog at compile) */
  headingFont: string
  bodyFont: string
  /** free-text tone/context, prepended to every prompt in this workspace */
  context: string
}

const BRAND_KIT_KEY = 'canvix-hybrid-brand-kit-v1'

export function loadBrandKit(): BrandKit | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(BRAND_KIT_KEY)
    if (!raw) return null
    const kit = JSON.parse(raw) as Partial<BrandKit>
    if (typeof kit.name !== 'string') return null
    return {
      name: kit.name || '',
      colors: Array.isArray(kit.colors)
        ? kit.colors.filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)).slice(0, 4)
        : [],
      headingFont: typeof kit.headingFont === 'string' ? kit.headingFont : '',
      bodyFont: typeof kit.bodyFont === 'string' ? kit.bodyFont : '',
      context: typeof kit.context === 'string' ? kit.context : '',
    }
  } catch {
    return null
  }
}

export function saveBrandKit(kit: BrandKit): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(BRAND_KIT_KEY, JSON.stringify(kit))
}

export const DEFAULT_BRAND_KIT: BrandKit = {
  name: '',
  colors: [],
  headingFont: '',
  bodyFont: '',
  context: '',
}

/** Compose the effective prompt: brand context + colors + the user
 *  brief, deterministically (no model round-trip, no leakage — this
 *  runs in the same process that will send the prompt to whichever
 *  path the user selected). */
export function applyBrandToPrompt(prompt: string, kit: BrandKit | null): string {
  if (!kit) return prompt
  const parts: string[] = []
  if (kit.context?.trim()) parts.push(kit.context.trim())
  if (kit.colors.length) parts.push(`Use exactly these brand colors: ${kit.colors.join(', ')}`)
  if (kit.headingFont) parts.push(`Heading font: ${kit.headingFont}`)
  if (kit.bodyFont) parts.push(`Body font: ${kit.bodyFont}`)
  if (!parts.length) return prompt
  return `${prompt}\n\nBrand requirements: ${parts.join('. ')}.`
}

/** Local history entry — persists in localStorage (never the cloud). */
export interface HybridHistoryEntry {
  id: string
  name: string
  width: number
  height: number
  pages: PageData[]
  source: HybridMode | 'deterministic' | 'blank'
  createdAt: string
  /** every inference event the run produced (evidence, kept local) */
  events: InferenceEvent[]
  outcome: string
}

const HISTORY_KEY = 'canvix-hybrid-history-v1'
const HISTORY_MAX = 24

export function loadHistory(): HybridHistoryEntry[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw) as HybridHistoryEntry[]
    if (!Array.isArray(arr)) return []
    return arr.filter(
      (e) => e && typeof e.id === 'string' && Array.isArray(e.pages) && typeof e.name === 'string',
    )
  } catch {
    return []
  }
}

export function saveHistoryEntry(entry: HybridHistoryEntry): HybridHistoryEntry[] {
  const all = [entry, ...loadHistory().filter((e) => e.id !== entry.id)].slice(0, HISTORY_MAX)
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(all))
    } catch {
      /* storage full — history is best-effort, the session keeps working */
    }
  }
  return all
}

export function deleteHistoryEntry(id: string): HybridHistoryEntry[] {
  const all = loadHistory().filter((e) => e.id !== id)
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(all))
    } catch {
      /* best-effort */
    }
  }
  return all
}

/** Persist a hybrid design server-side (anonymous or signed-in
 *  owner) so the editor's autosave has a real row to PUT to and a
 *  refresh keeps the design. Returns the server design id, or null
 *  when offline/unauthorized — the caller falls back to the
 *  in-memory record and says so honestly. */
export async function persistDesignServerSide(
  rec: ReturnType<typeof toDesignRecord>,
): Promise<string | null> {
  if (typeof window === 'undefined') return null
  try {
    const res = await fetch('/api/designs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: rec.name,
        width: rec.width,
        height: rec.height,
        pages: rec.pages,
        source: 'hybrid',
      }),
    })
    if (!res.ok) return null
    const created = (await res.json()) as { id?: string }
    return typeof created.id === 'string' ? created.id : null
  } catch {
    return null // offline — the in-memory record is the truth
  }
}

/**
 * The visual-verification renderer: rasterize the REAL compiled
 * page (exportPageToSVG → canvas → PNG data URL). Used by the
 * pipeline's critique seam on the paths that support image input
 * (cloud always; on-device through the multimodal Prompt API when
 * the installed Chrome supports it). Returns null when DOM/canvas
 * rasterization is unavailable (SSR, tests) — the pipeline then
 * discloses "visual verification unavailable", never fake.
 */
export function createSvgRenderer(): DesignRenderer | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  return {
    async render(pages, _spec) {
      try {
        const { exportPageToSVG } = await import('@/lib/svg-export')
        const page = pages[0]
        if (!page) return null
        const svg = exportPageToSVG(page, page.width ?? 1080, page.height ?? 1080)
        const img = new Image()
        const loaded = new Promise<void>((resolve, reject) => {
          img.onload = () => resolve()
          img.onerror = () => reject(new Error('rasterize failed'))
        })
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
        await loaded
        const canvas = document.createElement('canvas')
        // Cap the critique image at ~768px on the long edge: enough
        // detail for layout/color/typography review, small enough
        // for the device model's 9216-token input budget.
        const scale = Math.min(1, 768 / Math.max(img.width || 1, img.height || 1))
        canvas.width = Math.max(1, Math.round((img.width || 1) * scale))
        canvas.height = Math.max(1, Math.round((img.height || 1) * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) return null
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        return { image: canvas.toDataURL('image/png') }
      } catch {
        return null
      }
    },
  }
}

/**
 * Progressive refinement: re-run the pipeline on the SAME prompt
 * with cloud-only mode (explicit user consent recorded in the UI).
 * The original run is preserved; the result carries both for an
 * honest side-by-side comparison.
 */
export interface RefineResult {
  run: DesignAgentRun
  inferenceEvents: InferenceEvent[]
}

export async function refineWithCloud(input: GeneratePosterInput): Promise<RefineResult> {
  // Explicit consent gate lives in the UI (checkbox before the
  // button enables); this function is only ever called with it.
  return generatePoster({ ...input, mode: 'cloud-only' })
}

/**
 * Generate a multi-format campaign: one logical prompt → several
 * designs, each format its own full pipeline run, brand context
 * applied to every prompt. Honest per-format results — a format can
 * fail its checks while others pass; each result stands alone.
 */
export interface CampaignResult {
  format: CampaignFormat
  run: DesignAgentRun | null
  error?: string
  events: InferenceEvent[]
}

export async function generateCampaign(
  input: GeneratePosterInput & { formats: CampaignFormat[] },
): Promise<CampaignResult[]> {
  const results: CampaignResult[] = []
  for (const format of input.formats) {
    // dimension hint rides the prompt (extractBrief parses
    // "1080x1920"-style suffixes); the compile step clamps to the
    // format's exact canvas.
    const withDims = `${input.prompt}\n\nCanvas: ${format.width}x${format.height}px.`
    try {
      const r = await generatePoster({
        ...input,
        prompt: withDims,
        onInference: input.onInference,
      })
      // Clamp/confirm the compiled pages to the requested format —
      // the pipeline may have picked a default; the campaign
      // guarantees the format the user asked for.
      const pages = r.run.pages?.length ? r.run.pages : []
      const fixed = pages.map((p) => ({
        ...p,
        width: format.width,
        height: format.height,
      }))
      results.push({
        format,
        run: fixed.length ? { ...r.run, pages: fixed } : r.run,
        events: r.inferenceEvents,
      })
    } catch (err) {
      results.push({
        format,
        run: null,
        error: err instanceof Error ? err.message : String(err),
        events: [],
      })
    }
  }
  return results
}
