import * as React from 'react'
import type Konva from 'konva'
import { getFontEpoch, subscribeFontsLoaded } from '@/lib/fonts/loader'

/**
 * A counter that goes up each time a webfont finishes loading. Text
 * laid out before its font arrived was measured with a fallback face,
 * so anything that measures text depends on this: use it as a memo
 * dependency, or let the re-render it causes recompute the layout.
 */
export function useFontEpoch(): number {
  return React.useSyncExternalStore(subscribeFontsLoaded, getFontEpoch, () => 0)
}

/**
 * Konva measures a text node when its attributes change and never
 * again, so a node created before its font arrived keeps the fallback
 * face's line breaks and widths: centred text sits off-centre and long
 * lines spill out of their box. Re-measure every text node of the stage
 * with the faces that are loaded now, then repaint. A re-measured node
 * can change height without telling the transformer around it, so the
 * selection boxes are refreshed as well.
 */
export function remeasureStageText(stage: Konva.Stage | null): void {
  if (!stage) return
  for (const node of stage.find('Text, TextPath')) (node as Konva.Text)._setTextData()
  for (const tr of stage.find('Transformer')) (tr as Konva.Transformer).forceUpdate()
  stage.batchDraw()
}

/** Re-measure and repaint the stage's text whenever a webfont loads. */
export function useRemeasureTextOnFontLoad(stageRef: React.RefObject<Konva.Stage | null>): void {
  const epoch = useFontEpoch()
  React.useEffect(() => {
    if (epoch > 0) remeasureStageText(stageRef.current)
  }, [epoch, stageRef])
}
