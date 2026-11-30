// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — the Canvix AI agent on Firebase AI Logic,
// orchestrated IN THE BROWSER (v1, #BuildHybridAI 2026).
//
// This module replaces the server route for the competition build:
// the SAME agent loop (src/lib/agent/loop.ts — untouched), the SAME
// protocol events (src/lib/agent/protocol.ts), the SAME tools,
// skills, brief contract, audits and vision critique — but the
// model turns are served by Firebase AI Logic (Gemini Nano
// on-device / Gemini cloud / automatic hybrid fallback) instead of
// the BYO-provider gateway, and the loop runs in the browser tab,
// not on the server.
//
// Why client-side: the hackathon rules require ALL inference in the
// entry to run through Firebase AI Logic with App Check enforced.
// Firebase AI Logic's browser SDK already enforces App Check per
// request; running the loop client-side means zero server AI code
// in the inference path (the old /api/ai/agent BYO routes stay
// 403-blocked by the competition guard).
//
// Architecture (mirrors the route, minus everything HTTP):
//   · chat(mode) builds a ChatFn over getGenerativeModel with the
//     selected inference policy. The agent's JSON-turn contract is
//     prompt-enforced (the Prompt API device path has no
//     response_format; parseAgentTurn tolerates prose either way).
//   · runAgentLoop receives deps that the CLIENT fulfills directly:
//     awaitConfirm/awaitApply/captureCanvas resolve through local
//     callbacks — no SSE bridge, no side-channel POSTs, no timeouts
//     beyond the loop's own guards.
//   · Every inference is reported through onInference (path:
//     on_device | in_cloud | unknown, op, ms) so the panel can show
//     the truth per call.
//   · DB-backed extras of the route (run ledger rows, stored brief
//     provenance) are best-effort reads via existing REST routes;
//     failures degrade exactly like the route's try/catch paths.
// ─────────────────────────────────────────────────────────────

import type { AgentEvent, AgentMode } from '@/lib/agent/protocol'
import { runAgentLoop } from '@/lib/agent/loop'
import { heuristicMode, parseMode, ROUTER_SYSTEM, fallbackMode } from '@/lib/agent/router'
import { extractBrief, type DesignBrief } from '@/lib/agent/brief'
import { selectSkills } from '@/lib/agent/skills'
import { classifyEditIntent } from '@/lib/agent/intent'
import { auditDesign } from '@/lib/agent/audit'
import type { AgentDesignCtx } from '@/lib/agent/context'
import type { HybridAI } from './firebase-client'
import { getHybridAI, getDeviceRails } from './firebase-client'
import type { HybridMode, InferenceEvent, InferencePath } from './ai-logic-adapter'

export type { HybridMode, InferenceEvent, InferencePath } from './ai-logic-adapter'

// ── minimal structural SDK types (same as ai-logic-adapter) ────

interface SdkGenerateContentResponse {
  text: () => string
  inferenceSource?: 'on_device' | 'in_cloud'
}

interface SdkGenerativeModel {
  generateContent(
    request: string | Array<string | { text: string } | { inlineData: { mimeType: string; data: string } }>,
    options?: { signal?: AbortSignal },
  ): Promise<{ response: SdkGenerateContentResponse }>
}

interface SdkInferenceMode {
  PREFER_ON_DEVICE: 'prefer_on_device'
  ONLY_ON_DEVICE: 'only_on_device'
  ONLY_IN_CLOUD: 'only_in_cloud'
}

let sdkPromise: Promise<{ getGenerativeModel: (ai: HybridAI, p: Record<string, unknown>) => SdkGenerativeModel; InferenceMode: SdkInferenceMode }> | null = null

async function loadSdk() {
  if (!sdkPromise) {
    sdkPromise = import('firebase/ai').then((m) => ({
      getGenerativeModel: m.getGenerativeModel as unknown as (ai: HybridAI, p: Record<string, unknown>) => SdkGenerativeModel,
      InferenceMode: m.InferenceMode as unknown as SdkInferenceMode,
    }))
  }
  return sdkPromise
}

export const DEFAULT_CLOUD_MODEL =
  process.env.NEXT_PUBLIC_HYBRID_CLOUD_MODEL || 'gemini-3.5-flash-lite'

const MODE_TO_SDK: Record<HybridMode, keyof SdkInferenceMode> = {
  auto: 'PREFER_ON_DEVICE',
  'local-only': 'ONLY_ON_DEVICE',
  'cloud-only': 'ONLY_IN_CLOUD',
}

/**
 * The ChatFn over Firebase AI Logic. The messages array carries the
 * loop's system prompt as messages[0] (role 'system'); the SDK's
 * native homes for system instructions are used per path so both
 * paths get identical instructions:
 *   · cloud  → inCloudParams.systemInstruction
 *   · device → onDeviceParams.createOptions.initialPrompts
 */
