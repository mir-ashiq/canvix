import { describe, it, expect } from 'vitest'
import { collectReferencedFontFamilies, exportPageToSVG } from '@/lib/svg-export'
import { createTextElement, createTableElement, createChartElement } from '@/lib/types'
import type { PageData, AnyElement } from '@/lib/types'

// ─────────────────────────────────────────────────────────────
// Export quality — SVG font REFERENCES (v0.36.4 audit).
//
// svg-export.ts emits `font-family="…"` references and never embeds
// font data, so a viewer without the family installed falls back.
// collectReferencedFontFamilies() is the read-only inventory of those
// names. These tests pin its contract: pure (no mutation), complete
// (text + table + chart + nested groups), deduped/sorted, and — the
// hard requirement — unable to change export output or the RTL text
// shaping/bidi path in any way.
//
// jsdom/node has no 2D canvas: measureText falls back to the
// deterministic char-count approximation (same as the other
// svg-export suites), so exports are stable strings.
// ─────────────────────────────────────────────────────────────

const ARABIC = 'مرحبا بالعالم' // "hello world" — joined-letter Arabic, RTL

function base(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'e1',
    x: 40,
    y: 40,
    width: 400,
    height: 120,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    shadow: { enabled: false, color: '#000000', blur: 12, offsetX: 0, offsetY: 6 },
    ...over,
  }
}

function textEl(over: Record<string, unknown> = {}): AnyElement {
  return base({
    type: 'text',
    text: 'Sample',
    fontSize: 32,
    fontFamily: 'Poppins',
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    uppercase: false,
    fill: '#1F2226',
    align: 'left',
    lineHeight: 1.25,
    letterSpacing: 0,
    ...over,
  }) as unknown as AnyElement
}

function page(elements: AnyElement[], over: Partial<PageData> = {}): PageData {
  return { id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements, ...over }
}

function doc(pages: PageData[]): { pages: PageData[] } {
  return { pages }
}

