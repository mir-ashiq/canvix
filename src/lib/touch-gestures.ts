/**
 * v0.35 (M1) — touch-gesture decision constants and pure helpers.
 *
 * Pure on purpose (no React, no store, no db imports — the same rule the
 * agent modules follow): the vitest node environment can pin every
 * decision here without booting a canvas. CanvasStage applies these; the
 * unit tests keep them honest.
 */

/** long-press → context menu arm time. 480ms sits inside the 400–600ms
 *  band native platforms use — fast enough to feel responsive, slow
 *  enough never to fire during a deliberate slow drag start. */
export const LONG_PRESS_MS = 480

/** movement (px, screen space) that cancels an armed long-press. 12px is
 *  above Konva's drag threshold so a real drag always cancels, and below
 *  a thumb's jitter on a phone so an accidental twitch never abandons a
 *  still press. */
export const LONG_PRESS_SLOP_PX = 12

/**
 * Selection chrome for the Transformer, in SCREEN px. Konva's Transformer
 * overrides getAbsoluteTransform to ignore its ancestors' transforms — it
 * renders its chrome in absolute stage px whatever the surrounding zoom
 * group does — so CanvasStage passes these values straight through.
 * Touch: 24×24 targets meet WCAG 2.5.8 (Target Size, Minimum, AA). Mouse:
 * the canva-measured 10px. (Historical note: the pre-v0.35 code divided
 * these by zoom, double-compensating — anchors rendered at size/zoom
 * screen px and Konva's corner rotate zones, anchorSize×2, grew large
 * enough to swallow taps far outside a selected element.)
 */
export function selectionChrome(coarse: boolean) {
  return coarse
    ? { anchorSize: 24, anchorCornerRadius: 12, rotateAnchorOffset: 36, padding: 6, borderStrokeWidth: 2.5 }
    : { anchorSize: 10, anchorCornerRadius: 5, rotateAnchorOffset: 26, padding: 2, borderStrokeWidth: 2 }
}

/**
 * Hit-stroke floor for line-like elements (thin strokes are
 * near-impossible to tap at phone zoom — the old 14-page-px floor is
 * ~4 screen px at fit zoom). A coarse-pointer floor of 44 local px ≈
 * 12–18 screen px at typical fit zoom: a 3× improvement. Deliberately
 * NOT zoom-scaled — a zoom-scaled value would need a zoom prop on every
 * memoized ElementNode and the whole canvas would re-render on each
 * pinch frame. The zoom-exact 24-screen-px target stays M3 polish.
 */
export function hitStrokeFloor(coarse: boolean): number {
  return coarse ? 44 : 14
}

/**
 * Double-tap zoom decision (canva-mobile toggle): below 100% a
 * double-tap zooms to exactly 100% anchored at the tap point; at/above
 * it the double-tap returns to the fit view.
 */
export function dblTapZoomTarget(zoom: number): number | 'fit' {
  return zoom < 1 ? 1 : 'fit'
}

/**
 * Anchored zoom: the page point that sat under (screenX, screenY) before
 * the zoom change stays under it after — the same math the pinch handler
 * and the zoom-menu centering use, factored out so tests can pin it.
 */
export function anchoredPan(
  pagePt: { x: number; y: number },
  zoom: number,
  screenPt: { x: number; y: number },
): { x: number; y: number } {
  return { x: screenPt.x - pagePt.x * zoom, y: screenPt.y - pagePt.y * zoom }
}

/** Armed long-press cancellation: moved beyond the slop circle. */
export function longPressCancelled(
  start: { x: number; y: number },
  current: { x: number; y: number },
): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) > LONG_PRESS_SLOP_PX
}
