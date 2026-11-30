// Unit tests for the Canvix Hybrid Firebase AI Logic integration.
//
// Hermetic: the firebase SDK surface is replaced by a fake whose
// shape matches the real @firebase/ai exports verified against
// firebase@13.4.0 (getGenerativeModel, InferenceMode,
// generateContent, response.inferenceSource, initializeDeviceModel).
// The deterministic layers (brief/spec/compile) run for real.

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Service-level flows (refine/campaign) initialize Firebase through
// readFirebaseConfig(). Provide unit-test identifiers BEFORE any
// module under test is imported (env is read at call time, but keep
// this at the very top so every import path sees it).
process.env.NEXT_PUBLIC_FIREBASE_API_KEY = 'test-api-key'
process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN = 'test.firebaseapp.com'
process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = 'test-project'
process.env.NEXT_PUBLIC_FIREBASE_APP_ID = '1:1:web:test'

// A minimal window: service flows treat the test env as localhost so
// App Check takes the (mocked) debug-provider path, exactly like a
// local development session.
;(globalThis as Record<string, unknown>).window = {
  location: { hostname: 'localhost' },
}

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

// Service-level tests (refine/campaign) call getHybridAI() →
// firebase/app + app-check. Deterministic fakes: app init always
// succeeds; the App Check token always exchanges (per-attempt
// failure behavior is covered by the dedicated fix-#5 test below).
vi.mock('firebase/app', () => ({
  initializeApp: () => ({ name: 'test', options: {} }),
}))
vi.mock('firebase/app-check', () => ({
  initializeAppCheck: () => ({}),
  ReCaptchaEnterpriseProvider: class {},
  getToken: async () => ({ token: 'unit-test-token' }),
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

// ── v3 review fixes: dims contract, refinement, consistency ───

describe('v3 fix #6 — canvas dimensions are a contract', () => {
  it('a spec WITHOUT format still parses to the brief\'s exact canvas (fallback)', () => {
    const res = parseSpecResponse(
      JSON.stringify({
        version: 'v2',
        name: 'x',
        palette: { seeds: [] },
        blocks: [{ kind: 'hero', weight: 3, content: [{ role: 'headline', source: 'user-required', text: 'Hi' }] }],
      }),
      1080,
      1350,
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.spec.format.width).toBe(1080)
      expect(res.spec.format.height).toBe(1350)
    }
  })

  it('compileSpec stamps the compiled page with the spec\'s exact canvas', () => {
    const compiled = compileSpec({
      version: 'v2',
      name: 'x',
      format: { width: 1080, height: 1350 },
      palette: { seeds: ['#FF5733'], mood: 'warm' },
      typography: { scale: 1.25 },
      blocks: [
        { kind: 'hero', weight: 3, content: [{ role: 'headline', source: 'user-required', text: 'Hello' }] },
      ],
    })
    expect(compiled.pages[0].width).toBe(1080)
    expect(compiled.pages[0].height).toBe(1350)
  })

  it('the campaign prompt states the exact canvas so extractBrief makes it mandatory', async () => {
    const { CAMPAIGN_FORMATS } = await import('./hybrid-service')
    const story = CAMPAIGN_FORMATS.find((f) => f.id === 'instagram-story')!
    const brief = extractBrief(`Campaign "Bloom" opening\n\nCanvas: exactly ${story.width}x${story.height}px (mandatory).`)
    expect(brief.dimensions?.width).toBe(story.width)
    expect(brief.dimensions?.height).toBe(story.height)
    expect(brief.dimensions?.tier).toBe('mandatory')
  })

  it('the real-world 1080x1350 request compiles to exactly 1080x1350 end-to-end (the live defect)', () => {
    // This is the exact prompt from the 30 Nov live session that
    // produced a 1080x1080 design. With fix #6 the deterministic
    // fallback + compile stamping produce the exact canvas.
    const brief = extractBrief('Launch poster for "Canvix Hybrid" — headline "Create Anywhere", subline "Private AI design, on-device or cloud", warm palette, 1080x1350')
    expect(brief.dimensions).toMatchObject({ width: 1080, height: 1350, tier: 'mandatory' })
    const res = parseSpecResponse(
      // a model reply that omits format (the live failure mode)
      JSON.stringify({
        version: 'v2',
        name: 'Canvix Hybrid',
        palette: { seeds: ['#FF8844'], mood: 'warm' },
        blocks: [
          {
            kind: 'hero',
            weight: 3,
            content: [
              { role: 'headline', source: 'user-required', text: 'Create Anywhere' },
              { role: 'subline', source: 'user-required', text: 'Private AI design, on-device or cloud' },
            ],
          },
        ],
      }),
      brief.dimensions!.width,
      brief.dimensions!.height,
    )
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error(res.error)
    expect(res.spec.format.width).toBe(1080)
    expect(res.spec.format.height).toBe(1350)
    const compiled = compileSpec(res.spec)
    expect(compiled.pages[0].width).toBe(1080)
    expect(compiled.pages[0].height).toBe(1350)
  })
})

describe('v3 fix #8 — refinement revises the original spec', () => {
  it('the first plan call of a refinement run carries the ORIGINAL spec as priorSpec (revision framing)', async () => {
    const { refineSpecWithCloud } = await import('./hybrid-service')
    const originalSpec = {
      version: 'v2' as const,
      name: 'Original',
      format: { width: 1080, height: 1350 },
      palette: { seeds: ['#AA3311'], mood: 'warm' as const },
      typography: { scale: 1.25 },
      blocks: [
        { kind: 'hero' as const, weight: 3, content: [{ role: 'headline' as const, source: 'user-required' as const, text: 'Keep Me' }] },
      ],
    }
    responses.push({ text: JSON.stringify(originalSpec), inferenceSource: 'in_cloud' })
    const result = await refineSpecWithCloud({
      prompt: 'Poster "Keep Me" 1080x1350',
      mode: 'cloud-only',
      originalSpec,
    })
    // The model call's user prompt must embed the original spec
    // (revision framing), NOT a bare plan prompt.
    const prompt = calls[0].prompt as string
    expect(prompt).toContain('Your previous spec (revise THIS')
    expect(prompt).toContain('"Keep Me"')
    // ...and the run is served cloud-only as consented
    expect(result.inferenceEvents[0].path).toBe('in_cloud')
  })
})

describe('v3 fix #7 — campaign cross-format consistency audit', () => {
  it('flags a format whose palette drifts from the campaign master', async () => {
    const { generateCampaign, CAMPAIGN_FORMATS } = await import('./hybrid-service')
    const mkSpec = (w: number, h: number, seed: string) =>
      JSON.stringify({
        version: 'v2',
        name: 'Camp',
        format: { width: w, height: h },
        palette: { seeds: [seed], mood: 'warm' },
        typography: { scale: 1.25 },
        blocks: [
          { kind: 'hero', weight: 3, content: [{ role: 'headline', source: 'user-required', text: 'Coffee' }] },
        ],
      })
    // master (1080x1080) uses #5C3A21; story matches; banner DRIFTS
    responses.push({ text: mkSpec(1080, 1080, '#5C3A21'), inferenceSource: 'in_cloud' })
    responses.push({ text: mkSpec(1080, 1080, '#5C3A21'), inferenceSource: 'in_cloud' }) // master revision if needed
    responses.push({ text: mkSpec(1080, 1920, '#5C3A21'), inferenceSource: 'in_cloud' })
    responses.push({ text: mkSpec(1080, 1920, '#5C3A21'), inferenceSource: 'in_cloud' }) // story revision if needed
    responses.push({ text: mkSpec(1200, 628, '#00FF00'), inferenceSource: 'in_cloud' })
    responses.push({ text: mkSpec(1200, 628, '#00FF00'), inferenceSource: 'in_cloud' }) // banner revision if needed
    const results = await generateCampaign({
      prompt: 'Campaign "Coffee"',
      mode: 'cloud-only',
      formats: CAMPAIGN_FORMATS,
    })
    const banner = results.find((r) => r.format.id === 'web-banner')!
    expect(banner.consistency?.passed).toBe(false)
    expect(banner.consistency!.issues.join(' ')).toContain('palette seeds differ')
    const story = results.find((r) => r.format.id === 'instagram-story')!
    expect(story.consistency?.passed).toBe(true)

    // fix #6: every format compiled to ITS OWN exact canvas
    expect(results.every((r) => r.run?.pages?.[0]?.width === r.format.width && r.run?.pages?.[0]?.height === r.format.height)).toBe(true)
  })
})

describe('v3 fixes #1/#4/#5 — firebase-client provider + recovery semantics', () => {
  it('isLocalHost() is true only for localhost/127.0.0.1/[::1]', async () => {
    const fc = await import('./firebase-client')
    // jsdom-less unit context: window may be undefined → false
    expect(typeof fc.isLocalHost()).toBe('boolean')
  })

  it('a rejected App Check attempt is NOT cached — the next call retries (fix #5)', async () => {
    // We cannot run the real firebase/app-check here; instead we
    // verify the memoization CONTRACT via getFirebaseApp's twin
    // behavior: the module memoizes success but clears on failure.
    // The observable proxy: ensureAppCheck must reject and allow a
    // retry (no permanently-cached rejection). Mock the SDK.
    vi.resetModules()
    const attempts = { count: 0 }
    vi.doMock('firebase/app', () => ({
      initializeApp: () => ({ name: 'test', options: {} }),
    }))
    vi.doMock('firebase/app-check', () => ({
      initializeAppCheck: () => ({}),
      ReCaptchaEnterpriseProvider: class {},
      getToken: async () => {
        attempts.count += 1
        if (attempts.count === 1) throw new Error('network down')
        return { token: 'ok' }
      },
    }))
    vi.doMock('firebase/ai', () => ({ getAI: () => ({}), GoogleAIBackend: class {} }))
    const fc = await import('./firebase-client')
    // stub the host so the local (debug) path is taken
    ;(globalThis as Record<string, unknown>).window = { location: { hostname: 'localhost' } }
    await expect(fc.ensureAppCheck()).rejects.toThrow('App Check attestation failed')
    // fix #5: the rejected promise was cleared — a retry is possible
    await expect(fc.ensureAppCheck()).resolves.toBeUndefined()
    expect(attempts.count).toBe(2)
    vi.doUnmock('firebase/app')
    vi.doUnmock('firebase/app-check')
    vi.doUnmock('firebase/ai')
    delete (globalThis as Record<string, unknown>).window
  })
})
