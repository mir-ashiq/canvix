// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — Firebase AI Logic adapter for the DesignAgent.
//
// Implements the DesignAgentModel seam (src/lib/design-agent/
// model.ts) on top of Firebase AI Logic hybrid inference:
//
//   plan()     → getGenerativeModel(hybrid, DesignSpec schema)
//   critique() → NOT implemented (visual critique is optional in
//                the pipeline; the deterministic compile checks run
//                unchanged and the run report discloses that the
//                visual pass was unavailable — never faked).
//
// Inference modes (rules requirement: automatic cloud fallback +
// local-only privacy mode):
//   'auto'        → InferenceMode.PREFER_ON_DEVICE (on-device when
//                   available, cloud otherwise — the SDK reports
//                   which one served each response)
//   'local-only'  → InferenceMode.ONLY_ON_DEVICE. Privacy mode: the
//                   prompt NEVER leaves the device. If the device
//                   model is unavailable, the call FAILS loudly —
//                   it does not silently fall back to the cloud.
//   'cloud-only'  → InferenceMode.ONLY_IN_CLOUD (the strongest
//                   model path; used for judging convenience and
//                   when the device model is mid-download).
//
// Honest reporting: every generateContent response carries
// response.inferenceSource ('on_device' | 'in_cloud'). The adapter
// records the last observed sources so the UI can show an accurate
// "ran locally / ran in cloud" indicator derived from REAL SDK
// responses, not guesses.
//
// The pipeline NEVER trusts model text: parseSpecResponse coerces
// and validates the JSON deterministically; compileSpec re-checks
// every page (exact texts, contrast, overlap, fit). See
// docs/HYBRID-ARCHITECTURE.md.
// ─────────────────────────────────────────────────────────────

import type { DesignAgentModel, PlanRequest } from '@/lib/design-agent/model'
import { PLANNER_SYSTEM, planUserPrompt, revisionUserPrompt } from '@/lib/design-agent/prompts'
import { DESIGN_SPEC_SCHEMA, REWRITE_PROMPT, TRANSLATE_PROMPT, PLAN_PROMPT, REWRITE_SCHEMA, TRANSLATE_SCHEMA, PLAN_SCHEMA } from './design-spec-schema'
import type { HybridAI } from './firebase-client'

export type { HybridAI } from './firebase-client'

/** Which inference path a request actually used (from the SDK). */
export type InferencePath = 'on_device' | 'in_cloud'

/** User-selectable inference policy for the hybrid edition. */
export type HybridMode = 'auto' | 'local-only' | 'cloud-only'

/** Per-call record so the UI can display the truth. */
export interface InferenceEvent {
  at: number
  path: InferencePath
  /** which logical operation produced this call */
  op: 'plan' | 'revision' | 'rewrite' | 'translate' | 'plan-steps'
  ok: boolean
}

export interface HybridModelOptions {
  mode: HybridMode
  /** The AI instance from getHybridAI(). */
  ai: HybridAI
  /** AbortSignal for the whole run. */
  signal?: AbortSignal
  /** Observes real inference sources as responses arrive. */
  onInference?: (event: InferenceEvent) => void
  /** Cloud model override (default: SDK's gemini-3.5-flash-lite). */
  cloudModel?: string
}

// ── minimal structural types for the SDK surface we consume ───
// (kept local so the SDK's full type surface cannot leak into the
// pipeline; the real objects come from firebase/ai at runtime)

interface SdkGenerateContentResponse {
  text: () => string
  inferenceSource?: 'on_device' | 'in_cloud'
}

interface SdkGenerativeModel {
  generateContent(
    request: string | Array<string | { text: string }>,
    options?: { signal?: AbortSignal },
  ): Promise<{ response: SdkGenerateContentResponse }>
  initializeDeviceModel(onDownloadProgress?: (progressValue: number) => void): Promise<void>
}

interface SdkGetGenerativeModel {
  (ai: HybridAI, params: Record<string, unknown>): SdkGenerativeModel
}

interface SdkInferenceMode {
  PREFER_ON_DEVICE: 'prefer_on_device'
  ONLY_ON_DEVICE: 'only_on_device'
  ONLY_IN_CLOUD: 'only_in_cloud'
  PREFER_IN_CLOUD: 'prefer_in_cloud'
}

const SDK_MODE: Record<HybridMode, keyof SdkInferenceMode> = {
  auto: 'PREFER_ON_DEVICE',
  'local-only': 'ONLY_ON_DEVICE',
  'cloud-only': 'ONLY_IN_CLOUD',
}

/** Lazily loaded SDK module (singleton per page load). */
let sdkPromise: Promise<{
  getGenerativeModel: SdkGetGenerativeModel
  InferenceMode: SdkInferenceMode
}> | null = null

