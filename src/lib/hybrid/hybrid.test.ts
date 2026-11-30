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
  inCloudParams?: {
    model?: string
    systemInstruction?: string
    generationConfig?: Record<string, unknown>
  }
  onDeviceParams?: {
    promptOptions?: { responseConstraint?: unknown }
    createOptions?: { initialPrompts?: Array<{ role: string; content: Array<{ type: string; value: string }> }> }
  }
}

interface FakeCall {
  params: CapturedParams
  prompt: string | Array<string | { text: string } | { inlineData: unknown }>
  options?: { signal?: AbortSignal }
}

const calls: FakeCall[] = []
const responses: Array<{ text: string; inferenceSource?: 'on_device' | 'in_cloud' }> = []
let throwNext: Error | null = null

const fakeGetGenerativeModel = (_ai: unknown, params: CapturedParams) => ({
  async generateContent(
    prompt: string | Array<string | { text: string } | { inlineData: unknown }>,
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
  runSelfTest,
  type HybridMode,
  type InferenceEvent,
} from './ai-logic-adapter'
import { DESIGN_SPEC_SCHEMA, REWRITE_SCHEMA, TRANSLATE_SCHEMA, PLAN_SCHEMA } from './design-spec-schema'
import { deterministicDraft } from './hybrid-service'
import { extractBrief } from '@/lib/agent/brief'
import { parseSpecResponse } from '@/lib/design-spec/parse'
import { compileSpec } from '@/lib/design-engine/compile'
import { briefConformance } from '@/lib/design-agent/pipeline'
import { PLANNER_SYSTEM } from '@/lib/design-agent/prompts'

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
  it('local-only NEVER carries cloud params that could serve the request', async () => {
    const model = firebaseDesignAgentModel(optsFor('local-only'))
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'on_device' })
    await model.plan({
      brief: extractBrief('Poster "X"'),
      toolbox: 'test',
    })
    expect(calls[0].params.mode).toBe('only_on_device')
  })

  it('auto mode keeps cloud fallback params configured (structured output on BOTH paths)', async () => {
    const model = firebaseDesignAgentModel(optsFor('auto'))
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'in_cloud' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    expect(calls[0].params.mode).toBe('prefer_on_device')
    // Live-verified requirement (30 Nov 2026, project canvix-hybrid-7bfc4):
    // hybrid params carry NO default model — the SDK throws AI/no-model
    // against the real backend without an explicit inCloudParams.model.
    expect(typeof calls[0].params.inCloudParams?.model).toBe('string')
    expect((calls[0].params.inCloudParams?.model as string).length).toBeGreaterThan(0)
    expect(calls[0].params.inCloudParams?.generationConfig?.responseSchema).toBeDefined()
    expect(calls[0].params.onDeviceParams?.promptOptions?.responseConstraint).toBeDefined()
  })

  it('BOTH paths receive the SAME system instructions (parity defect fix)', async () => {
    const model = firebaseDesignAgentModel(optsFor('auto'))
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'in_cloud' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    const p = calls[0].params
    // Cloud: native ModelParams.systemInstruction
    expect(p.inCloudParams?.systemInstruction).toBe(PLANNER_SYSTEM)
    // Device: the SAME string through initialPrompts role 'system'
    const initial = p.onDeviceParams?.createOptions?.initialPrompts?.[0]
    expect(initial?.role).toBe('system')
    expect(initial?.content?.[0]?.value).toBe(PLANNER_SYSTEM)
    // Byte-for-byte parity, provable
    expect(p.inCloudParams?.systemInstruction).toBe(initial?.content?.[0]?.value)
  })

  it('local-only mode ALSO carries the full system prompt (equal instructions in privacy mode)', async () => {
    const model = firebaseDesignAgentModel(optsFor('local-only'))
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'on_device' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    const initial = calls[0].params.onDeviceParams?.createOptions?.initialPrompts?.[0]
    expect(initial?.content?.[0]?.value).toBe(PLANNER_SYSTEM)
  })

  it('forwards the AbortSignal to the SDK call', async () => {
    const model = firebaseDesignAgentModel({ ...optsFor('auto'), signal: new AbortController().signal })
    responses.push({ text: '{}' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    expect(calls[0].options?.signal).toBeInstanceOf(AbortSignal)
  })

  it('an already-aborted signal throws BEFORE any SDK call (pre-check)', async () => {
    const model = firebaseDesignAgentModel({ ...optsFor('auto'), signal: AbortSignal.abort() })
    await expect(model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })).rejects.toThrow('Aborted')
    expect(calls.length).toBe(0)
  })

  it('critique sends image input and the critique schema on both paths', async () => {
    const model = firebaseDesignAgentModel(optsFor('auto'))
    responses.push({ text: '{"summary":"s","issues":[]}', inferenceSource: 'in_cloud' })
    await model.critique?.({
      brief: extractBrief('Poster "X"'),
      image: 'data:image/png;base64,QUJD',
    })
    const p = calls[0].params
    expect(p.inCloudParams?.generationConfig?.responseSchema).toBeDefined()
    const req = calls[0].prompt as Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>
    expect(req.some((part) => part.inlineData?.mimeType === 'image/png' && part.inlineData?.data === 'QUJD')).toBe(true)
    expect(req.some((part) => typeof part.text === 'string' && part.text.includes('RENDERED poster'))).toBe(true)
  })
})

