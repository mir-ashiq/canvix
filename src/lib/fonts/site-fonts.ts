// ─────────────────────────────────────────────────────────────
// Site fonts (v0.31.4, issue #127): operator-registered, locally
// hosted font families for self-hosted deployments.
//
// Set CANVIX_CUSTOM_FONTS to a directory (container-mountable) that
// holds a `fonts.json` manifest plus the font files it references:
//
//   [
//     { "family": "Acme Corp Sans", "category": "sans",
//       "weights": { "400": "acme-regular.ttf", "700": "acme-bold.ttf" } }
//   ]
//
// Families appear in the editor font dropdown (a "site" section), in
// the MCP list_fonts tool, and embed into vector PDF exports — no
// Google Fonts hop, so a fully air-gapped instance keeps real font
// fidelity. Per-user uploads remain a separate system
// (/api/fonts/custom, Media table).
//
// This module is server-only (fs access); the client consumes the
// registry through /api/fonts/site (list) and /api/fonts/site/<file>
// (bytes, immutable cache).
// ─────────────────────────────────────────────────────────────

import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

export interface SiteFont {
  family: string
  category: 'sans' | 'serif' | 'display' | 'handwriting' | 'mono'
  /** weight → file name inside the directory */
  weights: Record<string, string>
}

const CATEGORIES = ['sans', 'serif', 'display', 'handwriting', 'mono'] as const
type SiteCategory = (typeof CATEGORIES)[number]
const FILE_RE = /^[A-Za-z0-9._-]+$/
const WEIGHT_RE = /^(?:400|500|600|700|800|900|normal|bold)$/
const FAMILY_RE = /^[A-Za-z0-9]+(?:[ '-][A-Za-z0-9]+)*$/

/** cache keyed by manifest mtime — a container restart or a touch
 *  of fonts.json is all it takes to pick up changes; per-request
 *  stat keeps hot paths cheap */
let cache: { mtimeMs: number; dir: string; fonts: SiteFont[] } | null = null

function customFontsDir(): string | null {
  const dir = process.env.CANVIX_CUSTOM_FONTS
  return dir && dir.trim() ? path.resolve(dir.trim()) : null
}

/** parse + validate the manifest; malformed entries are dropped with
 *  a server-side warning (an operator typo must never take the app
 *  down), traversal-shaped file names are rejected outright */
function parseManifest(json: unknown, source: string): SiteFont[] {
  if (!Array.isArray(json)) return []
  const out: SiteFont[] = []
  for (const raw of json) {
    if (typeof raw !== 'object' || raw === null) continue
    const entry = raw as Record<string, unknown>
    const family = typeof entry.family === 'string' ? entry.family.trim() : ''
    const category: SiteCategory =
      typeof entry.category === 'string' && (CATEGORIES as readonly string[]).includes(entry.category)
        ? (entry.category as SiteCategory)
        : 'sans'
    const weightsRaw = entry.weights
    if (!family || family.length > 60 || !FAMILY_RE.test(family)) {
      console.warn(`[site-fonts] ${source}: skipping entry with invalid family ${JSON.stringify(family)}`)
      continue
    }
    const weights: Record<string, string> = {}
    if (typeof weightsRaw === 'object' && weightsRaw !== null) {
      for (const [w, file] of Object.entries(weightsRaw as Record<string, unknown>)) {
        if (typeof file !== 'string') continue
        if (!WEIGHT_RE.test(w) || !FILE_RE.test(file) || file.includes('..')) {
          console.warn(`[site-fonts] ${source}: skipping ${family} weight ${JSON.stringify(w)} (bad weight or file name)`)
          continue
        }
        weights[w] = file
      }
    }
    if (!Object.keys(weights).length) {
      console.warn(`[site-fonts] ${source}: skipping ${family} (no usable weights)`)
      continue
    }
    if (out.some((f) => f.family === family)) {
      console.warn(`[site-fonts] ${source}: skipping duplicate family ${family}`)
      continue
    }
    out.push({ family, category, weights })
  }
  return out
}

/** the site font registry (empty array when CANVIX_CUSTOM_FONTS is
 *  unset or unreadable — the app behaves exactly as before) */
export async function getSiteFonts(): Promise<SiteFont[]> {
  const dir = customFontsDir()
  if (!dir) return []
  try {
    const manifestPath = path.join(dir, 'fonts.json')
    const [json, m] = await Promise.all([readFile(manifestPath, 'utf8'), stat(manifestPath)])
    if (cache && cache.dir === dir && cache.mtimeMs === m.mtimeMs) return cache.fonts
    const fonts = parseManifest(JSON.parse(json), manifestPath)
    cache = { dir, mtimeMs: m.mtimeMs, fonts }
    return fonts
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`[site-fonts] could not read ${dir}/fonts.json:`, (err as Error).message)
    }
    return []
  }
}

/** find a site family (used by the /api/fonts/ttf resolver so PDF
 *  export embeds site fonts instead of falling back to std-14) */
export async function siteFontByFamily(family: string): Promise<SiteFont | null> {
  const fonts = await getSiteFonts()
  const hit = fonts.find((f) => f.family === family)
  return hit ?? null
}

/** resolve the closest available weight file (PDF export asks for the
 *  text element's exact weight; a family that ships only 400 + 700
 *  still embeds for a 600 request — same substitution every OS does) */
export function pickWeight(font: SiteFont, wanted: number): { weight: string; file: string } | null {
  const numeric = Object.keys(font.weights).map(Number).filter((n) => Number.isFinite(n))
  if (numeric.length) {
    const closest = numeric.reduce((a, b) => (Math.abs(b - wanted) < Math.abs(a - wanted) ? b : a))
    return { weight: String(closest), file: font.weights[String(closest)] }
  }
  const first = Object.entries(font.weights)[0]
  return first ? { weight: first[0], file: first[1] } : null
}