export function makeFirebaseChat(opts: {
  mode: HybridMode
  systemPrefix?: string
  ai: HybridAI
  signal?: AbortSignal
  cloudModel?: string
  onInference?: (e: InferenceEvent) => void
}): (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]) => Promise<string> {
  const { mode, ai, signal, cloudModel, onInference } = opts
  return async (messages) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const { getGenerativeModel, InferenceMode } = await loadSdk()
    // split the conversation: system prefix vs the rest
    const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n')
    const rest = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ text: `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}` }))
    const model = getGenerativeModel(ai, {
      mode: InferenceMode[MODE_TO_SDK[mode]],
      inCloudParams: {
        model: cloudModel || DEFAULT_CLOUD_MODEL,
        ...(sys ? { systemInstruction: sys } : {}),
      },
      onDeviceParams: {
        ...(sys
          ? { createOptions: { initialPrompts: [{ role: 'system', content: [{ type: 'text', value: sys }] }] } }
          : {}),
      },
    })
    const startedAt = Date.now()
    try {
      const { response } = await model.generateContent(rest as never, { signal })
      const text = response.text()
      const path: InferencePath =
        response.inferenceSource === 'on_device' || response.inferenceSource === 'in_cloud'
          ? response.inferenceSource
          : 'unknown'
      onInference?.({ at: Date.now(), path, op: 'agent-turn', ok: text.length > 0, ms: Date.now() - startedAt })
      if (!text) throw new Error('The model returned an empty turn.')
      return text
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err
      onInference?.({ at: Date.now(), path: 'unknown', op: 'agent-turn', ok: false, ms: Date.now() - startedAt })
      // Honest, actionable failure text — the loop's strike guard
      // counts consecutive failures; privacy mode must NOT fall back.
      const reason = err instanceof Error ? err.message : String(err)
      if (mode === 'local-only') {
        throw new Error(
          `On-device inference failed (privacy mode — no cloud fallback by design): ${reason}. Switch to Auto or Cloud in the model picker if you want cloud inference.`,
        )
      }
      throw new Error(`Firebase AI Logic call failed: ${reason}`)
    }
  }
}

/** A vision critique served by the same Firebase rails (multimodal:
 * inline image part for cloud; text+image parts for device). */
export async function firebaseVisionCritique(
  opts: {
    mode: HybridMode
    ai: HybridAI
    system: string
    prompt: string
    image: { mimeType: string; data: string }
    signal?: AbortSignal
    cloudModel?: string
    onInference?: (e: InferenceEvent) => void
  },
): Promise<string> {
  const { getGenerativeModel, InferenceMode } = await loadSdk()
  const model = getGenerativeModel(opts.ai, {
    mode: InferenceMode[MODE_TO_SDK[opts.mode]],
    inCloudParams: {
      model: opts.cloudModel || DEFAULT_CLOUD_MODEL,
      systemInstruction: opts.system,
    },
    onDeviceParams: {
      createOptions: {
        initialPrompts: [{ role: 'system', content: [{ type: 'text', value: opts.system }] }],
      },
    },
  })
  const startedAt = Date.now()
  const request = [
    { text: opts.prompt },
    { inlineData: { mimeType: opts.image.mimeType, data: opts.image.data } },
  ]
  const { response } = await model.generateContent(request as never, { signal: opts.signal })
  const text = response.text()
  const path: InferencePath =
    response.inferenceSource === 'on_device' || response.inferenceSource === 'in_cloud'
      ? response.inferenceSource
      : 'unknown'
  opts.onInference?.({ at: Date.now(), path, op: 'critique', ok: text.length > 0, ms: Date.now() - startedAt })
  return text
}

// ── the client-side runner (route replacement) ────────────────

export interface ClientAgentRunInput {
  message: string
  history?: { role: 'user' | 'assistant'; content: string }[]
  design: AgentDesignCtx
  mode?: AgentMode
  confirmed?: string[]
  /** inference policy + observation */
  hybridMode: HybridMode
  cloudModel?: string
  signal: AbortSignal
  onInference?: (e: InferenceEvent) => void
  emit: (event: AgentEvent) => void
  /** client-side fulfillment of the loop's interactive deps */
  awaitConfirm: (tool: string) => Promise<boolean>
  awaitApply: () => Promise<{ ok: boolean; message?: string }>
  captureCanvas: () => Promise<string | null>
  /** live canvas state after applies (the loop re-reads it for
   *  get_page_state, plan repair and audits — same role the route's
   *  bridge.latestDesign played) */
  refreshedContext: () => AgentDesignCtx
  /** brief validation against the REAL editor state (validateBrief
   *  on the client — same role as the route's bridge flow) */
  validateBriefOnClient: () => Promise<{ satisfied: boolean; unmet: string[] } | null>
  /** stored brief provenance (best-effort; null degrades like the route) */
  storedBrief?: DesignBrief | null
  /** recent agent ledger lines (best-effort, route-provided) */
  ledger?: string[]
}

export interface ClientAgentRunResult {
  mode: AgentMode
  summary: string
  steps: number
  toolCalls: number
  verification?: string
}

/**
 * Run the Canvix AI agent loop in the browser on Firebase AI Logic.
 * Emits the SAME AgentEvents the server route streamed (the panel's
 * event handling is unchanged); returns the run's final stats.
 */
