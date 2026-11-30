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
import type { DesignAgentRun } from '@/lib/design-agent/pipeline'
import type { DesignAgentModel } from '@/lib/design-agent/model'
import { specFromBrief } from '@/lib/design-spec/from-brief'
import { compileSpec, type CompileResult } from '@/lib/design-engine/compile'
import type { PageData } from '@/lib/types'
import { createPage } from '@/lib/types'
import {
  getHybridAI,
  readFirebaseConfig,
  probeDeviceModel,
  type DeviceModelStatus,
} from './firebase-client'
import {
  firebaseDesignAgentModel,
  planSteps,
  rewriteText,
  translateText,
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
  // The pipeline takes a lightweight {aborted} signal; adapt the
  // caller's AbortSignal (checked before every model call/stage).
  // Page dimensions come from the brief (extractBrief parses
  // "1080x1350" style requests), not from a pipeline parameter.
  const run = await runDesignAgent({
    prompt: input.prompt,
    model,
    signal: input.signal
      ? ({ aborted: input.signal.aborted } as { aborted: boolean })
      : undefined,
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

export { rewriteText, translateText, planSteps }
export { readFirebaseConfig, probeDeviceModel }
export type { DeviceModelStatus }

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