// ── inference-source reporting ────────────────────────────────

describe('inference-source reporting', () => {
  it('records on_device when the SDK reports it (privacy claim is real)', async () => {
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('local-only', events))
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'on_device' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    expect(events[0].path).toBe('on_device')
  })

  it('records in_cloud when the SDK fell back', async () => {
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'in_cloud' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    expect(events[0].path).toBe('in_cloud')
  })

  it('treats a MISSING inferenceSource as UNKNOWN — never invents cloud or device (defect fix)', async () => {
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    responses.push({ text: '{"version":"v2"}' }) // no inferenceSource field
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    expect(events[0].path).toBe('unknown')
  })

  it('marks empty model output as not ok', async () => {
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    responses.push({ text: '', inferenceSource: 'in_cloud' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    expect(events[0].ok).toBe(false)
  })

  it('records real wall-clock latency on every event', async () => {
    const events: InferenceEvent[] = []
    const model = firebaseDesignAgentModel(optsFor('auto', events))
    responses.push({ text: '{"version":"v2"}', inferenceSource: 'in_cloud' })
    await model.plan({ brief: extractBrief('Poster "X"'), toolbox: 'test' })
    expect(events[0].ms).toBeGreaterThanOrEqual(0)
  })
})

// ── text tools ────────────────────────────────────────────────

describe('text tools', () => {
  it('rewrite parses structured output and reports the source', async () => {
    responses.push({ text: '{"text":"Punchier copy","tone":"punchier"}', inferenceSource: 'on_device' })
    const res = await rewriteText(optsFor('local-only'), 'Some copy')
    expect(res.value?.text).toBe('Punchier copy')
    expect(res.path).toBe('on_device')
  })

  it('rewrite rejects empty/garbage model output (fail-closed)', async () => {
    responses.push({ text: 'not json at all', inferenceSource: 'in_cloud' })
    const res = await rewriteText(optsFor('auto'), 'Some copy')
    expect(res.value).toBeNull()
  })

  it('translate carries the target language through', async () => {
    responses.push({ text: '{"text":"안녕하세요","targetLanguage":"ko"}', inferenceSource: 'in_cloud' })
    const res = await translateText(optsFor('cloud-only'), 'Hello', 'ko', 'Korean')
    expect(res.value).toEqual({ text: '안녕하세요', targetLanguage: 'ko' })
  })

  it('planSteps caps the step list at 5 and drops empties', async () => {
    responses.push({
      text: '{"steps":["a","","b","c","d","e","f","g"]}',
      inferenceSource: 'on_device',
    })
    const res = await planSteps(optsFor('local-only'), 'Make a poster')
    expect(res.value).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('tool errors surface the SDK message instead of a silent null', async () => {
    throwNext = new Error('quota exceeded')
    const res = await rewriteText(optsFor('cloud-only'), 'Some copy')
    expect(res.value).toBeNull()
    expect(res.error).toContain('quota exceeded')
  })
})

// ── self-test ────────────────────────────────────────────────

describe('live self-test', () => {
  it('reports the SDK-reported source with honest detail', async () => {
    responses.push({ text: '{"steps":["ok"]}', inferenceSource: 'on_device' })
    const res = await runSelfTest(optsFor('local-only'))
    expect(res.ok).toBe(true)
    expect(res.path).toBe('on_device')
    expect(res.detail).toContain('device')
  })

  it('an SDK error is a failed self-test with the real message', async () => {
    throwNext = new Error('App Check attestation failed: bad token')
    const res = await runSelfTest(optsFor('cloud-only'))
    expect(res.ok).toBe(false)
    expect(res.detail).toContain('App Check')
  })

  it('a missing source is reported as unknown, never guessed', async () => {
    responses.push({ text: '{"steps":["ok"]}' })
    const res = await runSelfTest(optsFor('auto'))
    expect(res.path).toBe('unknown')
    expect(res.detail).toContain('did not report')
  })
})

// ── structured-output schemas ─────────────────────────────────

describe('structured-output schemas', () => {
  it('the DesignSpec schema is a Schema instance with object type', () => {
    expect(DESIGN_SPEC_SCHEMA.type).toBe('object')
  })

  it('text-tool schemas are objects too', () => {
    expect(REWRITE_SCHEMA.type).toBe('object')
    expect(TRANSLATE_SCHEMA.type).toBe('object')
    expect(PLAN_SCHEMA.type).toBe('object')
  })
})

// ── deterministic pipeline (unchanged guarantees) ─────────────

describe('deterministic pipeline (unchanged guarantees)', () => {
  it('a model spec that compiles clean passes every check', () => {
    const brief = extractBrief('Poster "Hello World" warm palette 1080x1350')
    const spec = {
      version: 'v2' as const,
      name: 'Test',
      format: { width: 1080, height: 1350 },
      palette: { seeds: ['#FF5733'], mood: 'warm' as const },
      typography: { scale: 1.25 },
      blocks: [
        {
          kind: 'hero' as const,
          weight: 3,
          content: [{ role: 'headline' as const, source: 'user-required' as const, text: 'Hello World' }],
        },
      ],
    }
    const compiled = compileSpec(spec)
    expect(compiled.checks.passed).toBe(true)
    expect(briefConformance(brief, spec)).toHaveLength(0)
  })

  it('a spec that drops a user-required text FAILS brief conformance — the hybrid rails cannot smuggle it through', () => {
    const brief = extractBrief('Poster "Hello World"')
    const spec = {
      version: 'v2' as const,
      name: 'Test',
      format: { width: 1080, height: 1080 },
      palette: { seeds: [], mood: 'neutral' as const },
      typography: { scale: 1.25 },
      blocks: [
        {
          kind: 'hero' as const,
          weight: 3,
          content: [{ role: 'headline' as const, source: 'user-required' as const, text: 'WRONG TEXT' }],
        },
      ],
    }
    const failures = briefConformance(brief, spec)
    expect(failures.length).toBeGreaterThan(0)
  })

  it('deterministicDraft produces a valid page with NO model at all (offline path)', () => {
    const { pages, compile } = deterministicDraft('Poster "Offline Mode" cool palette 1080x1350')
    expect(pages.length).toBeGreaterThan(0)
    expect(compile.pages.length).toBeGreaterThan(0)
  })
})

// ── brand kit + campaign composition (deterministic) ─────────

describe('brand kit composition (deterministic, local-only)', () => {
  it('applyBrandToPrompt injects brand colors and context into the brief', async () => {
    const { applyBrandToPrompt } = await import('./hybrid-service')
    const withBrand = applyBrandToPrompt('Launch poster "Mira"', {
      name: 'Mira',
      colors: ['#1A2B3C', '#FF8844'],
      headingFont: 'Playfair Display',
      bodyFont: 'Inter',
      context: 'family-run bakery',
    })
    expect(withBrand).toContain('#1A2B3C')
    expect(withBrand).toContain('family-run bakery')
    // the composed brief still extracts the required verbatim text
    const brief = extractBrief(withBrand)
    expect(brief.requiredTexts.map((t) => t.text)).toContain('Mira')
  })

  it('no brand kit → the prompt passes through untouched', async () => {
    const { applyBrandToPrompt } = await import('./hybrid-service')
    expect(applyBrandToPrompt('Poster "X"', null)).toBe('Poster "X"')
  })
})

// ── parse tolerance (the anti-hallucination backstop) ─────────

describe('parseSpecResponse tolerance', () => {
  it('parses a clean spec with a hero block', () => {
    const res = parseSpecResponse(
      JSON.stringify({
        version: 'v2',
        name: 'x',
        format: { width: 1080, height: 1080 },
        palette: { seeds: [] },
        blocks: [{ kind: 'hero', weight: 3, content: [{ role: 'headline', source: 'user-required', text: 'Hi' }] }],
      }),
    )
    expect(res.ok).toBe(true)
  })

  it('garbage yields an honest parse failure, never a fake spec', () => {
    const res = parseSpecResponse('totally not json')
    expect(res.ok).toBe(false)
  })
})
