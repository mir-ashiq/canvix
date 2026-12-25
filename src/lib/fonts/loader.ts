// ─────────────────────────────────────────────────────────────
// Canvix on-demand font loader (v0.17 Wave 2).
//
// With a 369-family catalog, preloading everything is off the table.
// The historic 63 families stay on the layout <link>; every other
// family loads here the moment it is previewed or used:
//
//   ensureFontLoaded('Shrikhand')            — css2 <link> injection
//   ensureDocumentFonts(pages)               — scan a document's text
//   registerCustomFont(family, url, format)  — FontFace from /api/media
//
// Konva stages don't redraw on webfont arrival, and they keep the
// measurements they took with the fallback face. So whenever a face
// finishes loading we broadcast `canvix:fonts-loaded`; the stages
// listen (hooks/use-fonts-loaded.ts), re-measure their text and
// repaint.
// ─────────────────────────────────────────────────────────────

import { FONTS, PRELOADED_FONTS } from './catalog'
import type { PageData } from '../types'

const injected = new Set<string>()

/** css2 axis string for a family ('400;700' etc.) */
export function weightAxisFor(family: string): string {
  const entry = FONTS.find((f) => f.family === family)
  return (entry?.weights ?? '400,700').split(',').join(';')
}

let fontEpoch = 0

/** how many times a font has finished loading in this session */
export function getFontEpoch(): number {
  return fontEpoch
}

function broadcastFontsLoaded() {
  if (typeof window === 'undefined') return
  fontEpoch++
  window.dispatchEvent(new CustomEvent('canvix:fonts-loaded'))
}

let watchingFontSet = false

/**
 * The browser fetches a face only when something first draws with it,
 * and that is usually the canvas itself: the stylesheet is there, the
 * first paint uses the fallback, and the file arrives afterwards. That
 * goes for the preloaded families on a cold cache as much as for the
 * on-demand ones, so listen to the document's own font set rather than
 * to the paths in this file alone.
 */
function watchFontSet() {
  if (watchingFontSet || typeof document === 'undefined' || !document.fonts?.addEventListener) return
  watchingFontSet = true
  document.fonts.addEventListener('loadingdone', broadcastFontsLoaded)
}

/** Call back each time a font finishes loading. Returns the unsubscribe. */
export function subscribeFontsLoaded(onLoaded: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  watchFontSet()
  window.addEventListener('canvix:fonts-loaded', onLoaded)
  return () => window.removeEventListener('canvix:fonts-loaded', onLoaded)
}

/**
 * Load a Google-font family on demand. No-op for preloaded families,
 * SSR, unknown families (they may be custom uploads) and repeat calls.
 */
export function ensureFontLoaded(family: string): void {
  if (typeof document === 'undefined') return
  if (!family || PRELOADED_FONTS.has(family) || injected.has(family)) return
  // only load catalog families through the Google path — custom uploads
  // register via registerCustomFont instead
  if (!FONTS.some((f) => f.family === family)) return
  injected.add(family)
  const id = `canvix-font-${family.replace(/[^a-zA-Z0-9]/g, '-')}`
  if (document.getElementById(id)) return
  const link = document.createElement('link')
  link.id = id
  link.rel = 'stylesheet'
  link.href = `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, '+')}:wght@${weightAxisFor(family)}&display=swap`
  link.onload = () => {
    void document.fonts.ready.then(broadcastFontsLoaded)
  }
  document.head.appendChild(link)
}

/**
 * Ensure every font family used by a document's text elements is
 * loaded (editor open, template apply, preview mount).
 */
export function ensureDocumentFonts(pages: PageData[] | undefined): void {
  if (!pages?.length) return
  let sawNonCatalog = false
  for (const page of pages) {
    for (const el of page.elements ?? []) {
      if (el.type === 'text') {
        const family = (el as { fontFamily?: string }).fontFamily
        if (family) {
          ensureFontLoaded(family)
          // v0.31.4 (issue #127): families outside the Google catalog
          // may be operator-registered site fonts — register them so
          // the canvas renders the real faces (fire-and-forget; the
          // redraw broadcast fires when faces settle)
          if (!PRELOADED_FONTS.has(family) && !FONTS.some((f) => f.family === family)) sawNonCatalog = true
        }
      }
    }
  }
  if (sawNonCatalog) void loadSiteFonts()
}

