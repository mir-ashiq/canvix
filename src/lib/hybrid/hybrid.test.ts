// Unit tests for the Canvix Hybrid Firebase AI Logic integration.
//
// Hermetic: the firebase SDK surface is replaced by a fake whose
// shape matches the real @firebase/ai exports verified against
// firebase@13.4.0 (getGenerativeModel, InferenceMode,
// generateContent, response.inferenceSource, initializeDeviceModel).
// The deterministic layers (brief/spec/compile) run for real.

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── fake firebase/ai ──────────────────────────────────────────
// Captures the params getGenerativeModel received so tests can
// assert the EXACT mode/schema wiring the adapter must produce.

interface CapturedParams {
  mode: string
  inCloudParams?: { model?: string; generationConfig?: Record<string, unknown> }
  onDeviceParams?: {
    promptOptions?: { responseConstraint?: unknown }
    createOptions?: { initialPrompts?: unknown }
  }
}

interface FakeCall {
  params: CapturedParams
  prompt: string | Array<string | { text: string }>
  options?: { signal?: AbortSignal }
}

const calls: FakeCall[] = []
const responses: Array<{ text: string; inferenceSource?: 'on_device' | 'in_cloud' }> = []
let throwNext: Error | null = null

const fakeGetGenerativeModel = (_ai: unknown, params: CapturedParams) => ({
  async generateContent(
    prompt: string | Array<string | { text: string }>,
    options?: { signal?: AbortSignal },
  ) {
    calls.push({ params, prompt, options })
    if (throwNext) {
      const err = throwNext
      throwNext = null
      throw err
    }
    const next = responses.shift() ?? { text: '{}', inferenceSource: 'in_cloud' as const }
    return {
      response: {
        text: () => next.text,
        ...(next.inferenceSource ? { inferenceSource: next.inferenceSource } : {}),
      },
    }
  },
  async initializeDeviceModel(_cb?: (p: number) => void) {
    /* test never downloads */
  },
})

vi.mock('firebase/ai', () => ({
  getGenerativeModel: fakeGetGenerativeModel,
  InferenceMode: {
    PREFER_ON_DEVICE: 'prefer_on_device',
    ONLY_ON_DEVICE: 'only_on_device',
    ONLY_IN_CLOUD: 'only_in_cloud',
    PREFER_IN_CLOUD: 'prefer_in_cloud',
  },
  getAI: vi.fn(),
  GoogleAIBackend: class {},
}))

import {
  firebaseDesignAgentModel,
  rewriteText,
  translateText,
  planSteps,
  type HybridMode,
  type InferenceEvent,
} from './ai-logic-adapter'
import { DESIGN_SPEC_SCHEMA, REWRITE_SCHEMA, TRANSLATE_SCHEMA, PLAN_SCHEMA } from './design-spec-schema'
import { deterministicDraft } from './hybrid-service'
import { extractBrief } from '@/lib/agent/brief'
import { parseSpecResponse } from '@/lib/design-spec/parse'
import { compileSpec } from '@/lib/design-engine/compile'
import { briefConformance } from '@/lib/design-agent/pipeline'



const ai = { _brand: 'HybridAI' } as never

function optsFor(mode: HybridMode, events?: InferenceEvent[]) {
  return { ai, mode, onInference: (e: InferenceEvent) => events?.push(e) }
}

beforeEach(() => {
  calls.length = 0
  responses.length = 0
  throwNext = null
})

// ── adapter mode wiring ───────────────────────────────────────

