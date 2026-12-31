import { describe, it, expect } from 'vitest'
import {
  WORKSPACE_ARCHIVE_FORMAT,
  WORKSPACE_ARCHIVE_VERSION,
  MANIFEST_PATH,
  buildWorkspaceManifest,
  canonicalJson,
  checkRestoreCompatibility,
  collectMediaIds,
  exportBrandKits,
  exportDesign,
  exportDesignComments,
  exportDesignVersions,
  exportFolders,
  exportMedia,
  exportUserTemplates,
  isSafeArchivePath,
  mediaEntryPath,
  missingMediaReferences,
  parseManifest,
  remapMediaIds,
  safeSegment,
  scanForSecrets,
  serializeManifest,
  sha256Hex,
  summarizeEntry,
  validateManifest,
  verifyWorkspaceArchive,
  ManifestError,
  type WorkspaceArchiveEntry,
} from '@/lib/backup/workspace-export'

// ─────────────────────────────────────────────────────────────
// Workspace export core — round-trip, checksums, schema gating,
// secret hygiene and path safety. Pure: no DB, no fs, no routes.
// ─────────────────────────────────────────────────────────────

const T0 = new Date('2026-12-01T10:00:00.000Z')
const T1 = new Date('2026-12-02T10:00:00.000Z')