// ── custom (uploaded) fonts ───────────────────────────────────

export interface CustomFont {
  id: string
  family: string
  url: string
  format: string
}

const customRegistered = new Map<string, Promise<void>>()

/** register an uploaded font with the document FontFace set */
export function registerCustomFont(font: CustomFont): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve()
  const existing = customRegistered.get(font.id)
  if (existing) return existing
  const p = (async () => {
    const res = await fetch(font.url)
    if (!res.ok) throw new Error(`font fetch failed (${res.status})`)
    const buf = await res.arrayBuffer()
    const face = new FontFace(font.family, buf, { weight: '400 700' })
    await face.load()
    document.fonts.add(face)
    broadcastFontsLoaded()
  })().catch((err) => {
    // failed registrations may be retried on next panel open
    customRegistered.delete(font.id)
    throw err
  })
  customRegistered.set(font.id, p)
  return p
}

/** fetch the caller's uploaded fonts and register them all */
export async function loadCustomFonts(): Promise<CustomFont[]> {
  if (typeof window === 'undefined') return []
  try {
    const res = await fetch('/api/fonts/custom', { cache: 'no-store' })
    if (!res.ok) return []
    const fonts = (await res.json()) as { fonts?: CustomFont[] }
    await Promise.allSettled((fonts.fonts ?? []).map((f) => registerCustomFont(f)))
    return fonts.fonts ?? []
  } catch {
    return []
  }
}

// ── site fonts (v0.31.4, issue #127) ─────────────────────────
// Operator-registered families served from CANVIX_CUSTOM_FONTS via
// /api/fonts/site — same pipeline as uploaded fonts (FontFace
// registration + redraw broadcast), but per-weight files and a
// manifest-shaped list. ensureFontLoaded stays Google-only; site
// families register through here (FontDropdown open, document open).

export interface SiteFontFace {
  family: string
  category: string
  /** weight → file name inside the operator directory */
  weights: Record<string, string>
}

const siteRegistered = new Map<string, Promise<void>>()
let siteList: SiteFontFace[] | null = null

export function siteFontUrl(file: string): string {
  return `/api/fonts/site/${encodeURIComponent(file)}`
}

async function registerSiteWeight(family: string, weight: string, file: string): Promise<void> {
  const res = await fetch(siteFontUrl(file))
  if (!res.ok) throw new Error(`site font fetch failed (${res.status})`)
  const buf = await res.arrayBuffer()
  const face = new FontFace(family, buf, {
    weight: weight === 'normal' ? '400' : weight === 'bold' ? '700' : weight,
  })
  await face.load()
  document.fonts.add(face)
}

/**
 * Fetch the site font list and register every weight face. Idempotent:
 * the list is cached and each family|weight registers once; failures
 * clear their slot so a later call can retry. Empty array when the
 * deployment registers no site fonts (or on SSR).
 */
export async function loadSiteFonts(): Promise<SiteFontFace[]> {
  if (typeof window === 'undefined') return []
  if (siteList) return siteList
  try {
    const res = await fetch('/api/fonts/site', { cache: 'no-store' })
    if (!res.ok) return []
    const data = (await res.json()) as { fonts?: SiteFontFace[] }
    siteList = data.fonts ?? []
    await Promise.allSettled(
      (siteList ?? []).flatMap((f) =>
        Object.entries(f.weights).map(([w, file]) => {
          const key = `${f.family}|${w}`
          const existing = siteRegistered.get(key)
          if (existing) return existing
          const p = registerSiteWeight(f.family, w, file)
            .then(() => broadcastFontsLoaded())
            .catch((err: unknown) => {
              siteRegistered.delete(key)
              throw err
            })
          siteRegistered.set(key, p)
          return p
        }),
      ),
    )
    return siteList
  } catch {
    return []
  }
}
