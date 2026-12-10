'use client'

import Konva from 'konva'

/**
 * Shared mutable bridge between the editor store (autosave / export)
 * and the live Konva stage. Set by CanvasStage on mount.
 */
export const canvasBridge: {
  stage: Konva.Stage | null
  layer: Konva.Layer | null
  pageWidth: number
  pageHeight: number
  zoom: number
  pan: { x: number; y: number }
  fitToScreen: (() => void) | null
  refreshTransformer: (() => void) | null
  captureThumbnail: (() => Promise<string | null>) | null
} = {
  stage: null,
  layer: null,
  pageWidth: 1080,
  pageHeight: 1080,
  zoom: 1,
  pan: { x: 0, y: 0 },
  fitToScreen: null,
  refreshTransformer: null,
  captureThumbnail: null,
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

/**
 * Capture the current stage page as a dataURL, cropped & clipped to the page
 * bounds at the given output scale. Must be called while the desired page is shown.
 *
 * v0.31.4 (issue #128): captures the ELEMENTS layer only — the stage
 * canvas also carries the interaction layer (Transformer handles,
 * selection border, snap guides, marquee), which used to end up in
 * Recent-designs thumbnails and raster exports whenever they were
 * visible at capture time. The grid overlay (a named group inside
 * the elements layer, beneath the artwork) is hidden for the duration of
 * the capture and restored right after.
 *
 * Issue #145: `transparentBackground` skips the page background rect
 * (name="page-bg") for the capture, keeping the alpha channel — the
 * "no white box around my logo" export. Offered only for PNG/WebP,
 * the formats whose encoder keeps alpha (see src/lib/export-options.ts);
 * JPEG callers must not pass it (their encoder flattens to black).
 */
export async function captureStage(opts: {
  pixelScale: number
  mimeType?: 'image/png' | 'image/jpeg' | 'image/webp'
  quality?: number
  transparentBackground?: boolean
}): Promise<string> {
  const { stage, layer, pageWidth, pageHeight, zoom, pan } = canvasBridge
  if (!stage || !layer) throw new Error('Canvas not ready')

  const rect = {
    x: pan.x,
    y: pan.y,
    width: pageWidth * zoom,
    height: pageHeight * zoom,
  }

  // clip the elements layer to the page rect (in stage/screen coords)
  const prevClip = layer.clip()
  layer.clip({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })

  // hide the grid for the capture (restored below, whatever happens)
  const grid = layer.findOne('.grid')
  const gridWasVisible = grid ? grid.visible() : false
  if (grid && gridWasVisible) grid.visible(false)
  // issue #145: skip the page background rect — the alpha channel
  // survives for PNG/WebP exports (restored in the same finally)
  const pageBg = layer.findOne('.page-bg')
  const bgWasVisible = pageBg ? pageBg.visible() : false
  if (pageBg && opts.transparentBackground) pageBg.visible(false)
  layer.batchDraw()
  try {
    await nextFrame()

    const url = layer.toDataURL({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      pixelRatio: opts.pixelScale / zoom,
      mimeType: opts.mimeType ?? 'image/png',
      quality: opts.quality ?? 0.92,
    })

    return url
  } finally {
    // restore clip + grid + page-background state
    if (prevClip) layer.clip(prevClip)
    else layer.clip(null)
    if (grid && gridWasVisible) grid.visible(true)
    if (pageBg && bgWasVisible) pageBg.visible(true)
    layer.batchDraw()
  }
}

/** Small thumbnail capture (max ~360px wide). */
export async function captureThumbnail(): Promise<string | null> {
  const { pageWidth } = canvasBridge
  if (!canvasBridge.stage) return null
  const scale = Math.min(360 / pageWidth, 1)
  try {
    return await captureStage({ pixelScale: scale, mimeType: 'image/jpeg', quality: 0.8 })
  } catch {
    return null
  }
}