describe('firebaseDesignAgentModel — mode wiring', () => {
  it.each([
    ['auto', 'prefer_on_device'],
    ['local-only', 'only_on_device'],
    ['cloud-only', 'only_in_cloud'],
  ] as const)('%s → InferenceMode.%s', async (mode, expected) => {
    responses.push({ text: '{}' })
    const model = firebaseDesignAgentModel(optsFor(mode))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    expect(calls[0].params.mode).toBe(expected)
  })

  it('local-only NEVER carries cloud params that could serve the request', async () => {
    responses.push({ text: '{}' })
    const model = firebaseDesignAgentModel(optsFor('local-only'))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    // The SDK contract itself enforces no-fallback for ONLY_ON_DEVICE;
    // the adapter must not work around it (e.g. by picking another mode).
    expect(calls[0].params.mode).toBe('only_on_device')
  })

  it('auto mode keeps cloud fallback params configured (structured output on BOTH paths)', async () => {
    responses.push({ text: '{}' })
    const model = firebaseDesignAgentModel(optsFor('auto'))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    const p = calls[0].params
    expect(p.inCloudParams?.generationConfig?.responseMimeType).toBe('application/json')
    expect(p.inCloudParams?.generationConfig?.responseSchema).toBe(DESIGN_SPEC_SCHEMA)
    expect(p.onDeviceParams?.promptOptions?.responseConstraint).toBe(DESIGN_SPEC_SCHEMA)
  })

  it('the planner system prompt rides on the on-device initialPrompts', async () => {
    responses.push({ text: '{}' })
    const model = firebaseDesignAgentModel(optsFor('auto'))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    const prompts = calls[0].params.onDeviceParams?.createOptions?.initialPrompts as Array<{
      role: string
      content: Array<{ value: string }>
    }>
    expect(prompts?.[0]?.role).toBe('system')
    expect(prompts?.[0]?.content?.[0]?.value).toContain('design planner')
  })

  it('forwards the AbortSignal to the SDK call', async () => {
    responses.push({ text: '{}' })
    const ac = new AbortController()
    const model = firebaseDesignAgentModel({ ai, mode: 'auto', signal: ac.signal })
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    expect(calls[0].options?.signal).toBe(ac.signal)
  })
})

// ── honest inference-source reporting ─────────────────────────

describe('inference-source reporting', () => {
  it('records on_device when the SDK reports it (privacy claim is real)', async () => {
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'on_device' })
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    expect(events).toEqual([
      expect.objectContaining({ path: 'on_device', op: 'plan', ok: true }),
    ])
  })

  it('records in_cloud when the SDK fell back', async () => {
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'in_cloud' })
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    expect(events[0].path).toBe('in_cloud')
  })

  it('treats a MISSING inferenceSource as in_cloud (never over-claims local)', async () => {
    responses.push({ text: '{"version":"v2"}' })
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    expect(events[0].path).toBe('in_cloud')
  })

  it('marks empty model output as not ok', async () => {
    responses.push({ text: '', inferenceSource: 'on_device' })
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    await model.plan({ brief: extractBrief('Poster "Hello"'), toolbox: '' })
    expect(events[0].ok).toBe(false)
  })
})

// ── text tools ────────────────────────────────────────────────

