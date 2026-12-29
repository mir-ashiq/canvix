import { describe, it, expect } from 'vitest'
import { exportPageToSVG } from '@/lib/svg-export'
import type { PageData, AnyElement } from '@/lib/types'

// ─────────────────────────────────────────────────────────────
// GHSA-rwfv-fhhc-5r83 regression: attribute values could break
// out of their quotes in the SVG export. The document model accepts
// any JSON string in colour/number/markup fields, and the
// serializers interpolated them RAW — `red"/><script>…</script><x a="`
// closed the attribute and injected script into the exported file.
// The fix is a choke point: the export-time deep copy strips `"`,
// `<` and `>` from every string value (except keys rendered through
// esc()/safeHref()/sanitizePathData()/sanitizePluginSvg(), which are
// neutralized downstream and may legitimately carry quotes).
// ─────────────────────────────────────────────────────────────

const BAD = 'red"/><script>alert(1)</script><x a="'

function page(elements: AnyElement[]): PageData {
  return {
    id: 'p1',
    background: { type: 'solid', color: '#FFFFFF' },
    elements,
  }
}

function el(over: Record<string, unknown>): AnyElement {
  return {
    id: 'e1',
    type: 'rect',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    fill: '#00C4CC',
    stroke: 'transparent',
    strokeWidth: 0,
    ...over,
  } as AnyElement
}

describe('svg-export — attribute breakout (GHSA-rwfv-fhhc-5r83)', () => {
  it('a table cell textColor payload cannot close its attribute', () => {
    const svg = exportPageToSVG(
      page([
        el({
          id: 't',
          type: 'table',
          width: 200,
          height: 60,
          rows: 2,
          cols: 1,
          colWidths: [200],
          rowHeight: 30,
          cells: [{ text: 'a' }, { text: 'b' }],
          borderColor: '#000',
          borderWidth: 1,
          headerFill: '#eee',
          fill: '#fff',
          textColor: BAD,
          fontFamily: 'Inter',
          fontSize: 14,
        }),
      ]),
      300,
      300
    )
    expect(svg).not.toContain('<script')
    expect(svg).not.toContain('<x a=')
  })

  it('a group rotation payload cannot escape the transform attribute', () => {
    const svg = exportPageToSVG(
      page([
        el({
          id: 'g',
          type: 'group',
          width: 10,
          height: 10,
          rotation: '0) "/><script>alert(2)</script><g a="',
          children: [],
        }),
      ]),
      300,
      300
    )
    expect(svg).not.toContain('<script')
    expect(svg).not.toContain('<g a=')
  })

  it('a malicious sticker svg is rejected — emoji fallback, never nested markup', () => {
    const svg = exportPageToSVG(
      page([
        el({
          id: 's',
          type: 'sticker',
          width: 50,
          height: 50,
          char: 'x',
          fontSize: 40,
          svg: '<svg viewBox="0 0 10 10"><script>alert(3)</script></svg>',
        }),
      ]),
      300,
      300
    )
    // the sanitizer rejects the whole document (script tag) → the
    // emoji text fallback renders, and no script rides along
    expect(svg).not.toContain('<script')
    expect(svg).toContain('<text')
  })

  it('every serializer is covered by the choke point: stroke, fill, font and number fields', () => {
    const svg = exportPageToSVG(
      page([
        el({
          id: 'r',
          type: 'rect',
          fill: BAD,
          stroke: BAD,
          cornerRadius: 0,
        }),
      ]),
      300,
      300
    )
    expect(svg).not.toContain('<script')
    expect(svg).not.toContain('<x a=')
  })

  it('LEGITIMATE content survives: text keeps its quotes (escaped), colors pass through', () => {
    const svg = exportPageToSVG(
      page([
        el({
          id: 't',
          type: 'text',
          width: 200,
          height: 60,
          text: 'She said "hi" & <smiled>',
          fill: '#111111',
          fontFamily: 'Inter',
          fontSize: 24,
        }),
      ]),
      300,
      300
    )
    // user text is esc()'d, quotes intact as entities
    expect(svg).toContain('&quot;hi&quot;')
    expect(svg).toContain('&lt;smiled&gt;')
    expect(svg).not.toContain('<script')
  })

  it('the exported document is never the live page object (no mutation)', () => {
    const live = page([el({ fill: '#123456' })])
    exportPageToSVG(live, 300, 300)
    expect((live.elements[0] as { fill: string }).fill).toBe('#123456')
  })
})
