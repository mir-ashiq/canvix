// ─────────────────────────────────────────────────────────────
// Canvix v0.31.2 (issue #88, rough edge 3) — script-aware text
// width estimation for the font-less measures.
//
// Every renderer measures text with a canvas 2d context when one
// exists; when it doesn't (SSR, jsdom without the canvas API, the
// chart layout, PDF decoration fallbacks) they approximate the
// advance as `chars × fontSize × 0.55` — a Latin average that pays
// roughly half the real price of a Hangul or CJK glyph. Korean and
// Chinese text wrapped, truncated or underlined with that fallback
// overflowed its box before the browser ever measured it, and chart
// legend/axis labels (never canvas-measured at all) clipped in every
// renderer.
//
// This module classifies each CODE POINT by script and assigns the
// per-glyph em advance, so all fallbacks share one source of truth:
//
//   • CJK ideographs, kana, full-width forms, CJK punctuation: 1 em
//     (measured from the shipped Noto Sans SC: median advance
//     1.000 em for every one of these blocks)
//   • Hangul jamo + compatibility jamo: 0.92 em (measured in Noto
//     Sans SC; its syllable block is empty, but Google's Korean
//     fonts give precomposed syllables the same 0.92 em advance the
//     jamo carry — and the reporter measured ~0.9 em in the wild)
//   • everything else: the CALLER's Latin average, passed as
//     `defaultEm` (0.55 for the classic sites, 0.58/0.6 where those
//     were in use) — English estimation is unchanged (mathematically
//     equal to the old expression; only float rounding differs).
//
// Halfwidth forms (U+FF61–U+FFDC halfwidth kana/Hangul) intentionally
// fall to the default: they really are half-width.
// ─────────────────────────────────────────────────────────────

/** The classic Latin per-character average (median measured 0.553 em
 *  in Noto Sans SC lowercase — the constant the renderers grew up
 *  with). Kept as the default so Latin behavior is unchanged. */
export const LATIN_EM = 0.55

/** Measured Hangul advance (em) — jamo in Noto Sans SC. */
export const HANGUL_EM = 0.92

/** Measured CJK/kana/fullwidth advance (em). */
export const CJK_EM = 1.0

/**
 * The script-aware em advance of one code point, or null when the
 * character is not CJK/Hangul and the caller's Latin default should
 * apply. Surrogate pairs are handled by iterating code points
 * (`for…of`), so astral-plane CJK extensions classify correctly.
 */
export function charEm(ch: string): number | null {
  const cp = ch.codePointAt(0) ?? 0
  // Hangul: jamo, compatibility jamo, extended-A, syllables (+ ext-B)
  if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || (cp >= 0xa960 && cp <= 0xa97f) || (cp >= 0xac00 && cp <= 0xd7ff)) return HANGUL_EM
  // CJK punctuation + kana (incl. phonetic extensions)
  if ((cp >= 0x3000 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) return CJK_EM
  // CJK ideographs: unified (+ ext A) and compatibility
  if ((cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff)) return CJK_EM
  // fullwidth forms — U+FF61–U+FFDC are the halfwidth kana/Hangul and
  // stay on the Latin default (they really are ~half width)
  if (cp >= 0xff00 && cp <= 0xff60) return CJK_EM
  if (cp >= 0xffe0 && cp <= 0xffef) return CJK_EM
  // astral CJK extensions B onward
  if ((cp >= 0x20000 && cp <= 0x2fffd) || (cp >= 0x30000 && cp <= 0x3fffd)) return CJK_EM
  return null
}

/**
 * The font-less width estimate: sum of per-glyph em advances times
 * the font size, plus `letterSpacing` per glyph. Iterates code
 * points, so astral-plane characters count (and space) once.
 *
 * For pure-Latin text this is exactly the historical
 * `text.length × fontSize × defaultEm + letterSpacing × text.length`
 * (BMP Latin: code points == UTF-16 units), which is the compatibility
 * contract — English rendering is unchanged.
 */
export function approxTextWidth(text: string, fontSize: number, letterSpacing = 0, defaultEm = LATIN_EM): number {
  let em = 0
  let count = 0
  for (const ch of text) {
    em += charEm(ch) ?? defaultEm
    count += 1
  }
  return em * fontSize + letterSpacing * count
}

/**
 * The number of `defaultEm`-wide slots a string occupies — CJK/Hangul
 * glyphs consume their real advance (1 em ≈ 1.8 Latin slots, Hangul
 * ≈ 1.7). Used by the chart label truncator so a Korean axis label
 * cuts at the width that actually fits the band, while a Latin label
 * truncates at exactly the character count the old formula chose.
 */
export function charSlots(text: string, defaultEm = LATIN_EM): number {
  let slots = 0
  for (const ch of text) slots += (charEm(ch) ?? defaultEm) / defaultEm
  return slots
}
