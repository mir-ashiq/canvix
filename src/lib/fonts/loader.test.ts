import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The loader keeps module state (the epoch, the one font-set listener),
// so each test imports a fresh copy against stubbed browser globals.
async function freshLoader() {
  vi.resetModules()
  return import('./loader')
}

describe('fonts-loaded broadcast', () => {
  let fontSet: EventTarget

  beforeEach(() => {
    fontSet = new EventTarget()
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { fonts: fontSet })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('tells subscribers, and counts, each time the document finishes loading fonts', async () => {
    const { getFontEpoch, subscribeFontsLoaded } = await freshLoader()
    const seen: number[] = []
    const unsubscribe = subscribeFontsLoaded(() => seen.push(getFontEpoch()))
    expect(getFontEpoch()).toBe(0)

    fontSet.dispatchEvent(new Event('loadingdone'))
    fontSet.dispatchEvent(new Event('loadingdone'))
    expect(seen).toEqual([1, 2])

    unsubscribe()
    fontSet.dispatchEvent(new Event('loadingdone'))
    expect(seen).toEqual([1, 2])
    expect(getFontEpoch()).toBe(3)
  })

  it('listens to the font set once, however many subscribers there are', async () => {
    const { getFontEpoch, subscribeFontsLoaded } = await freshLoader()
    const a = vi.fn()
    const b = vi.fn()
    subscribeFontsLoaded(a)
    subscribeFontsLoaded(b)

    fontSet.dispatchEvent(new Event('loadingdone'))
    expect(getFontEpoch()).toBe(1)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a browser', async () => {
    vi.unstubAllGlobals()
    const { getFontEpoch, subscribeFontsLoaded } = await freshLoader()
    const unsubscribe = subscribeFontsLoaded(() => undefined)
    expect(getFontEpoch()).toBe(0)
    expect(() => unsubscribe()).not.toThrow()
  })
})
