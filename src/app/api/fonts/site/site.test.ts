// ─────────────────────────────────────────────────────────────
// Site font route tests (v0.31.4, issue #127).
//
// Invariants:
//   1. GET /api/fonts/site lists the manifest (empty when unset)
//   2. GET /api/fonts/site/<file> serves manifest-referenced bytes
//      with the right MIME + immutable cache, and 404s traversal /
//      unmanifested names (the registry IS the traversal guard)
//   3. /api/fonts/ttf resolves site families to the local file URL
//      BEFORE the Google ladder (PDF export embeds site fonts)
// ─────────────────────────────────────────────────────────────

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { GET as listFonts } from './route'
import { GET as fontFile } from './[file]/route'
import { GET as resolveTtf } from '../ttf/route'

let dir: string

// a fake-but-plausible TTF payload (magic 00 01 00 00 — only the
// routes are under test here, not the subsetter)
const ttfBytes = new Uint8Array(2048)
ttfBytes.set([0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'site-font-routes-'))
  process.env.CANVIX_CUSTOM_FONTS = dir
  await writeFile(
    path.join(dir, 'fonts.json'),
    JSON.stringify([{ family: 'Acme Corp Sans', category: 'serif', weights: { '400': 'acme-regular.ttf', '700': 'acme-bold.ttf' } }]),
  )
  await writeFile(path.join(dir, 'acme-regular.ttf'), ttfBytes)
  await writeFile(path.join(dir, 'acme-bold.ttf'), ttfBytes)
})

afterEach(async () => {
  delete process.env.CANVIX_CUSTOM_FONTS
  await rm(dir, { recursive: true, force: true })
})

function req(url: string): NextRequest {
  return new NextRequest(`http://localhost:3000${url}`)
}

describe('GET /api/fonts/site', () => {
  it('lists the manifest entries', async () => {
    const res = await listFonts(req('/api/fonts/site'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { fonts: { family: string; weights: Record<string, string> }[] }
    expect(body.fonts).toEqual([{ family: 'Acme Corp Sans', category: 'serif', weights: { '400': 'acme-regular.ttf', '700': 'acme-bold.ttf' } }])
    expect(res.headers.get('cache-control')).toContain('public')
  })
})

describe('GET /api/fonts/site/[file]', () => {
  it('serves a manifest-referenced file with font MIME + immutable cache', async () => {
    const res = await fontFile(req('/api/fonts/site/acme-bold.ttf'), { params: Promise.resolve({ file: 'acme-bold.ttf' }) })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('font/ttf')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(res.headers.get('content-length')).toBe(String(ttfBytes.length))
  })

  it('404s traversal-shaped names and unmanifested files', async () => {
    for (const file of ['..%2F..%2Fetc%2Fpasswd', 'fonts.json', 'not-a-font.ttf', 'sub/dir/evil.ttf']) {
      const res = await fontFile(req(`/api/fonts/site/${file}`), { params: Promise.resolve({ file }) })
      expect(res.status, `${file} must not resolve`).toBeGreaterThanOrEqual(400)
    }
  })

  it('404s when site fonts are not configured', async () => {
    delete process.env.CANVIX_CUSTOM_FONTS
    const res = await fontFile(req('/api/fonts/site/acme-bold.ttf'), { params: Promise.resolve({ file: 'acme-bold.ttf' }) })
    expect(res.status).toBe(404)
  })
})

describe('GET /api/fonts/ttf — site fonts resolve before Google', () => {
  it('returns the local file URL for a site family (any catalog weight)', async () => {
    for (const weight of [400, 700, 600]) {
      const res = await resolveTtf(req(`/api/fonts/ttf?family=Acme%20Corp%20Sans&weight=${weight}`))
      expect(res.status).toBe(200)
      const body = (await res.json()) as { url: string; source?: string }
      expect(body.url).toMatch(/^\/api\/fonts\/site\/acme-(bold|regular)\.ttf$/)
      expect(body.source).toBe('site')
    }
  })

  it('404s directly for a site family with no embeddable TTF (no wasted Google hop)', async () => {
    await writeFile(path.join(dir, 'fonts.json'), JSON.stringify([{ family: 'WebOnly', weights: { '400': 'web.woff2' } }]))
    const res = await resolveTtf(req('/api/fonts/ttf?family=WebOnly&weight=400'))
    expect(res.status).toBe(404)
    const body = (await res.json()) as { error: string }
    expect(body.error).toBe('no truetype face')
  })

  it('leaves non-site families on the Google path (400 for junk as before)', async () => {
    const res = await resolveTtf(req('/api/fonts/ttf?family=%3Cscript%3E&weight=400'))
    expect(res.status).toBe(400)
  })
})
