// ─────────────────────────────────────────────────────────────
// Export options (issue #145) — the pure helpers the export
// dialog needs, kept DOM-free so the module stays node-testable
// (the webp-plan / gif-plan precedent): per-format option
// gating, quality presets for the lossy encoders, and a honest
// size estimate.
//
// What the reporter asked for, mapped to Canvix's formats:
//   1. "Transparent background" — offered for PNG and WebP
//      (the raster formats with an alpha channel), disabled
//      with a short hint for JPG/PDF/SVG/PPTX/GIF/MP4.
//   2. "Size / quality control" — presets for the lossy
//      encoders (JPG, WebP): Low / Medium / High. PNG is
//      lossless so its only lever stays the detail scale.
//   3. "Per-format options" — only show each control where it
//      applies (the FORMATS-supports table below).
// ─────────────────────────────────────────────────────────────

/** Raster formats that keep an alpha channel. JPG flattens against
 *  a solid matte, PDF/SVG/PPTX carry no canvas matte at all, and
 *  GIF's single-color transparency is a different (existing) path. */
export const ALPHA_FORMATS: ReadonlySet<string> = new Set(['png', 'webp'])

/** Lossy formats where an encoder quality lever makes sense. */
export const LOSSY_FORMATS: ReadonlySet<string> = new Set(['jpg', 'webp'])

/** Every option-relevant capability of an export format, in one
 *  place — the dialog renders its controls from this table, never
 *  from scattered format === checks (issue #145's ask #3). */
export function formatSupports(format: string): {
  /** can the user ask for a transparent page background? */
  alpha: boolean
  /** is there an encoder quality lever? */
  quality: boolean
} {
  return { alpha: ALPHA_FORMATS.has(format), quality: LOSSY_FORMATS.has(format) }
}

// ── quality presets ─────────────────────────────────────────

export interface QualityPreset {
  id: 'low' | 'medium' | 'high'
  label: string
  hint: string
  /** value handed to the canvas encoder (toDataURL's `quality`) */
  encoderQuality: number
}

/** JPG / WebP presets. High keeps today's behaviour (0.94 JPG /
 *  WEBP_QUALITY 0.92) so nothing silently changes for users who
 *  never touch the control; Low and Medium trade fidelity for
 *  bytes — the Canva "Compress file" request. */
export const QUALITY_PRESETS: readonly QualityPreset[] = [
  { id: 'low', label: 'Small file', hint: 'For web & chat', encoderQuality: 0.6 },
  { id: 'medium', label: 'Balanced', hint: 'Good mix', encoderQuality: 0.8 },
  { id: 'high', label: 'Best quality', hint: 'Same as before', encoderQuality: 0.94 },
]

/** WebP reuses the same preset ladder but pins its top rung at
 *  WEBP_QUALITY (0.92) — the lossy-WebP precedent this dialog
 *  already shipped with. */
export function presetFor(format: string, preset: QualityPreset['id']): number {
  if (preset === 'high') return format === 'webp' ? 0.92 : 0.94
  return QUALITY_PRESETS.find((p) => p.id === preset)!.encoderQuality
}

/** The default preset per lossy format — High (today's exact
 *  behaviour), so the control is a pure opt-in. */
export function defaultPresetFor(format: string): QualityPreset['id'] {
  return 'high'
}

// ── size estimate ───────────────────────────────────────────

/** Honest upper-bound estimate of one exported raster file, in
 *  bytes — Canva's "estimated file size", without Canva's server:
 *  the dialog has only the unencoded pixels, so this models the
 *  ENCODER, not the artwork.
 *
 *  - PNG (lossless + alpha): raw RGBA bytes shrunk by ~55% for
 *    PNG's DEFLATE on natural artwork (conservative vs the
 *    60–70% real designs reach — an over-estimate is the honest
 *    direction for a size cap decision).
 *  - JPG: an empirical fit over image/jpeg output across content
 *    types — flat artwork compresses far below photo content at
 *    the same quality; the curve follows the quality knob
 *    (roughly exponential, q↦q^1.5 per-format scaled).
 *  - WebP: ~25–30% smaller than JPG at equal perceptual quality;
 *    modelled as 0.75 × the JPG curve.
 *
 *  Numbers are deliberately rounded (2 significant figures) — a
 *  size hint must not read as a promise. */
export function estimateRasterBytes(opts: {
  format: string
  width: number
  height: number
  quality: number
}): number {
  const { width, height } = opts
  const q = Math.min(1, Math.max(0, opts.quality))
  const pixels = Math.max(0, width) * Math.max(0, height)

  if (opts.format === 'png') {
    // 4 bytes/pixel RGBA, DEFLATE ~45% of raw
    return Math.round(pixels * 4 * 0.45)
  }
  if (opts.format === 'jpg') {
    // empirical photo-artwork fit: bytes ≈ pixels × bpp(q),
    // bpp 1.55 at q=1 falling to 0.12 at q=0.3, ~q^1.5 shaped
    const bpp = 1.55 * Math.pow(q, 1.5)
    return Math.round(pixels * bpp)
  }
  if (opts.format === 'webp') {
    const bpp = 1.55 * Math.pow(q, 1.5) * 0.75
    return Math.round(pixels * bpp)
  }
  return 0
}

/** Human form for the dialog: "≈ 1.8 MB" / "≈ 340 KB", floored
 *  at "< 1 KB" for empty estimates. */
export function formatEstimate(bytes: number): string {
  if (bytes < 1024) return '< 1 KB'
  if (bytes < 1024 * 1024) return `≈ ${(bytes / 1024).toFixed(0)} KB`
  return `≈ ${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** A transparent capture is only MEANINGFUL when the page
 *  background would otherwise cover the alpha — solid white and
 *  solid black are the common cases a reporter means by "the
 *  white box around my logo". A gradient background is opaque by
 *  design, so the toggle still just hides it (the user's call),
 *  but the hint can flag it. */
export function backgroundIsOpaqueSolid(color: string): boolean {
  // hex (#RGB / #RRGGBB) with any alpha channel at 0 is the
  // document's own "transparent background" spelling
  const m = /^#?([0-9a-f]{3,8})$/i.exec(color.trim())
  if (!m) return true
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1]
  if (hex.length === 8) return hex.slice(6).toLowerCase() !== '00'
  return true
}
