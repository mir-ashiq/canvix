import { describe, expect, it } from 'vitest'
import {
  ALPHA_FORMATS,
  LOSSY_FORMATS,
  QUALITY_PRESETS,
  backgroundIsOpaqueSolid,
  defaultPresetFor,
  estimateRasterBytes,
  formatEstimate,
  formatSupports,
  presetFor,
} from './export-options'

/** issue #145: the export-dialog option set — per-format gating,
 *  the quality ladder for the lossy encoders, and the size hint. */

describe('formatSupports — the per-format option table (ask #3)', () => {
  it('offers transparency ONLY for the alpha formats (ask #1)', () => {
    expect(formatSupports('png').alpha).toBe(true)
    expect(formatSupports('webp').alpha).toBe(true)
    // every format that cannot keep alpha must not offer the toggle
    for (const f of ['jpg', 'pdf', 'svg', 'pptx', 'mp4', 'gif']) {
      expect(formatSupports(f).alpha, `${f} must not offer transparency`).toBe(false)
    }
  })

  it('offers the quality lever ONLY for the lossy formats (ask #2)', () => {
    expect(formatSupports('jpg').quality).toBe(true)
    expect(formatSupports('webp').quality).toBe(true)
    // PNG is lossless; the vector/doc/video formats have no encoder knob
    for (const f of ['png', 'pdf', 'svg', 'pptx', 'mp4', 'gif']) {
      expect(formatSupports(f).quality, `${f} must not offer quality`).toBe(false)
    }
  })

  it('unknown formats support neither option (fail-closed)', () => {
    expect(formatSupports('tiff').alpha).toBe(false)
    expect(formatSupports('tiff').quality).toBe(false)
  })

  it('the published sets match the table', () => {
    expect([...ALPHA_FORMATS].sort()).toEqual(['png', 'webp'])
    expect([...LOSSY_FORMATS].sort()).toEqual(['jpg', 'webp'])
  })
})

describe('quality presets (ask #2)', () => {
  it('High is today’s exact behaviour — the control is a pure opt-in', () => {
    expect(presetFor('jpg', 'high')).toBe(0.94)
    expect(presetFor('webp', 'high')).toBe(0.92) // the WEBP_QUALITY heritage
  })

  it('the ladder descends: low < medium < high for every lossy format', () => {
    for (const f of ['jpg', 'webp']) {
      const low = presetFor(f, 'low')
      const medium = presetFor(f, 'medium')
      const high = presetFor(f, 'high')
      expect(low).toBeLessThan(medium)
      expect(medium).toBeLessThan(high)
    }
  })

  it('all three presets exist with labels and hints the dialog renders', () => {
    expect(QUALITY_PRESETS.map((p) => p.id)).toEqual(['low', 'medium', 'high'])
    for (const p of QUALITY_PRESETS) {
      expect(p.label.length).toBeGreaterThan(0)
      expect(p.hint.length).toBeGreaterThan(0)
    }
  })

  it('the default preset is High for both lossy formats', () => {
    expect(defaultPresetFor('jpg')).toBe('high')
    expect(defaultPresetFor('webp')).toBe('high')
  })
})

describe('estimateRasterBytes — the honest size hint', () => {
  const W = 2160
  const H = 1440 // a 1080×720 design at 2×

  it('PNG ignores the quality lever (lossless)', () => {
    expect(estimateRasterBytes({ format: 'png', width: W, height: H, quality: 0.3 })).toBe(
      estimateRasterBytes({ format: 'png', width: W, height: H, quality: 0.95 }),
    )
  })

  it('JPG estimates shrink monotonically as quality drops', () => {
    const high = estimateRasterBytes({ format: 'jpg', width: W, height: H, quality: 0.94 })
    const medium = estimateRasterBytes({ format: 'jpg', width: W, height: H, quality: 0.8 })
    const low = estimateRasterBytes({ format: 'jpg', width: W, height: H, quality: 0.6 })
    expect(low).toBeLessThan(medium)
    expect(medium).toBeLessThan(high)
  })

  it('WebP undercuts JPG at the same quality — its selling point', () => {
    const jpg = estimateRasterBytes({ format: 'jpg', width: W, height: H, quality: 0.8 })
    const webp = estimateRasterBytes({ format: 'webp', width: W, height: H, quality: 0.8 })
    expect(webp).toBeLessThan(jpg)
  })

  it('scales with resolution (the 1×/2×/3× detail lever)', () => {
    const one = estimateRasterBytes({ format: 'jpg', width: 1080, height: 720, quality: 0.8 })
    const four = estimateRasterBytes({ format: 'jpg', width: 2160, height: 1440, quality: 0.8 })
    expect(four).toBeGreaterThan(one * 3)
  })

  it('clamps hostile inputs instead of throwing (quality bounds, empty canvas)', () => {
    expect(estimateRasterBytes({ format: 'jpg', width: W, height: H, quality: 7 })).toBe(
      estimateRasterBytes({ format: 'jpg', width: W, height: H, quality: 1 }),
    )
    expect(estimateRasterBytes({ format: 'jpg', width: 0, height: H, quality: 0.8 })).toBe(0)
  })

  it('unknown formats estimate zero (fail-closed, never a bogus number)', () => {
    expect(estimateRasterBytes({ format: 'svg', width: W, height: H, quality: 0.8 })).toBe(0)
  })
})

describe('formatEstimate — the human string', () => {
  it('renders KB below a megabyte, MB above, "< 1 KB" at the floor', () => {
    expect(formatEstimate(0)).toBe('< 1 KB')
    expect(formatEstimate(512)).toBe('< 1 KB')
    expect(formatEstimate(340 * 1024)).toBe('≈ 340 KB')
    expect(formatEstimate(1.8 * 1024 * 1024)).toBe('≈ 1.8 MB')
  })
})

describe('backgroundIsOpaqueSolid — the toggle relevance hint', () => {
  it('flags the two solids users mean by "the box around my logo"', () => {
    expect(backgroundIsOpaqueSolid('#FFFFFF')).toBe(true)
    expect(backgroundIsOpaqueSolid('#000000')).toBe(true)
  })

  it('short hex and untrimmed input still resolve', () => {
    expect(backgroundIsOpaqueSolid('#fff')).toBe(true)
    expect(backgroundIsOpaqueSolid(' #FFF ')).toBe(true)
  })

  it('a zero-alpha hex is NOT opaque — transparency already granted', () => {
    expect(backgroundIsOpaqueSolid('#FFFFFF00')).toBe(false)
  })
})
