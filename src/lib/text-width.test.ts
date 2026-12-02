// Unit tests for src/lib/text-width.ts (v0.31.2, issue #88 rough
// edge 3) — the script-aware width estimate every font-less measure
// falls back to.
//
// Invariants under test:
//   1. Latin parity: for pure-Latin text the estimate is EXACTLY the
//      historical `chars × fontSize × defaultEm` (+ letterSpacing per
//      char) — English rendering is byte-identical to before
//   2. Hangul and CJK glyphs advance at their measured ratios
//      (0.92 em / 1.0 em) instead of the 0.55 em Latin average, so
//      wrapped/truncated Korean text no longer overflows
//   3. classification: fullwidth = 1 em, halfwidth forms = Latin
//      default, astral CJK extensions classify via code points
//   4. charSlots feeds the chart label truncator: a CJK glyph ≈ 1.8
//      Latin slots, pure Latin = character count

import { describe, it, expect } from 'vitest'
import { charEm, charSlots, approxTextWidth, LATIN_EM, HANGUL_EM, CJK_EM } from '@/lib/text-width'

describe('charEm — script classification', () => {
  it('Hangul blocks advance at 0.92 em', () => {
    expect(charEm('가')).toBe(HANGUL_EM) // syllable
    expect(charEm('한')).toBe(HANGUL_EM)
    expect(charEm('\u1100')).toBe(HANGUL_EM) // jamo
    expect(charEm('\u3131')).toBe(HANGUL_EM) // compatibility jamo
    expect(charEm('\ud7c6')).toBe(HANGUL_EM) // jamo extended-B (D7B0–D7FF block)
  })
  it('CJK ideographs, kana, fullwidth forms and CJK punctuation advance at 1 em', () => {
    expect(charEm('中')).toBe(CJK_EM)
    expect(charEm('漢')).toBe(CJK_EM)
    expect(charEm('あ')).toBe(CJK_EM) // hiragana
    expect(charEm('ア')).toBe(CJK_EM) // katakana
    expect(charEm('。')).toBe(CJK_EM) // CJK punctuation
    expect(charEm('Ａ')).toBe(CJK_EM) // fullwidth latin
    expect(charEm('１')).toBe(CJK_EM) // fullwidth digit
  })
  it('astral CJK extensions classify via code points (surrogate pairs)', () => {
    expect(charEm('𠀀')).toBe(CJK_EM) // U+20000, ext B
    expect(charEm('𰀀')).toBe(CJK_EM) // U+30000, ext G
  })
  it('halfwidth kana/Hangul and Latin fall to the caller default', () => {
    expect(charEm('a')).toBeNull()
    expect(charEm('Z')).toBeNull()
    expect(charEm('9')).toBeNull()
    expect(charEm(' ')).toBeNull()
    expect(charEm('ｱ')).toBeNull() // U+FF71 halfwidth katakana
    expect(charEm('ﾞ')).toBeNull() // U+FF9E halfwidth sound mark
  })
})

describe('approxTextWidth — the shared fallback estimate', () => {
  it('Latin parity: exactly the historical length × fontSize × defaultEm', () => {
    expect(approxTextWidth('Hello world', 24)).toBeCloseTo(11 * 24 * 0.55, 9)
    expect(approxTextWidth('Canvix', 13, 0, 0.58)).toBeCloseTo(6 * 13 * 0.58, 9)
    expect(approxTextWidth('Slide', 40, 0, 0.6)).toBeCloseTo(5 * 40 * 0.6, 9)
  })
  it('letterSpacing rides per character, Latin unchanged', () => {
    expect(approxTextWidth('abc', 10, 2)).toBeCloseTo(3 * 10 * 0.55 + 3 * 2, 9)
  })
  it('Hangul text measures ~1.67× the Latin estimate, not 0.55 em per glyph', () => {
    const hangul = '한글 디자인' // 5 syllables + 1 space = 6 code points
    const latinEstimate = 6 * 20 * 0.55 // 66 px (the old bug)
    const fixed = approxTextWidth(hangul, 20)
    expect(fixed).toBeGreaterThan(latinEstimate * 1.5)
    expect(fixed).toBeCloseTo(5 * 20 * 0.92 + 20 * 0.55, 5) // syllables + the space
  })
  it('CJK ideographs measure a full em each', () => {
    expect(approxTextWidth('中文', 30)).toBe(2 * 30 * 1.0)
  })
  it('mixed Latin + Hangul + CJK sums per-script advances', () => {
    expect(approxTextWidth('A가中', 10)).toBe(10 * (0.55 + 0.92 + 1.0))
  })
  it('empty string is zero', () => {
    expect(approxTextWidth('', 12)).toBe(0)
  })
})

describe('charSlots — the chart truncation budget', () => {
  it('pure Latin occupies its character count (the old slot rule)', () => {
    expect(charSlots('abcdef')).toBe(6)
    expect(charSlots('abcdef', 0.58)).toBeCloseTo(6, 6)
  })
  it('CJK glyphs occupy ≈1.8 Latin slots, Hangul ≈1.7', () => {
    expect(charSlots('中')).toBeCloseTo(1.0 / LATIN_EM, 6)
    expect(charSlots('가')).toBeCloseTo(0.92 / LATIN_EM, 6)
  })
})