/** freeze every object/array reachable from `value` — any write throws
 *  (ES modules are strict mode), which is the strongest possible
 *  "this function does not mutate its input" proof. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key])
    Object.freeze(value)
  }
  return value
}

describe('svg-export — collectReferencedFontFamilies', () => {
  it('returns every custom family referenced by name — deduped, sorted, incl. groups/tables/charts', () => {
    const document = doc([
      page([
        textEl({ id: 't1', fontFamily: 'Playfair Display' }),
        textEl({ id: 't2', fontFamily: 'Playfair Display' }), // duplicate → one entry
        createTableElement({ id: 'tb1', rows: 2, cols: 2, header: ['A', 'B'], fontFamily: 'Montserrat' }) as unknown as AnyElement,
        createChartElement('bar', { id: 'c1', fontFamily: 'Space Grotesk' }) as unknown as AnyElement,
        base({
          // group nesting: the child's family must be found through `children`
          id: 'g1',
          type: 'group',
          x: 0,
          y: 0,
          width: 500,
          height: 300,
          children: [textEl({ id: 't3', fontFamily: 'Oswald' })],
        }) as unknown as AnyElement,
        base({ id: 'r1', type: 'rect', fill: '#00C4CC', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 }) as unknown as AnyElement,
        // whitespace is trimmed; empty values are skipped
        textEl({ id: 't4', fontFamily: '  Lato  ' }),
        textEl({ id: 't5', fontFamily: '   ' }),
        // a CSS stack stays ONE verbatim entry (never split or rewritten)
        textEl({ id: 't6', fontFamily: 'Inter, sans-serif' }),
      ]),
    ])

    expect(collectReferencedFontFamilies(document)).toEqual([
      'Inter, sans-serif',
      'Lato',
      'Montserrat',
      'Oswald',
      'Playfair Display',
      'Space Grotesk',
    ])
  })

  it('reports the default families too (no filtering) and [] for a document without text', () => {
    const defaults = doc([
      page([
        createTextElement({ id: 't1' }) as unknown as AnyElement, // factory default: Poppins
        createTextElement({ id: 't2' }) as unknown as AnyElement, // same family → deduped
        createTableElement({ id: 'tb1', rows: 3, cols: 2, header: ['A', 'B'] }) as unknown as AnyElement, // default: Inter
      ]),
    ])
    // the helper is an inventory, not a policy: it names what the
    // document references, so a caller can diff against list_fonts.
    expect(collectReferencedFontFamilies(defaults)).toEqual(['Inter', 'Poppins'])

    const noText = doc([page([base({ id: 'r1', type: 'rect', fill: '#00C4CC', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 }) as unknown as AnyElement])])
    expect(collectReferencedFontFamilies(noText)).toEqual([])
  })

  it('counts hidden elements (visible: false is still a document reference)', () => {
    const document = doc([page([textEl({ id: 't1', fontFamily: 'Oswald', visible: false })])])
    expect(collectReferencedFontFamilies(document)).toEqual(['Oswald'])
  })

  it('RTL: returns the family, never mutates or reshapes the Arabic document', () => {
    const document = doc([
      page([
        textEl({
          id: 'rtl1',
          text: ARABIC,
          fontFamily: 'Noto Naskh Arabic',
          direction: 'rtl',
          width: 600,
          align: 'right',
        }),
      ]),
    ])
    const before = JSON.parse(JSON.stringify(document))
    deepFreeze(document) // any write inside the helper now throws

    expect(collectReferencedFontFamilies(document)).toEqual(['Noto Naskh Arabic'])

    // 1) not mutated (deep-equal, and the freeze above proves no write happened)
    expect(JSON.parse(JSON.stringify(document))).toEqual(before)
    // 2) the authored string is untouched: same code points, same order,
    //    no presentation forms (U+FE70–U+FEFF) — i.e. NOT reshaped
    const text = (document.pages[0]!.elements[0] as { text: string }).text
    expect(text).toBe(ARABIC)
    expect(text.length).toBe(ARABIC.length)
    expect(/[\uFE70-\uFEFF]/.test(text)).toBe(false)
    expect(text).toBe(ARABIC.normalize('NFC'))
    // 3) the document still declares RTL
    expect((document.pages[0]!.elements[0] as { direction?: string }).direction).toBe('rtl')
  })

  it('RTL: export still carries the Arabic text verbatim + direction="rtl" after the helper ran', () => {
    const document = doc([
      page([
        textEl({ id: 'rtl1', text: ARABIC, fontFamily: 'Noto Naskh Arabic', direction: 'rtl', width: 600, align: 'right' }),
      ]),
    ])
    collectReferencedFontFamilies(document)
    const svg = exportPageToSVG(document.pages[0]!, 1080, 1080)
    expect(svg).toContain(`font-family="Noto Naskh Arabic"`)
    expect(svg).toContain('direction="rtl"')
    // the escaped XML carries the exact joined-letter string — the
    // exporter never reverses or reshapes it (bidi is the viewer's job)
    expect(svg).toContain(ARABIC)
    expect(/[\uFE70-\uFEFF]/.test(svg)).toBe(false)
  })

  it('cannot change export output: byte-identical SVG before / after / without the helper', () => {
    const document = doc([
      page([
        textEl({ id: 't1', text: 'Mixed fonts', fontFamily: 'Playfair Display' }),
        textEl({ id: 't2', text: ARABIC, fontFamily: 'Noto Naskh Arabic', direction: 'rtl', width: 600, align: 'right' }),
        createTableElement({ id: 'tb1', rows: 2, cols: 2, header: ['A', 'B'], fontFamily: 'Montserrat' }) as unknown as AnyElement,
      ]),
    ])
    const before = exportPageToSVG(document.pages[0]!, 1080, 1080)
    const families = collectReferencedFontFamilies(document)
    const after = exportPageToSVG(document.pages[0]!, 1080, 1080)

    expect(families).toEqual(['Montserrat', 'Noto Naskh Arabic', 'Playfair Display'])
    // refCounter is reset per export, so repeated exports are identical
    expect(after).toBe(before)
    // …and the output is the same well-formed document it always was
    expect(after.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(after).toContain('viewBox="0 0 1080 1080"')
    expect(after).toContain('font-family="Playfair Display"')
    expect(after).toContain('font-family="Noto Naskh Arabic"')
    expect(after).toContain('font-family="Montserrat"')
  })
})
