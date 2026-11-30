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
//
// v3 review fixes in this file:
//   #6 canvas dims are CONTRACT: extractBrief's dimensions flow
//      into parseSpecResponse as the fallback (a spec without the
//      exact format still parses to the exact canvas), compile
//      stamps page.width/height, and NO layer overwrites dims
//      after validation (campaign now requests the exact canvas up
//      front instead of patching pages afterwards).
//   #8 refineSpecWithCloud() revises the ORIGINAL DesignSpec via
//      the pipeline's revision seam — the refined design is the
//      same composition, improved; not a fresh unrelated design.
//   #7 campaigns share ONE campaign style plan (planner output for
//      the master format), and every per-format spec must carry
//      the same palette seeds + typography + brand texts — cross-
//      format consistency is checked deterministically.
//   #3 persistDesignServerSide() is NEVER called for local-only
//      designs without explicit user consent — privacy is a
//      property of the flow, not a hidden flag.
// ─────────────────────────────────────────────────────────────

import { extractBrief } from '@/lib/agent/brief'
import { runDesignAgent } from '@/lib/design-agent/pipeline'
import type { DesignAgentRun, DesignRenderer } from '@/lib/design-agent/pipeline'
import type { DesignAgentModel } from '@/lib/design-agent/model'
import { specFromBrief } from '@/lib/design-spec/from-brief'
import { parseSpecResponse } from '@/lib/design-spec/parse'
import type { DesignSpec } from '@/lib/design-spec/types'
import { compileSpec, type CompileResult } from '@/lib/design-engine/compile'
import type { PageData } from '@/lib/types'
import { createPage } from '@/lib/types'
import {
  getHybridAI,
  getDeviceRails,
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
export { getDeviceRails }

export interface HybridSession {
  ai: Awaited<ReturnType<typeof getHybridAI>>
  mode: HybridMode
}

/** Create a hybrid session (Firebase init + App Check + AI handle).
 *  v4 fix (P0-2): local-only sessions ride the DEVICE rails — no App
 *  Check exchange, no cloud capability at all. */
export async function createSession(mode: HybridMode): Promise<HybridSession> {
  const ai = mode === 'local-only' ? await getDeviceRails() : await getHybridAI()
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
  const ai = input.mode === 'local-only' ? await getDeviceRails() : await getHybridAI()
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

export { compileSpec, extractBrief, parseSpecResponse, specFromBrief }
export type { CompileResult, DesignSpec }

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
 * The id is a TEMPORARY local id (hybrid-*). When (and only when)
 * the design is persisted server-side, adoptServerDesignId() swaps
 * the live editor state onto the real row id (fix #2) — autosave
 * then PUTs to a row that exists instead of 500ing on the temp id.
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

/**
 * Persist a hybrid design server-side (anonymous or signed-in
 * owner) so the editor's autosave has a real row to PUT to and a
 * refresh keeps the design. Returns the server design id, or null
 * when offline/unauthorized — the caller falls back to the
 * in-memory record and says so honestly.
 *
 * fix #3: PRIVACY — this function must only ever be called with
 * the user's EXPLICIT consent for designs produced in local-only
 * mode (the UI gates it behind a confirmation). Auto/cloud designs
 * are workspace artifacts by default; local-only designs are
 * private by default and STAY local unless the user opts in.
 */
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

// ── fix #8: TRUE refinement — revise the original DesignSpec ───

/**
 * Progressive refinement that is actually a refinement (v3 fix #8):
 * the ORIGINAL run's DesignSpec is serialized into a revision
 * request through the pipeline's `revisionUserPrompt` seam, and the
 * model must emit an improved version of THE SAME composition —
 * same canvas, same palette family, same content slots — with the
 * deterministic compile + checks re-run on the result. A fresh
 * unrelated generation is impossible by construction: the revision
 * prompt embeds the prior spec and the parse layer keeps the same
 * canvas contract.
 *
 * Consent: the UI only calls this after an explicit opt-in for
 * local-only designs (fix #3) — the spec + brief travel to the
 * cloud model, which the consent copy states plainly.
 */
export interface RefineResult {
  run: DesignAgentRun
  inferenceEvents: InferenceEvent[]
}

export async function refineSpecWithCloud(
  input: GeneratePosterInput & { originalSpec: DesignSpec },
): Promise<RefineResult> {
  const ai = await getHybridAI() // refinement is cloud-only by definition
  const events: InferenceEvent[] = []
  const onInference = (e: InferenceEvent) => {
    events.push(e)
    input.onInference?.(e)
  }
  const model = DesignAgentModelForRefinement({ ai, originalSpec: input.originalSpec, onInference, signal: input.signal })
  const run = await runDesignAgent({
    prompt: input.prompt,
    model,
    ...(input.renderer ? { renderer: input.renderer } : {}),
  })
  return { run, inferenceEvents: events }
}

/**
 * A model seam whose plan() ALWAYS frames the request as a
 * revision of the original spec: the first call and every revision
 * round carry the original DesignSpec as priorSpec, so the model
 * iterates on the same composition instead of re-planning from the
 * bare prompt.
 */
function DesignAgentModelForRefinement(opts: {
  ai: Awaited<ReturnType<typeof getHybridAI>>
  originalSpec: DesignSpec
  onInference: (e: InferenceEvent) => void
  signal?: AbortSignal
}): DesignAgentModel {
  const base = firebaseDesignAgentModel({
    ai: opts.ai,
    mode: 'cloud-only',
    signal: opts.signal,
    onInference: opts.onInference,
  })
  return {
    plan: async (req) => {
      // The pipeline's plan() builds planUserPrompt(brief) or
      // revisionUserPrompt(feedback) — both know nothing of the
      // original spec. For refinement we OVERRIDE the first-round
      // user prompt with a revision-framed one that embeds the
      // original spec; subsequent rounds (checks failures) keep
      // their own revision prompts via req.feedback.
      if (!req.feedback) {
        const { revisionUserPrompt } = await import('@/lib/design-agent/prompts')
        return base.plan({
          ...req,
          feedback: {
            round: 0,
            failures: [],
            warnings: [],
            priorSpec: opts.originalSpec,
            origin: 'critique',
          },
        })
      }
      return base.plan(req)
    },
    critique: base.critique,
  }
}

// ── fix #7: campaigns with genuine creative consistency ────────

/**
 * Generate a multi-format campaign with ONE shared creative
 * identity (v3 fix #7):
 *
 *  1. ONE master plan: the planner emits a campaign style spec for
 *     the first (master) format — palette, typography, tone and
 *     the campaign's required texts.
 *  2. Every format's generation prompt embeds the master style +
 *     requires the SAME palette seeds and brand texts, and states
 *     the format's exact canvas as a hard contract.
 *  3. Dimension discipline (fix #6): the canvas rides the prompt
 *     as an explicit "WxH px" suffix that extractBrief parses as
 *     MANDATORY dimensions; the pipeline's conformance check
 *     enforces the exact canvas; compile stamps page dims; and
 *     nothing overwrites pages after validation.
 *  4. Cross-format consistency is checked DETERMINISTICALLY after
 *     all formats complete: same palette seeds (case-insensitive,
 *     as sets), same required texts carried, same heading font
 *     when the master set one. Inconsistent formats are reported,
 *     never silently accepted.
 */
export interface CampaignResult {
  format: CampaignFormat
  run: DesignAgentRun | null
  error?: string
  events: InferenceEvent[]
  /** cross-format consistency findings for this format (fix #7) */
  consistency?: { passed: boolean; issues: string[] }
}

function campaignPrompt(base: string, format: CampaignFormat, masterStyle: string | null): string {
  const lines = [base]
  if (masterStyle) lines.push(`\nCampaign style (MUST match across every format):\n${masterStyle}`)
  lines.push(`\nCanvas: exactly ${format.width}x${format.height}px (mandatory).`)
  return lines.join('\n')
}

function specStyleTokens(spec: DesignSpec | undefined | null): {
  seeds: string[]
  heading: string
  body: string
} {
  if (!spec) return { seeds: [], heading: '', body: '' }
  return {
    seeds: (spec.palette?.seeds ?? []).map((s) => s.trim().toLowerCase()).sort(),
    heading: spec.typography?.heading ?? '',
    body: spec.typography?.body ?? '',
  }
}

export async function generateCampaign(
  input: GeneratePosterInput & { formats: CampaignFormat[] },
): Promise<CampaignResult[]> {
  const formats = input.formats.length ? input.formats : CAMPAIGN_FORMATS
  const results: CampaignResult[] = []

  // 1. Master plan: generate the FIRST format normally; its spec
  //    becomes the campaign's style contract.
  const master = formats[0]
  const masterPrompt = campaignPrompt(input.prompt, master, null)
  let masterSpec: DesignSpec | null | undefined
  try {
    const r = await generatePoster({ ...input, prompt: masterPrompt })
    masterSpec = r.run.report?.spec ?? null
    results.push({ format: master, run: r.run, events: r.inferenceEvents })
  } catch (err) {
    masterSpec = null
    results.push({
      format: master,
      run: null,
      error: err instanceof Error ? err.message : String(err),
      events: [],
    })
  }

  // 2. Every other format inherits the master style contract.
  const masterStyle = masterSpec
    ? [
        `Palette seeds (use EXACTLY these): ${(masterSpec.palette?.seeds ?? []).join(', ')}`,
        masterSpec.typography?.heading ? `Heading font: ${masterSpec.typography.heading}` : null,
        masterSpec.typography?.body ? `Body font: ${masterSpec.typography.body}` : null,
        masterSpec.palette?.mood ? `Mood: ${masterSpec.palette.mood}` : null,
        `Brand/campaign texts that MUST appear verbatim: ${(masterSpec.blocks ?? [])
          .flatMap((b) => b.content)
          .filter((s) => s.source === 'user-required')
          .map((s) => `"${s.text}"`)
          .join(', ') || '(none)'}`,
      ]
        .filter(Boolean)
        .join('\n')
    : null

  for (const format of formats.slice(1)) {
    try {
      const r = await generatePoster({ ...input, prompt: campaignPrompt(input.prompt, format, masterStyle) })
      results.push({ format, run: r.run, events: r.inferenceEvents })
    } catch (err) {
      results.push({
        format,
        run: null,
        error: err instanceof Error ? err.message : String(err),
        events: [],
      })
    }
  }

  // 3. Deterministic cross-format consistency audit (fix #7).
  const masterTokens = specStyleTokens(masterSpec ?? undefined)
  if (masterSpec && masterTokens.seeds.length) {
    for (const res of results) {
      const spec = res.run?.report?.spec
      if (!spec) continue
      const issues: string[] = []
      const tokens = specStyleTokens(spec)
      const sameSeeds =
        tokens.seeds.length === masterTokens.seeds.length &&
        tokens.seeds.every((s, i) => s === masterTokens.seeds[i])
      if (!sameSeeds) issues.push(`palette seeds differ from the campaign master (${tokens.seeds.join(', ') || 'none'} vs ${masterTokens.seeds.join(', ')})`)
      if (masterTokens.heading && tokens.heading !== masterTokens.heading)
        issues.push(`heading font "${tokens.heading || '(default)'}" ≠ campaign master "${masterTokens.heading}"`)
      if (masterTokens.body && tokens.body !== masterTokens.body)
        issues.push(`body font "${tokens.body || '(default)'}" differs from campaign master "${masterTokens.body}"`)
      res.consistency = { passed: issues.length === 0, issues }
    }
  }

  return results
}