async function loadSdk() {
  if (!sdkPromise) {
    sdkPromise = import('firebase/ai').then((m) => ({
      getGenerativeModel: m.getGenerativeModel as unknown as SdkGetGenerativeModel,
      InferenceMode: m.InferenceMode as unknown as SdkInferenceMode,
    }))
  }
  return sdkPromise
}

function recordSource(
  opts: HybridModelOptions,
  op: InferenceEvent['op'],
  response: SdkGenerateContentResponse,
  ok: boolean,
) {
  const path: InferencePath = response.inferenceSource === 'on_device' ? 'on_device' : 'in_cloud'
  opts.onInference?.({ at: Date.now(), path, op, ok })
  return path
}

/**
 * A DesignAgentModel backed by Firebase AI Logic hybrid inference.
 * Mirrors src/lib/design-agent/byok-adapter.ts (the ZAI/OpenAI
 * seam) — same interface, different inference rails.
 */
export function firebaseDesignAgentModel(opts: HybridModelOptions): DesignAgentModel {
  async function plan(req: PlanRequest): Promise<string> {
    const { getGenerativeModel, InferenceMode } = await loadSdk()
    const model = getGenerativeModel(opts.ai, {
      mode: InferenceMode[SDK_MODE[opts.mode]],
      inCloudParams: {
        ...(opts.cloudModel ? { model: opts.cloudModel } : {}),
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: DESIGN_SPEC_SCHEMA,
          temperature: 0.7,
        },
      },
      onDeviceParams: {
        promptOptions: { responseConstraint: DESIGN_SPEC_SCHEMA },
        createOptions: {
          initialPrompts: [{ role: 'system', content: [{ type: 'text', value: PLANNER_SYSTEM }] }],
        },
      },
    })
    const user = req.feedback ? revisionUserPrompt(req.feedback) : planUserPrompt(req.brief)
    const { response } = await model.generateContent(user, { signal: opts.signal })
    const text = response.text()
    recordSource(opts, req.feedback ? 'revision' : 'plan', response, text.length > 0)
    return text
  }

  return { plan }
}

// ── small text tools (rewrite / translate / plan-steps) ────────
// These use the same hybrid rails with smaller schemas — ideal
// on-device workloads (short in/out). Like plan(), their output is
// re-validated deterministically by the caller before any use.

export interface TextToolResult<T> {
  value: T | null
  path: InferencePath | null
  error?: string
}

async function runStructuredTool<T>(
  opts: HybridModelOptions,
  op: InferenceEvent['op'],
  schema: unknown,
  prompt: string,
  parse: (raw: string) => T | null,
): Promise<TextToolResult<T>> {
  const { getGenerativeModel, InferenceMode } = await loadSdk()
  const model = getGenerativeModel(opts.ai, {
    mode: InferenceMode[SDK_MODE[opts.mode]],
    inCloudParams: {
      ...(opts.cloudModel ? { model: opts.cloudModel } : {}),
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema },
    },
    onDeviceParams: { promptOptions: { responseConstraint: schema } },
  })
  try {
    const { response } = await model.generateContent(prompt, { signal: opts.signal })
    const raw = response.text()
    const value = parse(raw)
    recordSource(opts, op, response, value !== null)
    return { value, path: response.inferenceSource === 'on_device' ? 'on_device' : 'in_cloud' }
  } catch (err) {
    return {
      value: null,
      path: null,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function rewriteText(opts: HybridModelOptions, input: string) {
  return runStructuredTool<{ text: string; tone: string }>(
    opts,
    'rewrite',
    REWRITE_SCHEMA,
    REWRITE_PROMPT(input),
    (raw) => {
      try {
        const obj = JSON.parse(raw) as { text?: unknown; tone?: unknown }
        if (typeof obj.text !== 'string' || !obj.text.trim()) return null
        return { text: obj.text, tone: typeof obj.tone === 'string' ? obj.tone : 'clearer' }
      } catch {
        return null
      }
    },
  )
}

export function translateText(opts: HybridModelOptions, text: string, targetLanguage: string, languageName: string) {
  return runStructuredTool<{ text: string; targetLanguage: string }>(
    opts,
    'translate',
    TRANSLATE_SCHEMA,
    TRANSLATE_PROMPT(text, targetLanguage, languageName),
    (raw) => {
      try {
        const obj = JSON.parse(raw) as { text?: unknown }
        if (typeof obj.text !== 'string' || !obj.text.trim()) return null
        return { text: obj.text, targetLanguage }
      } catch {
        return null
      }
    },
  )
}

export function planSteps(opts: HybridModelOptions, request: string) {
  return runStructuredTool<string[]>(
    opts,
    'plan-steps',
    PLAN_SCHEMA,
    PLAN_PROMPT(request),
    (raw) => {
      try {
        const obj = JSON.parse(raw) as { steps?: unknown }
        if (!Array.isArray(obj.steps)) return null
        const steps = obj.steps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        return steps.length ? steps.slice(0, 5) : null
      } catch {
        return null
      }
    },
  )
}