export async function runClientAgent(input: ClientAgentRunInput): Promise<ClientAgentRunResult> {
  const { message, design, hybridMode, signal, emit, onInference } = input

  // Firebase AI handle: cloud/auto go through the App Check-enforced
  // session; local-only runs on the device rails (no network at all).
  const ai =
    hybridMode === 'local-only' ? await getDeviceRails() : await getHybridAI()

  const chat = makeFirebaseChat({
    mode: hybridMode,
    ai,
    signal,
    cloudModel: input.cloudModel,
    onInference,
  })

  // ── 1. mode classification (heuristic first, model when unsure) ──
  let mode: AgentMode
  if (input.mode) {
    mode = input.mode
  } else {
    const h = heuristicMode(message)
    mode = h.mode
    if (h.confidence === 'low') {
      try {
        const modelMode = parseMode(
          await chat([
            { role: 'system', content: ROUTER_SYSTEM },
            { role: 'user', content: message.slice(0, 500) },
          ]),
        )
        mode = modelMode ?? fallbackMode(message, (design.elements?.length ?? 0) > 0)
      } catch {
        mode = fallbackMode(message, (design.elements?.length ?? 0) > 0)
      }
    }
  }

  // ── 2. brief contract + skills (same selection as the route) ──
  const extracted =
    mode === 'create' || mode === 'improve'
      ? extractBrief(message, design.width, design.height)
      : null
  const brief = extracted
  const skills = selectSkills(message, mode)

  // ── 3. edit intent (deterministic, same as the route) ──
  const { intent, reason: intentReason } = classifyEditIntent(message, design)
  emit({ v: 2, type: 'start', intent: mode, runId: `client-${Date.now().toString(36)}` })
  if (intent) emit({ v: 2, type: 'intent', intent, reason: intentReason })
  emit({ v: 2, type: 'mode', mode, reason: 'classified in-browser' })

  // ── 4. the loop — same engine, client-fulfilled deps ──
  const loopResult = await runAgentLoop({
    chat,
    design,
    mode,
    request: message,
    history: (input.history ?? []).slice(-12),
    ledger: input.ledger,
    brief,
    skills,
    intent,
    auditDesign: (bands) => auditDesign(input.refreshedContext(), brief, bands),
    refreshedContext: input.refreshedContext,
    validateBriefOnClient: input.validateBriefOnClient,
    captureCanvas: input.captureCanvas,
    critique: async (image) => {
      // grounded vision critique on the SAME Firebase rails
      try {
        const { VISION_CRITIQUE_SYSTEM, visionBriefPreamble } = await import('@/lib/agent/vision')
        const commaIdx = image.indexOf(',')
        const isDataUrl = image.startsWith('data:image/') && commaIdx !== -1
        const mimeType = isDataUrl ? image.slice(5, image.indexOf(';')) : 'image/jpeg'
        const data = isDataUrl ? image.slice(commaIdx + 1) : image
        const preamble = visionBriefPreamble(brief ?? undefined)
        const stateSummary = `STRUCTURED CANVAS STATE (geometry; trust the IMAGE when they conflict): ${JSON.stringify(design).slice(0, 4000)}`
        const raw = await firebaseVisionCritique({
          mode: hybridMode,
          ai,
          system: VISION_CRITIQUE_SYSTEM,
          prompt: `${preamble}Critique the rendered design in this screenshot. Findings must be concrete and visual. Reply with JSON only.\n\n${stateSummary}`,
          image: { mimeType, data },
          signal,
          cloudModel: input.cloudModel,
          onInference,
        })
        const cleaned = raw.replace(/```(?:json)?/gi, '').trim()
        const start = cleaned.indexOf('{')
        const end = cleaned.lastIndexOf('}')
        if (start === -1 || end <= start) return null
        const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
          findings?: { severity: 'P0' | 'P1' | 'P2' | 'P3'; issue: string; fix?: string }[]
          overall?: string
        }
        const findings = (parsed.findings ?? [])
          .filter((f) => f && typeof f.issue === 'string' && ['P0', 'P1', 'P2', 'P3'].includes(f.severity))
          .map((f) => ({ severity: f.severity, issue: f.issue.slice(0, 500), fix: typeof f.fix === 'string' ? f.fix.slice(0, 400) : undefined }))
        return {
          findings,
          note: parsed.overall ? parsed.overall.slice(0, 300) : 'Visual critique completed against the rendered canvas.',
        }
      } catch {
        return null // fail-closed, disclosed by the loop
      }
    },
    emit,
    confirmed: new Set(input.confirmed ?? []),
    signal: {
      get aborted() {
        return signal.aborted
      },
      reason: 'Stopped by user',
    },
    awaitConfirm: input.awaitConfirm,
    awaitApply: input.awaitApply,
  })

  return {
    mode,
    summary: loopResult.summary,
    steps: loopResult.steps,
    toolCalls: loopResult.toolCalls,
    verification: loopResult.verification,
  }
}