const folder = { id: 'folder_1', name: 'Client work', createdAt: T0, updatedAt: T1, ownerId: 'u1', anonKey: 'secret-ish' }
const design = {
  id: 'design_1',
  name: 'Launch post',
  width: 1080,
  height: 1080,
  pages: [{ id: 'page_0', background: { type: 'solid', color: '#FFFFFF' }, elements: [] }],
  thumbnail: 'data:image/png;base64,AAAA',
  source: 'mcp',
  folderId: 'folder_1',
  deletedAt: null,
  createdAt: T0,
  updatedAt: T1,
  ownerId: 'u1',
  anonKey: null,
}
const version = { id: 'ver_1', designId: 'design_1', label: 'Version 1', name: 'Launch post', width: 1080, height: 1080, pages: [], createdAt: T0 }
const comment = {
  id: 'c_1',
  designId: 'design_1',
  pageId: 'page_0',
  x: 0.5,
  y: 0.5,
  elementId: null,
  authorId: 'guest:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
  authorName: 'Guest',
  authorColor: '#7630D7',
  body: 'Move this up',
  parentId: null,
  resolved: false,
  createdAt: T0,
  updatedAt: T1,
}
const kit = { id: 'kit_1', name: 'Brand', colors: ['#00C4CC'], palettes: [['#00C4CC']], headingFont: 'Montserrat', bodyFont: 'Inter', logos: [], createdAt: T0, updatedAt: T1, ownerId: 'u1', anonKey: null }
const template = { id: 'tpl_1', name: 'Sale', category: 'social', width: 1080, height: 1080, pages: [], accent: '#00C4CC', createdAt: T0, ownerId: 'u1', anonKey: null }
const media = { id: 'media_1', mime: 'image/png', name: 'logo.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) }

function buildFixture() {
  const entries: WorkspaceArchiveEntry[] = [
    exportFolders([folder]),
    exportDesign(design),
    exportDesignVersions('design_1', [version])!,
    exportDesignComments('design_1', [comment])!,
    exportBrandKits([kit]),
    exportUserTemplates([template]),
    exportMedia(media),
  ]
  const manifest = buildWorkspaceManifest({
    schemaVersion: '0016_agent_run_state',
    exportedAt: T1,
    appVersion: '0.36.4',
    entries: entries.map(summarizeEntry),
    media: [media],
    collectionCounts: { folders: 1, brandKits: 1, templates: 1 },
  })
  return { entries, manifest }
}

const decode = (e: WorkspaceArchiveEntry): string => new TextDecoder().decode(e.bytes)

// ── projection ───────────────────────────────────────────────

describe('workspace export — allowlist projection', () => {
  it('never writes identity/attribution columns (ownerId, anonKey, authorId)', () => {
    const { entries } = buildFixture()
    const json = entries.map(decode).join('\n')
    expect(json).not.toContain('ownerId')
    expect(json).not.toContain('anonKey')
    expect(json).not.toContain('authorId')
    expect(json).not.toContain('secret-ish')
    expect(json).not.toContain('guest:')
  })

  it('writes the documented entry paths and kinds', () => {
    const { entries } = buildFixture()
    expect(entries.map((e) => [e.path, e.kind])).toEqual([
      ['folders.json', 'folders'],
      ['designs/design_1.json', 'design'],
      ['versions/design_1.json', 'versions'],
      ['comments/design_1.json', 'comments'],
      ['brand-kits.json', 'brand-kits'],
      ['templates.json', 'templates'],
      ['media/media_1.png', 'media'],
    ])
  })

  it('keeps design pages verbatim and normalizes dates to ISO', () => {
    const doc = JSON.parse(decode(exportDesign(design)))
    expect(doc.pages).toEqual(design.pages)
    expect(doc.createdAt).toBe('2026-12-01T10:00:00.000Z')
    expect(doc.deletedAt).toBeNull()
    expect(doc.folderId).toBe('folder_1')
  })

  it('emits no versions/comments entry when there are none', () => {
    expect(exportDesignVersions('design_1', [])).toBeNull()
    expect(exportDesignComments('design_1', [])).toBeNull()
  })

  it('names media files by the stored MIME', () => {
    expect(mediaEntryPath({ id: 'm1', mime: 'image/svg+xml' })).toBe('media/m1.svg')
    expect(mediaEntryPath({ id: 'm1', mime: 'video/x-matroska' })).toBe('media/m1.mkv')
    expect(mediaEntryPath({ id: 'm1', mime: 'application/x-unknown' })).toBe('media/m1.bin')
  })

  it('is deterministic — identical rows produce identical bytes and checksums', () => {
    const a = buildFixture().entries
    const b = buildFixture().entries
    expect(a.map((e) => sha256Hex(e.bytes))).toEqual(b.map((e) => sha256Hex(e.bytes)))
    expect(canonicalJson({ b: 1, a: [1, 2] })).toBe('{\n  "b": 1,\n  "a": [\n    1,\n    2\n  ]\n}\n')
  })
})

// ── secrets ──────────────────────────────────────────────────

describe('workspace export — secret hygiene (fail closed)', () => {
  it('flags denied keys wherever they are nested, in any casing/separator', () => {
    const findings = scanForSecrets({ elements: [{ type: 'text', text: 'hi', API_KEY: 'x', 'client-secret': 'y' }], nested: { sessionId: 1 } })
    expect(findings.map((f) => f.path)).toEqual(['$.elements[0].API_KEY', '$.elements[0].client-secret', '$.nested.sessionId'])
  })

  it('flags credential-shaped values regardless of the key', () => {
    expect(scanForSecrets('cvx_' + 'a'.repeat(30))[0]?.reason).toContain('canvix-api-key')
    // synthetic fixtures — shaped like credentials on purpose (gitleaks:allow)
    expect(scanForSecrets('use sk-abcdefghijklmnopqrst please')[0]?.reason).toContain('openai-style-key')
    expect(scanForSecrets('postgres://canvix:placeholder@db:5432/canvix')[0]?.reason).toContain('postgres-url-with-password')
    expect(scanForSecrets('-----BEGIN RSA PRIVATE KEY-----')[0]?.reason).toContain('private-key-block')
    expect(scanForSecrets('Authorization: Bearer abcdefghijklmnopqrst')[0]?.reason).toContain('bearer-credential')
  })

  it('leaves ordinary content and image data URLs alone', () => {
    expect(scanForSecrets({ text: 'Bearer of the ring', src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' })).toEqual([])
  })

  it('refuses to export a design whose text element carries a cvx_ key', () => {
    const dirty = { ...design, pages: [{ id: 'p', elements: [{ type: 'text', text: 'key: cvx_' + 'z'.repeat(25) }] }] }
    expect(() => exportDesign(dirty)).toThrow(/secret-shaped/)
  })

  it('refuses a comment body with a connection string', () => {
    // synthetic fixture (gitleaks:allow)
    expect(() => exportDesignComments('design_1', [{ ...comment, body: 'postgres://user:placeholder@host/db' }])).toThrow(/secret-shaped/)
  })
})

// ── paths ────────────────────────────────────────────────────

describe('workspace export — path safety', () => {
  it('accepts cuid-like ids and refuses traversal-shaped ones', () => {
    expect(safeSegment('cm9abc_DEF-123')).toBe('cm9abc_DEF-123')
    for (const bad of ['../etc', '..', 'a/b', 'a\\b', '', 'x'.repeat(129), 'a.b', 'id\u0000']) {
      expect(() => safeSegment(bad)).toThrow(/Unsafe id/)
    }
    expect(() => exportDesign({ ...design, id: '../../etc/passwd' })).toThrow(/Unsafe id/)
  })

  it('isSafeArchivePath rejects absolute, traversing, backslash and control-char paths', () => {
    expect(isSafeArchivePath('designs/d1.json')).toBe(true)
    for (const bad of ['/etc/passwd', 'a/../b', 'a//b', 'a/./b', 'a\\b', 'a\u0000b', '']) expect(isSafeArchivePath(bad)).toBe(false)
  })
})

// ── manifest ─────────────────────────────────────────────────

describe('workspace export — manifest build + round-trip', () => {
  it('builds a manifest with schemaVersion, exportedAt, per-entry sha256 and counts', () => {
    const { entries, manifest } = buildFixture()
    expect(manifest.format).toBe(WORKSPACE_ARCHIVE_FORMAT)
    expect(manifest.version).toBe(WORKSPACE_ARCHIVE_VERSION)
    expect(manifest.schemaVersion).toBe('0016_agent_run_state')
    expect(manifest.exportedAt).toBe('2026-12-02T10:00:00.000Z')
    expect(manifest.appVersion).toBe('0.36.4')
    expect(manifest.counts).toEqual({ folders: 1, designs: 1, versions: 1, comments: 1, brandKits: 1, templates: 1, media: 1 })
    expect(manifest.files).toHaveLength(entries.length)
    const mediaLine = manifest.files.find((f) => f.kind === 'media')!
    expect(mediaLine.sha256).toBe(sha256Hex(media.bytes))
    expect(mediaLine.size).toBe(media.bytes.byteLength)
    expect(manifest.media).toEqual([{ id: 'media_1', path: 'media/media_1.png', mime: 'image/png', name: 'logo.png', size: 7 }])
  })

  it('serializes and parses back to an equal manifest', () => {
    const { manifest } = buildFixture()
    const text = new TextDecoder().decode(serializeManifest(manifest))
    expect(text.endsWith('\n')).toBe(true)
    expect(parseManifest(text)).toEqual(manifest)
  })

  it('refuses a manifest that lists itself, duplicates a path or lacks a media entry', () => {
    const s = { path: 'designs/design_1.json', kind: 'design' as const, refId: 'design_1', size: 1, sha256: 'a'.repeat(64) }
    expect(() => buildWorkspaceManifest({ schemaVersion: '0001_x', entries: [{ ...s, path: MANIFEST_PATH, kind: 'manifest' }] })).toThrow(/cannot list itself/)
    expect(() => buildWorkspaceManifest({ schemaVersion: '0001_x', entries: [s, s] })).toThrow(/Duplicate/)
    expect(() => buildWorkspaceManifest({ schemaVersion: '0001_x', entries: [s], media: [media] })).toThrow(/no archive entry/)
    expect(() => buildWorkspaceManifest({ schemaVersion: 'drop table', entries: [] })).toThrow(/schemaVersion/)
  })

  it('parseManifest rejects tampered or foreign manifests with a ManifestError', () => {
    const { manifest } = buildFixture()
    const base = JSON.parse(new TextDecoder().decode(serializeManifest(manifest)))
    expect(() => parseManifest('{')).toThrow(ManifestError)
    expect(() => parseManifest('[]')).toThrow(ManifestError)
    expect(() => validateManifest({ ...base, format: 'something-else' })).toThrow(/not a canvix-workspace/)
    expect(() => validateManifest({ ...base, version: 99 })).toThrow(/not supported/)
    expect(() => validateManifest({ ...base, schemaVersion: undefined })).toThrow(/schemaVersion/)
    expect(() => validateManifest({ ...base, files: [{ ...base.files[0], path: '../escape.json' }] })).toThrow(/unsafe entry path/)
    expect(() => validateManifest({ ...base, files: [{ ...base.files[0], sha256: 'nope' }] })).toThrow(/bad sha256/)
    expect(() => validateManifest({ ...base, files: [{ ...base.files[0], kind: 'executable' }] })).toThrow(/unknown entry kind/)
    expect(() => validateManifest({ ...base, media: [{ id: 'x', path: 'media/missing.png', mime: 'image/png' }] })).toThrow(/unlisted path/)
  })
})

// ── verification ─────────────────────────────────────────────

describe('workspace export — archive verification', () => {
  it('passes for an untouched archive', () => {
    const { entries, manifest } = buildFixture()
    const result = verifyWorkspaceArchive(manifest, entries)
    expect(result).toEqual({ ok: true, checked: entries.length, missing: [], errors: [] })
  })

  it('detects a tampered byte, a wrong size and a missing entry', () => {
    const { entries, manifest } = buildFixture()
    const tampered = entries.map((e, i) => (i === 1 ? { ...e, bytes: new TextEncoder().encode(decode(e).replace('Launch', 'Launnh')) } : e))
    const r1 = verifyWorkspaceArchive(manifest, tampered.slice(0, -1))
    expect(r1.ok).toBe(false)
    expect(r1.errors.some((e) => e.startsWith('designs/design_1.json: sha256 mismatch'))).toBe(true)
    expect(r1.missing).toEqual(['media/media_1.png'])
    const r2 = verifyWorkspaceArchive(manifest, [{ path: 'extra.txt', bytes: new Uint8Array(1) }])
    expect(r2.errors).toEqual(['extra.txt: not listed in the manifest'])
  })

  it('consumes entries lazily (generator input, nothing accumulated)', () => {
    const { entries, manifest } = buildFixture()
    let pulled = 0
    function* lazy() {
      for (const e of entries) {
        pulled += 1
        yield e
      }
    }
    expect(verifyWorkspaceArchive(manifest, lazy()).ok).toBe(true)
    expect(pulled).toBe(entries.length)
  })
})

// ── schema gating ────────────────────────────────────────────

describe('workspace export — schema compatibility gate', () => {
  const { manifest } = buildFixture()
  it('accepts an exact match', () => {
    const r = checkRestoreCompatibility(manifest, { schemaVersion: '0016_agent_run_state' })
    expect(r).toMatchObject({ ok: true, level: 'exact' })
  })
  it('accepts an older archive with a migration note', () => {
    const r = checkRestoreCompatibility({ ...manifest, schemaVersion: '0015_design_agent_runs' }, { schemaVersion: '0016_agent_run_state' })
    expect(r).toMatchObject({ ok: true, level: 'archive-older' })
  })
  it('refuses an archive newer than the instance', () => {
    const r = checkRestoreCompatibility({ ...manifest, schemaVersion: '0017_future' }, { schemaVersion: '0016_agent_run_state' })
    expect(r).toMatchObject({ ok: false, level: 'archive-newer' })
  })
  it('refuses unrecognized version formats', () => {
    expect(checkRestoreCompatibility({ ...manifest, schemaVersion: 'latest' }, { schemaVersion: '0016_x' }).ok).toBe(false)
  })
})

// ── media references ─────────────────────────────────────────

describe('workspace export — media references', () => {
  it('collects every /api/media/<id> reference, nested or not, without confusing prefixes', () => {
    const pages = [
      {
        id: 'p',
        elements: [
          { type: 'image', src: '/api/media/media_1' },
          { type: 'group', children: [{ type: 'frame', src: '/api/media/media_2?v=1' }] },
          { type: 'text', text: 'see /api/media/media_1 too' },
          { type: 'image', src: '/api/media/media_10' },
        ],
      },
    ]
    expect([...collectMediaIds(pages)].sort()).toEqual(['media_1', 'media_10', 'media_2'])
  })

  it('remaps ids on a deep copy and leaves the original untouched', () => {
    const pages = [{ id: 'p', elements: [{ type: 'image', src: '/api/media/media_1', children: [{ src: '/api/media/media_1' }] }] }]
    const out = remapMediaIds(pages, { media_1: 'media_new' })
    expect(JSON.stringify(out)).not.toContain('/api/media/media_1"')
    expect(JSON.stringify(out)).toContain('/api/media/media_new')
    expect(pages[0].elements[0].src).toBe('/api/media/media_1')
  })

  it('lists references the archive cannot satisfy', () => {
    const { manifest } = buildFixture()
    expect(missingMediaReferences(manifest, ['media_1', 'media_gone'])).toEqual(['media_gone'])
  })
})
