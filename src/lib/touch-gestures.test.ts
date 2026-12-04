import { describe, expect, it } from 'vitest'
import {
  anchoredPan,
  dblTapZoomTarget,
  hitStrokeFloor,
  longPressCancelled,
  LONG_PRESS_MS,
  LONG_PRESS_SLOP_PX,
  selectionChrome,
} from './touch-gestures'

/** v0.35 (M1) — the touch-gesture decisions, pinned. These constants
 *  ARE the touch-first behaviour (arm time, slop, chrome size, zoom
 *  toggle), so a regression here is a regression users feel. */
describe('touch gestures (v0.35 M1)', () => {
  it('long-press timing sits in the native 400–600ms band with a positive slop', () => {
    expect(LONG_PRESS_MS).toBeGreaterThanOrEqual(400)
    expect(LONG_PRESS_MS).toBeLessThanOrEqual(600)
    expect(LONG_PRESS_SLOP_PX).toBeGreaterThan(0)
  })

  it('touch selection chrome meets WCAG 2.5.8 (24×24 minimum); mouse chrome stays canva-sized', () => {
    const touch = selectionChrome(true)
    expect(touch.anchorSize).toBeGreaterThanOrEqual(24)
    const mouse = selectionChrome(false)
    expect(mouse.anchorSize).toBe(10)
    // the rotation handle must sit clear of the corner anchors
    expect(touch.rotateAnchorOffset).toBeGreaterThan(touch.anchorSize)
    expect(mouse.rotateAnchorOffset).toBeGreaterThan(mouse.anchorSize)
  })

  it('thin strokes widen their hit area for coarse pointers only', () => {
    expect(hitStrokeFloor(true)).toBeGreaterThan(hitStrokeFloor(false))
    // the touch floor is a real improvement, not a token bump
    expect(hitStrokeFloor(true)).toBeGreaterThanOrEqual(3 * hitStrokeFloor(false))
  })

  it('double-tap zooms in below 100% and returns to fit at/above', () => {
    expect(dblTapZoomTarget(0.27)).toBe(1)
    expect(dblTapZoomTarget(0.999)).toBe(1)
    expect(dblTapZoomTarget(1)).toBe('fit')
    expect(dblTapZoomTarget(2.5)).toBe('fit')
  })

  it('anchored zoom keeps the tapped page point under the finger', () => {
    // page point (100, 200) at screen (300, 400), zooming 0.5 → 1
    const next = anchoredPan({ x: 100, y: 200 }, 1, { x: 300, y: 400 })
    expect(next).toEqual({ x: 200, y: 200 })
    // mapping the screen point back through the new pan/zoom recovers
    // exactly the page point that was tapped
    expect((300 - next.x) / 1).toBe(100)
    expect((400 - next.y) / 1).toBe(200)
  })

  it('long-press cancels only beyond the slop circle', () => {
    const start = { x: 100, y: 100 }
    // exactly on the circle → still a press (strictly-beyond cancels)
    expect(longPressCancelled(start, { x: 100 + LONG_PRESS_SLOP_PX, y: 100 })).toBe(false)
    expect(longPressCancelled(start, { x: 100, y: 100 + LONG_PRESS_SLOP_PX + 0.5 })).toBe(true)
    // a diagonal wobble inside the circle stays armed
    expect(longPressCancelled(start, { x: 108, y: 108 })).toBe(false)
  })
})
