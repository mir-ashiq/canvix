// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — structured-output schemas for Firebase AI Logic.
//
// One schema definition serves BOTH inference paths (per Firebase
// docs): the cloud backend reads it from generationConfig.response-
// Schema (+ responseMimeType), the on-device backend from
// promptOptions.responseConstraint. Because the same object is
// shared, a DesignSpec generated in the cloud and one generated on
// the device have identical shape guarantees.
//
// The schema mirrors src/lib/design-spec/types.ts DesignSpec v2 —
// but it is intentionally PERMISSIVE on enum-ish fields the engine
// treats as advisory (weight, maxWords, mood). The deterministic
// parse/compile layer (parseSpecResponse → compileSpec) remains the
// single source of truth: the model's JSON is COERCED and validated
// there, never trusted raw. This is Canvix's core anti-hallucination
// architecture, unchanged in the hybrid edition.
// ─────────────────────────────────────────────────────────────

import { Schema } from '@firebase/ai'

/**
 * JSON schema for a full DesignSpec v2 — the planner's contract.
 *
 * Cloud: responseSchema + responseMimeType 'application/json'.
 * On-device: responseConstraint (no mime type on that path).
 */
export const DESIGN_SPEC_SCHEMA = Schema.object({
  description:
    'A Canvix DesignSpec v2: semantics only — the deterministic engine computes geometry, colors and typography.',
  properties: {
    version: Schema.string({ description: 'Always "v2".' }),
    name: Schema.string({ description: 'Short design name, <= 60 chars.' }),
    format: Schema.object({
      description:
        'The canvas CONTRACT. When the brief states exact dimensions, width/height MUST equal them exactly (the deterministic layer rejects any drift).',
      properties: {
        width: Schema.number({ description: 'Canvas width in px — must match the requested width exactly.' }),
        height: Schema.number({ description: 'Canvas height in px — must match the requested height exactly.' }),
      },
    }),
    palette: Schema.object({
      properties: {
        seeds: Schema.array({
          description: '1-3 required hex colors (#RRGGBB), preserved verbatim.',
          items: Schema.string({ description: 'Hex color, exactly #RRGGBB.' }),
        }),
        mood: Schema.enumString({
          description: 'Palette mood.',
          enum: ['warm', 'cool', 'neutral', 'vibrant', 'minimal'],
        }),
      },
    }),
    typography: Schema.object({
      properties: {
        heading: Schema.string({ description: 'Optional heading font family.' }),
        body: Schema.string({ description: 'Optional body font family.' }),
        scale: Schema.number({ description: 'Optional modular scale: 1.2 | 1.25 | 1.333 | 1.618.' }),
      },
    }),
    blocks: Schema.array({
      description:
        '1-6 ordered semantic blocks, stacked top-to-bottom. Exactly one hero first; at most one of each other kind.',
      items: Schema.object({
        properties: {
          kind: Schema.enumString({
            description: 'Block kind; each has a dedicated deterministic builder.',
            enum: [
              'hero',
              'feature-cards',
              'mockup',
              'timeline',
              'stat-row',
              'gallery',
              'footer',
            ],
          }),
          weight: Schema.number({
            description: 'Relative band height share (hero 2-4, others 1-2). Optional.',
          }),
          count: Schema.number({
            description: 'feature-cards / stat-row / timeline: number of units (or value/caption pairs). Optional.',
          }),
          overlap: Schema.enumString({
            description: 'Whether decorative layers may sit under content. Optional, default "none".',
            enum: ['none', 'over-backdrop'],
          }),
          content: Schema.array({
            description:
              'Slots for this block. user-required slots carry the EXACT user text character-for-character.',
            items: Schema.object({
              properties: {
                role: Schema.enumString({
                  description: 'Copy role — decides sizing and placement.',
                  enum: ['headline', 'subline', 'tagline', 'body', 'cta', 'label'],
                }),
                source: Schema.enumString({
                  description: '"user-required" (exact user text, immutable) or "model" (your copy).',
                  enum: ['user-required', 'model'],
                }),
                text: Schema.string({ description: 'The copy. <= 400 chars.' }),
                maxWords: Schema.number({
                  description: 'Model slots only: soft word budget. Optional.',
                }),
              },
            }),
          }),
        },
      }),
    }),
  },
})

/**
 * Text-transform tool schemas — the small, fast, on-device-friendly
 * operations (rewrite / translate / plan). Each returns JSON the
// deterministic layer re-validates before applying.
 */
export interface TextToolSchemaSpec {
  /** responseConstraint / responseSchema object */
  schema: ReturnType<typeof Schema.object>
  /** how to build the user prompt for this tool */
  prompt: (input: string) => string
}

export const REWRITE_SCHEMA = Schema.object({
  description: 'A rewritten text variant. Preserve meaning and language.',
  properties: {
    text: Schema.string({ description: 'The rewritten text, <= 600 chars.' }),
    tone: Schema.enumString({
      description: 'The tone applied.',
      enum: ['punchier', 'shorter', 'formal', 'playful', 'clearer'],
    }),
  },
})

export const TRANSLATE_SCHEMA = Schema.object({
  description: 'A translation. Preserve formatting and named entities.',
  properties: {
    text: Schema.string({ description: 'The translated text, <= 600 chars.' }),
    targetLanguage: Schema.string({ description: 'BCP-47 tag of the target language, e.g. "ko", "en".' }),
  },
})

export const PLAN_SCHEMA = Schema.object({
  description:
    'A short design plan: 3-5 steps the hybrid agent will follow. Deterministic and specific — no prose essay.',
  properties: {
    steps: Schema.array({
      items: Schema.string({ description: 'One concrete step, <= 120 chars.' }),
    }),
  },
})

/** Visual-critique schema — mirrors the advisory CritiqueResult
 *  contract (src/lib/design-agent/model.ts parseCritiqueResponse
 *  re-validates deterministically; issues are ADVISORY and can
 *  never override the compile checks). */
export const CRITIQUE_SCHEMA = Schema.object({
  description:
    'An aesthetic review of a rendered design. Only defects you can actually SEE in the image — no invented content.',
  properties: {
    summary: Schema.string({ description: 'One paragraph verdict.' }),
    issues: Schema.array({
      items: Schema.object({
        properties: {
          severity: Schema.enumString({
            description: 'P1 = client-rejecting defect; P2 = subprofessional; P3 = polish.',
            enum: ['P1', 'P2', 'P3'],
          }),
          issue: Schema.string({ description: 'The concrete visible defect, <= 300 chars.' }),
          fix: Schema.string({ description: 'An actionable fix, <= 300 chars.' }),
        },
      }),
    }),
  },
})

export const REWRITE_PROMPT = (input: string) =>
  `Rewrite this design copy to be more striking while keeping its meaning and language. Reply with JSON only.\n\nText:\n${input}`

export const TRANSLATE_PROMPT = (text: string, targetLanguage: string, languageName: string) =>
  `Translate this design copy into ${languageName} (${targetLanguage}). Keep named entities and formatting. Reply with JSON only.\n\nText:\n${text}`

export const PLAN_PROMPT = (input: string) =>
  `Plan a single-poster design from this request. Output 3-5 short, concrete steps (structure, key texts, palette, mood). Reply with JSON only.\n\nRequest:\n${input}`
