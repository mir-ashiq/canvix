// ─────────────────────────────────────────────────────────────
// Site fonts registry tests (v0.31.4, issue #127).
//
// Invariants:
//   1. no CANVIX_CUSTOM_FONTS → empty registry, app unchanged
//   2. a valid manifest parses (family / category / weight files)
//   3. malformed entries drop with the app staying up: bad family
//      names, traversal-shaped file names, bad weights, duplicates
//   4. mtime cache: touching fonts.json re-reads the manifest
//   5. pickWeight substitutes the closest available weight
// ─────────────────────────────────────────────────────────────

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getSiteFonts, pickWeight, siteFontByFamily, type SiteFont } from './site-fonts'

let dir: string

async function writeManifest(entries: unknown[]): Promise<void> {
  await writeFile(path.join(dir, 'fonts.json'), JSON.stringify(entries))
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'site-fonts-'))
  process.env.CANVIX_CUSTOM_FONTS = dir
})

afterEach(async () => {
  delete process.env.CANVIX_CUSTOM_FONTS
  await rm(dir, { recursive: true, force: true })
})

describe('getSiteFonts', () => {
  it('returns [] when CANVIX_CUSTOM_FONTS is unset', async () => {
    delete process.env.CANVIX_CUSTOM_FONTS
    await expect(getSiteFonts()).resolves.toEqual([])
  })

  it('returns [] for a missing manifest (a typoed dir is not a crash)', async () => {
    process.env.CANVIX_CUSTOM_FONTS = path.join(dir, 'does-not-exist')
    await expect(getSiteFonts()).resolves.toEqual([])
  })

  it('parses a valid manifest', async () => {
    await writeManifest([
      { family: 'Acme Corp Sans', category: 'serif', weights: { '400': 'acme-regular.ttf', '700': 'acme-bold.ttf' } },
      { family: 'MonoBrand', weights: { '400': 'mono.woff2' } }, // category defaults to sans
    ])
    const fonts = await getSiteFonts()
    expect(fonts).toEqual([
      { family: 'Acme Corp Sans', category: 'serif', weights: { '400': 'acme-regular.ttf', '700': 'acme-bold.ttf' } },
      { family: 'MonoBrand', category: 'sans', weights: { '400': 'mono.woff2' } },
    ])
  })

  it('drops malformed entries without dropping the rest', async () => {
    await writeManifest([
      { family: '../evil', weights: { '400': 'x.ttf' } }, // traversal family
      { family: 'Ok Sans', weights: { '400': '../escape.ttf' } }, // traversal FILE — dropped, entry loses its only weight
      { family: 'Fine Serif', weights: { '400': 'fine.ttf', '999': 'nope.ttf' } }, // 999 dropped, 400 kept
      { family: 'Dup', weights: { '400': 'a.ttf' } },
      { family: 'Dup', weights: { '400': 'b.ttf' } }, // duplicate family
      'not an object',
    ])
    const fonts = await getSiteFonts()
    expect(fonts).toEqual([
      { family: 'Fine Serif', category: 'sans', weights: { '400': 'fine.ttf' } },
      { family: 'Dup', category: 'sans', weights: { '400': 'a.ttf' } },
    ])
  })

  it('re-reads the manifest when its mtime changes', async () => {
    const real = new Date()
    await writeManifest([{ family: 'First', weights: { '400': 'f.ttf' } }])
    expect((await getSiteFonts()).map((f) => f.family)).toEqual(['First'])
    await writeManifest([{ family: 'First', weights: { '400': 'f.ttf' } }, { family: 'Second', weights: { '700': 's.ttf' } }])
    await utimes(path.join(dir, 'fonts.json'), real, new Date(Date.now() + 2000))
    expect((await getSiteFonts()).map((f) => f.family)).toEqual(['First', 'Second'])
  })
})

describe('siteFontByFamily + pickWeight', () => {
  const font: SiteFont = { family: 'Acme', category: 'sans', weights: { '400': 'a-regular.ttf', '700': 'a-bold.ttf' } }

  it('finds a family, misses others', async () => {
    await writeManifest([{ family: 'Acme', category: 'sans', weights: { '400': 'a.ttf' } }])
    await expect(siteFontByFamily('Acme')).resolves.toMatchObject({ family: 'Acme' })
    await expect(siteFontByFamily('Nope')).resolves.toBeNull()
  })

  it('picks the exact weight when present', () => {
    expect(pickWeight(font, 700)).toEqual({ weight: '700', file: 'a-bold.ttf' })
  })

  it('substitutes the closest weight (OS-style substitution)', () => {
    expect(pickWeight(font, 600)).toEqual({ weight: '700', file: 'a-bold.ttf' })
    expect(pickWeight(font, 500)).toEqual({ weight: '400', file: 'a-regular.ttf' })
  })

  it('falls back to the first file for non-numeric weights', () => {
    const named: SiteFont = { family: 'X', category: 'sans', weights: { normal: 'x-n.ttf' } }
    expect(pickWeight(named, 700)).toEqual({ weight: 'normal', file: 'x-n.ttf' })
  })
})