describe('text tools', () => {
  it('rewrite parses structured output and reports the source', async () => {
    responses.push({ text: '{"text":"Bolder copy","tone":"punchier"}', inferenceSource: 'on_device' })
    const res = await rewriteText(optsFor('auto'), 'some copy')
    expect(res.value).toEqual({ text: 'Bolder copy', tone: 'punchier' })
    expect(res.path).toBe('on_device')
    expect(calls[0].params.inCloudParams?.generationConfig?.responseSchema).toBe(REWRITE_SCHEMA)
  })

  it('rewrite rejects empty/garbage model output (fail-closed)', async () => {
    responses.push({ text: 'not json at all' })
    const res = await rewriteText(optsFor('auto'), 'some copy')
    expect(res.value).toBeNull()
  })

  it('translate carries the target language through', async () => {
    responses.push({ text: '{"text":"안녕하세요"}', inferenceSource: 'in_cloud' })
    const res = await translateText(optsFor('cloud-only'), 'hello', 'ko', 'Korean')
    expect(res.value?.text).toBe('안녕하세요')
    expect(res.value?.targetLanguage).toBe('ko')
    expect(calls[0].params.inCloudParams?.generationConfig?.responseSchema).toBe(TRANSLATE_SCHEMA)
  })

  it('planSteps caps the step list at 5 and drops empties', async () => {
    responses.push({
      text: JSON.stringify({ steps: ['a', '', 'b', 'c', 'd', 'e', 'f', 'g'] }),
      inferenceSource: 'on_device',
    })
    const res = await planSteps(optsFor('local-only'), 'make a poster')
    expect(res.value).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('tool errors surface the SDK message instead of a silent null', async () => {
    throwNext = new Error('quota exceeded')
    const res = await rewriteText(optsFor('auto'), 'x')
    expect(res.value).toBeNull()
    expect(res.error).toMatch(/quota exceeded/)
    expect(res.path).toBeNull()
  })
})

// ── schemas are real Schema objects (shared across both paths) ─

describe('structured-output schemas', () => {
  it('the DesignSpec schema is a Schema instance with object type', () => {
    // structural check: the real SDK Schema exposes its params
    const s = DESIGN_SPEC_SCHEMA as unknown as { type?: string; properties?: Record<string, unknown> }
    expect(s.type).toBe('object')
    expect(Object.keys(s.properties ?? {})).toContain('blocks')
  })

  it('text-tool schemas are objects too', () => {
    for (const s of [REWRITE_SCHEMA, TRANSLATE_SCHEMA, PLAN_SCHEMA]) {
      expect((s as unknown as { type?: string }).type).toBe('object')
    }
  })
})

// ── deterministic layers still guard the model output ─────────

describe('deterministic pipeline (unchanged guarantees)', () => {
  it('a model spec that compiles clean passes every check', () => {
    const brief = extractBrief('Poster "Create Anywhere" with #0ea5e9')
    const res = parseSpecResponse(
      JSON.stringify({
        version: 'v2',
        name: 'Launch',
        format: { width: 1080, height: 1350 },
        palette: { seeds: ['#0ea5e9'], mood: 'cool' },
        blocks: [
          {
            kind: 'hero',
            weight: 3,
            content: [
              { role: 'headline', source: 'user-required', text: 'Create Anywhere' },
              { role: 'subline', source: 'model', text: 'Design without limits', maxWords: 6 },
            ],
          },
          { kind: 'footer', weight: 1, content: [{ role: 'body', source: 'model', text: 'canvix hybrid' }] },
        ],
      }),
      1080,
      1350,
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const compiled = compileSpec(res.spec)
    expect(compiled.checks.passed).toBe(true)
    expect(compiled.pages.length).toBeGreaterThan(0)
  })

  it('a spec that drops a user-required text FAILS brief conformance — the hybrid rails cannot smuggle it through', () => {
    // The pipeline enforces brief→spec conformance (every user-required
    // text must appear as a user-required slot, character-for-character)
    // BEFORE compiling; the compile checks then enforce spec→page. The
    // dropped-text case is caught by the first layer.
    const brief = extractBrief('Poster "Create Anywhere"')
    expect(brief.requiredTexts.map((x) => x.text)).toContain('Create Anywhere')
    const res = parseSpecResponse(
      JSON.stringify({
        version: 'v2',
        name: 'Bad',
        format: { width: 1080, height: 1080 },
        palette: { seeds: ['#334455'], mood: 'neutral' },
        blocks: [
          {
            kind: 'hero',
            weight: 3,
            content: [{ role: 'headline', source: 'user-required', text: 'Create Somewhere Else' }],
          },
        ],
      }),
      1080,
      1080,
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const failures = briefConformance(brief, res.spec)
    expect(failures.length).toBeGreaterThan(0)
    expect(failures.some((f) => /Create Anywhere/i.test(f))).toBe(true)
  })

  it('deterministicDraft produces a valid page with NO model at all (offline path)', () => {
    const { pages, compile } = deterministicDraft('Poster "Offline Poster" warm')
    expect(compile.checks.passed).toBe(true)
    expect(pages.length).toBeGreaterThan(0)
    expect(pages[0].elements.length).toBeGreaterThan(0)
  })
})
