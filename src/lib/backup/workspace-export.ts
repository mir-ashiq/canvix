// ─────────────────────────────────────────────────────────────
// Workspace export — the portable, verifiable core of a one-click
// full-workspace backup (strategy sprint 2026-12, Agent 3).
//
// What this module is: a PURE, dependency-free (node:crypto only)
// core that turns plain row-shaped objects into archive ENTRIES with
// sha256 checksums, builds/validates the archive MANIFEST, verifies a
// finished archive, and remaps media references for restore. It has
// no Prisma, no routes, no fs — the integration layer (design in
// docs/strategy-sprint-2026-12/SECURITY-AUDIT-POST-V0364.md §5) feeds
// it rows from cursor-paginated queries and streams entries out.
//
// Why a new format when `pg_dump` exists (docs/BACKUP-AND-RESTORE.md):
// a dump is instance-level (every account, every session row, every
// API key hash) and only restorable into the SAME schema with the
// same tooling. Users need a per-workspace archive they can inspect,
// move between instances, and verify — with a schema version so a
// restore refuses to guess.
//
// Archive layout (a ZIP whose first entry is the manifest):
//
//   manifest.json                      ← format, versions, per-entry sha256
//   folders.json                       ← { folders: [...] }
//   designs/<designId>.json            ← one design (pages, thumbnail, meta)
//   versions/<designId>.json           ← { designId, versions: [...] }
//   comments/<designId>.json           ← { designId, comments: [...] }
//   brand-kits.json                    ← [...]
//   templates.json                     ← user templates [...]
//   media/<mediaId>.<ext>              ← raw bytes (finalized rows only)
//
// Secrets policy (three layers, fail closed):
//   1. STRUCTURAL — only the models below are ever inputs. User,
//      Session, ApiKey, UserAIProvider, AppConfig and PluginInstall
//      rows are not accepted by any function here, so password
//      hashes, session/api-key ids, BYOK keys and operator config
//      cannot reach an entry by construction.
//   2. PROJECTION — every exporter COPIES an explicit allowlist of
//      columns. Identity/attribution columns (ownerId, anonKey,
//      authorId) are deliberately dropped: they are instance-local,
//      and `authorId` for guests embeds the commenter's bearer token
//      (see the audit's guest-comment finding), so it must never
//      travel in a backup.
//   3. SCAN — `scanForSecrets` walks every exported JSON value and
//      every exporter refuses to produce an entry when a denied key
//      or a credential-shaped string is present.
//
// Memory policy (production DB ≈ 15 GB, hosts with ≈ 1 GB RAM): the
// core never holds more than one entry's bytes; the manifest is built
// from SUMMARIES (path + size + sha256), not bytes. The integration
// layer must use cursor pagination and a streaming zip writer (the
// in-memory ZipWriter in src/lib/pptx is per-design only).
//
// CONTRACT: pure module. node:crypto is the only import; nothing here
// touches the database, the filesystem or the network.
// ─────────────────────────────────────────────────────────────

import { createHash } from 'node:crypto'

// ── format constants ─────────────────────────────────────────

export const WORKSPACE_ARCHIVE_FORMAT = 'canvix-workspace'
export const WORKSPACE_ARCHIVE_VERSION = 1
export const MANIFEST_PATH = 'manifest.json'

/** File extension by stored media MIME (sniff.ts allowlist). */
const MEDIA_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'oga',
  'audio/wav': 'wav',
  'audio/webm': 'weba',
  'audio/flac': 'flac',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/avi': 'avi',
}

export type WorkspaceEntryKind =
  | 'manifest'
  | 'folders'
  | 'design'
  | 'versions'
  | 'comments'
  | 'brand-kits'
  | 'templates'
  | 'media'

export interface WorkspaceArchiveEntry {
  /** archive-relative POSIX path, built by this module — never caller-supplied */
  path: string
  kind: WorkspaceEntryKind
  /** the row id the entry was built from (null for collection files) */
  refId: string | null
  bytes: Uint8Array
}

/** Manifest line for one entry — bytes are NOT retained. */
export interface WorkspaceFileSummary {
  path: string
  kind: WorkspaceEntryKind
  refId: string | null
  size: number
  /** lowercase hex sha256 of the entry bytes */
  sha256: string
}

export interface WorkspaceMediaInfo {
  id: string
  path: string
  mime: string
  name: string | null
  size: number
}

export interface WorkspaceManifest {
  format: typeof WORKSPACE_ARCHIVE_FORMAT
  /** archive layout version — bumped when the entry set changes shape */
  version: number
  /** Prisma migration name of the SOURCE database (e.g. "0016_agent_run_state") */
  schemaVersion: string
  exportedAt: string
  /** Canvix release that produced the archive, when known */
  appVersion: string | null
  counts: {
    folders: number
    designs: number
    versions: number
    comments: number
    brandKits: number
    templates: number
    media: number
  }
  files: WorkspaceFileSummary[]
  media: WorkspaceMediaInfo[]
}

const KINDS: ReadonlySet<string> = new Set<WorkspaceEntryKind>([
  'manifest',
  'folders',
  'design',
  'versions',
  'comments',
  'brand-kits',
  'templates',
  'media',
])

const EMPTY_COUNTS: WorkspaceManifest['counts'] = { folders: 0, designs: 0, versions: 0, comments: 0, brandKits: 0, templates: 0, media: 0 }

// ── ids + paths ──────────────────────────────────────────────

/** Row ids are cuids; anything else in a path segment is refused
 *  (path-traversal guard for BOTH export and restore — a manifest is
 *  untrusted input the moment it leaves the instance). */
export function safeSegment(value: string, label = 'id'): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new Error(`Unsafe ${label} for an archive path: ${JSON.stringify(value)}`)
  }
  return value
}

/** Validate a manifest-declared path: POSIX, relative, no traversal. */
export function isSafeArchivePath(path: string): boolean {
  if (typeof path !== 'string' || !path || path.length > 512) return false
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false
  if (path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return false
  return !/[\u0000-\u001f]/.test(path)
}

function mediaExtension(mime: string): string {
  return MEDIA_EXT[mime] ?? 'bin'
}

// ── canonical JSON ───────────────────────────────────────────

const encoder = new TextEncoder()

/** Deterministic serialization: 2-space indent, trailing newline.
 *  Object key order is the literal order of the projection objects
 *  below, so the same rows always produce identical bytes (and
 *  therefore identical checksums). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

function jsonEntry(path: string, kind: WorkspaceEntryKind, refId: string | null, value: unknown): WorkspaceArchiveEntry {
  return { path, kind, refId, bytes: encoder.encode(canonicalJson(value)) }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Manifest line for an entry (bytes are not retained). */
export function summarizeEntry(entry: WorkspaceArchiveEntry): WorkspaceFileSummary {
  if (!isSafeArchivePath(entry.path)) throw new Error(`Entry path is not archive-safe: ${entry.path}`)
  return { path: entry.path, kind: entry.kind, refId: entry.refId, size: entry.bytes.byteLength, sha256: sha256Hex(entry.bytes) }
}

// ── secrets backstop ─────────────────────────────────────────

/** Keys that must never appear in an exported JSON document, wherever
 *  they are nested (pages are free-form JSON — a plugin or an agent
 *  could have written one of these into an element). Compared with
 *  `-`/`_` removed and lowercased, so `api_key`, `apiKey` and
 *  `API-KEY` are all caught. */
export const DENIED_JSON_KEYS: ReadonlySet<string> = new Set([
  'passwordhash',
  'apikey',
  'password',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'setcookie',
  'sessionid',
  'session',
  'privatekey',
  'clientsecret',
  'anonkey',
  'ownerid',
  'userid',
  'authorid',
  'scopes',
  'databaseurl',
  'env',
  'processenv',
])

/** Credential-shaped string values (key-agnostic — catches a key pasted
 *  into a text element or a comment body). */
const SECRET_VALUE_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: 'canvix-api-key', re: /\bcvx_[A-Za-z0-9_-]{20,}\b/ },
  { name: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private-key-block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'postgres-url-with-password', re: /\bpostgres(?:ql)?:\/\/[^\s:@/]+:[^\s@/]+@/i },
  { name: 'bearer-credential', re: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i },
]

export interface SecretFinding {
  path: string
  reason: string
}

/** Walk an exported value; report denied keys and credential-shaped
 *  strings. `path` is a JSON-pointer-like trail for the report. */
export function scanForSecrets(value: unknown, path = '$', out: SecretFinding[] = []): SecretFinding[] {
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanForSecrets(item, `${path}[${i}]`, out))
    return out
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (DENIED_JSON_KEYS.has(key.toLowerCase().replace(/[-_]/g, ''))) {
        out.push({ path: `${path}.${key}`, reason: `denied key "${key}"` })
        continue
      }
      scanForSecrets(child, `${path}.${key}`, out)
    }
    return out
  }
  if (typeof value === 'string') {
    for (const { name, re } of SECRET_VALUE_PATTERNS) {
      if (re.test(value)) out.push({ path, reason: `credential-shaped value (${name})` })
    }
  }
  return out
}

function assertClean(value: unknown, what: string): void {
  const findings = scanForSecrets(value)
  if (findings.length) {
    throw new Error(
      `${what} contains secret-shaped data and was refused: ${findings
        .slice(0, 3)
        .map((f) => `${f.path} (${f.reason})`)
        .join('; ')}`
    )
  }
}

// ── row shapes (structural — what the exporters read) ─────────

export interface ExportableFolder {
  id: string
  name: string
  createdAt: Date | string
  updatedAt: Date | string
}

export interface ExportableDesign {
  id: string
  name: string
  width: number
  height: number
  pages: unknown
  thumbnail?: string | null
  source?: string
  folderId?: string | null
  deletedAt?: Date | string | null
  createdAt: Date | string
  updatedAt: Date | string
}

export interface ExportableVersion {
  id: string
  designId: string
  label: string
  name: string
  width: number
  height: number
  pages: unknown
  createdAt: Date | string
}

export interface ExportableComment {
  id: string
  designId: string
  pageId: string
  x: number
  y: number
  elementId?: string | null
  authorName: string
  authorColor?: string | null
  body: string
  parentId?: string | null
  resolved: boolean
  createdAt: Date | string
  updatedAt: Date | string
}

export interface ExportableBrandKit {
  id: string
  name: string
  colors: unknown
  palettes: unknown
  headingFont: string
  bodyFont: string
  logos: unknown
  createdAt: Date | string
  updatedAt: Date | string
}

export interface ExportableUserTemplate {
  id: string
  name: string
  category: string
  width: number
  height: number
  pages: unknown
  accent?: string
  createdAt: Date | string
}

export interface ExportableMedia {
  id: string
  mime: string
  name?: string | null
  bytes: Uint8Array
}

const iso = (d: Date | string): string => (d instanceof Date ? d.toISOString() : new Date(d).toISOString())

// ── exporters (allowlist projections) ────────────────────────

export function exportFolders(folders: readonly ExportableFolder[]): WorkspaceArchiveEntry {
  const doc = {
    folders: folders.map((f) => ({ id: safeSegment(f.id), name: f.name, createdAt: iso(f.createdAt), updatedAt: iso(f.updatedAt) })),
  }
  assertClean(doc, 'folders.json')
  return jsonEntry('folders.json', 'folders', null, doc)
}

export function exportDesign(design: ExportableDesign): WorkspaceArchiveEntry {
  const id = safeSegment(design.id)
  const doc = {
    id,
    name: design.name,
    width: design.width,
    height: design.height,
    pages: design.pages ?? [],
    thumbnail: design.thumbnail ?? null,
    source: design.source ?? 'blank',
    folderId: design.folderId ?? null,
    deletedAt: design.deletedAt ? iso(design.deletedAt) : null,
    createdAt: iso(design.createdAt),
    updatedAt: iso(design.updatedAt),
  }
  assertClean(doc, `designs/${id}.json`)
  return jsonEntry(`designs/${id}.json`, 'design', id, doc)
}

export function exportDesignVersions(designId: string, versions: readonly ExportableVersion[]): WorkspaceArchiveEntry | null {
  const id = safeSegment(designId)
  if (!versions.length) return null
  const doc = {
    designId: id,
    versions: versions.map((v) => ({
      id: safeSegment(v.id),
      label: v.label,
      name: v.name,
      width: v.width,
      height: v.height,
      pages: v.pages ?? [],
      createdAt: iso(v.createdAt),
    })),
  }
  assertClean(doc, `versions/${id}.json`)
  return jsonEntry(`versions/${id}.json`, 'versions', id, doc)
}

/** `authorId` is deliberately NOT exported: for guests it is
 *  `guest:<bearer token>` — a credential. Restored comments are
 *  re-attributed to the restoring account (or marked imported). */
export function exportDesignComments(designId: string, comments: readonly ExportableComment[]): WorkspaceArchiveEntry | null {
  const id = safeSegment(designId)
  if (!comments.length) return null
  const doc = {
    designId: id,
    comments: comments.map((c) => ({
      id: safeSegment(c.id),
      pageId: c.pageId,
      x: c.x,
      y: c.y,
      elementId: c.elementId ?? null,
      authorName: c.authorName,
      authorColor: c.authorColor ?? null,
      body: c.body,
      parentId: c.parentId ?? null,
      resolved: c.resolved,
      createdAt: iso(c.createdAt),
      updatedAt: iso(c.updatedAt),
    })),
  }
  assertClean(doc, `comments/${id}.json`)
  return jsonEntry(`comments/${id}.json`, 'comments', id, doc)
}

export function exportBrandKits(kits: readonly ExportableBrandKit[]): WorkspaceArchiveEntry {
  const doc = kits.map((k) => ({
    id: safeSegment(k.id),
    name: k.name,
    colors: k.colors ?? [],
    palettes: k.palettes ?? [],
    headingFont: k.headingFont,
    bodyFont: k.bodyFont,
    logos: k.logos ?? [],
    createdAt: iso(k.createdAt),
    updatedAt: iso(k.updatedAt),
  }))
  assertClean(doc, 'brand-kits.json')
  return jsonEntry('brand-kits.json', 'brand-kits', null, doc)
}

export function exportUserTemplates(templates: readonly ExportableUserTemplate[]): WorkspaceArchiveEntry {
  const doc = templates.map((t) => ({
    id: safeSegment(t.id),
    name: t.name,
    category: t.category,
    width: t.width,
    height: t.height,
    pages: t.pages ?? [],
    accent: t.accent ?? '#00C4CC',
    createdAt: iso(t.createdAt),
  }))
  assertClean(doc, 'templates.json')
  return jsonEntry('templates.json', 'templates', null, doc)
}

export function mediaEntryPath(media: { id: string; mime: string }): string {
  return `media/${safeSegment(media.id)}.${mediaExtension(media.mime)}`
}

/** Raw bytes — only FINALIZED rows may be passed (the caller filters
 *  on finalizedAt; unfinished uploads are garbage, not backup). */
export function exportMedia(media: ExportableMedia): WorkspaceArchiveEntry {
  if (!(media.bytes instanceof Uint8Array)) throw new Error(`media ${media.id}: bytes must be a Uint8Array`)
  return { path: mediaEntryPath(media), kind: 'media', refId: safeSegment(media.id), bytes: media.bytes }
}

// ── manifest ─────────────────────────────────────────────────

export interface BuildManifestInput {
  /** Prisma migration name of the source database */
  schemaVersion: string
  exportedAt?: Date | string
  appVersion?: string | null
  /** summaries of EVERY non-manifest entry, in archive order */
  entries: readonly WorkspaceFileSummary[]
  /** media rows in the same order as their entries (for the restore map) */
  media?: readonly ExportableMedia[]
  /** row counts for the three single-file collections (files ≠ rows there) */
  collectionCounts?: Partial<Pick<WorkspaceManifest['counts'], 'folders' | 'brandKits' | 'templates'>>
}

/** Build the manifest from summaries only — no bytes retained. Refuses
 *  duplicate paths, unsafe paths and media rows without an entry. */
export function buildWorkspaceManifest(input: BuildManifestInput): WorkspaceManifest {
  if (!input.schemaVersion || !/^[0-9A-Za-z_.-]{1,64}$/.test(input.schemaVersion)) {
    throw new Error('schemaVersion must be a short identifier (the source database migration name)')
  }
  const seen = new Set<string>()
  for (const f of input.entries) {
    if (f.path === MANIFEST_PATH) throw new Error('The manifest cannot list itself')
    if (!isSafeArchivePath(f.path)) throw new Error(`Unsafe entry path in manifest: ${f.path}`)
    if (seen.has(f.path)) throw new Error(`Duplicate entry path: ${f.path}`)
    seen.add(f.path)
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(`Entry ${f.path} has no sha256`)
    if (!Number.isInteger(f.size) || f.size < 0) throw new Error(`Entry ${f.path} has no size`)
  }
  const media = (input.media ?? []).map((m) => ({
    id: safeSegment(m.id),
    path: mediaEntryPath(m),
    mime: m.mime,
    name: m.name ?? null,
    size: m.bytes.byteLength,
  }))
  for (const m of media) if (!seen.has(m.path)) throw new Error(`Media ${m.id} is listed but has no archive entry`)

  const count = (kind: WorkspaceEntryKind): number => input.entries.filter((f) => f.kind === kind).length
  return {
    format: WORKSPACE_ARCHIVE_FORMAT,
    version: WORKSPACE_ARCHIVE_VERSION,
    schemaVersion: input.schemaVersion,
    exportedAt: iso(input.exportedAt ?? new Date()),
    appVersion: input.appVersion ?? null,
    counts: {
      folders: input.collectionCounts?.folders ?? 0,
      designs: count('design'),
      versions: count('versions'),
      comments: count('comments'),
      brandKits: input.collectionCounts?.brandKits ?? 0,
      templates: input.collectionCounts?.templates ?? 0,
      media: media.length,
    },
    files: [...input.entries],
    media,
  }
}

// ── serialization round-trip ─────────────────────────────────

export function serializeManifest(manifest: WorkspaceManifest): Uint8Array {
  return encoder.encode(canonicalJson(manifest))
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ManifestError'
  }
}

/** Parse + structurally validate a manifest (restore-side, untrusted). */
export function parseManifest(text: string): WorkspaceManifest {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ManifestError('manifest.json is not valid JSON')
  }
  return validateManifest(raw)
}

export function validateManifest(raw: unknown): WorkspaceManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ManifestError('manifest must be an object')
  const m = raw as Record<string, unknown>
  if (m.format !== WORKSPACE_ARCHIVE_FORMAT) throw new ManifestError(`not a ${WORKSPACE_ARCHIVE_FORMAT} archive`)
  if (m.version !== WORKSPACE_ARCHIVE_VERSION) {
    throw new ManifestError(`archive version ${String(m.version)} is not supported by this build (expected ${WORKSPACE_ARCHIVE_VERSION})`)
  }
  if (typeof m.schemaVersion !== 'string' || !m.schemaVersion) throw new ManifestError('manifest.schemaVersion is required')
  if (typeof m.exportedAt !== 'string' || Number.isNaN(Date.parse(m.exportedAt))) throw new ManifestError('manifest.exportedAt must be an ISO date')
  if (!Array.isArray(m.files)) throw new ManifestError('manifest.files must be an array')
  const files: WorkspaceFileSummary[] = []
  const seen = new Set<string>()
  for (const f of m.files as unknown[]) {
    const file = f as Record<string, unknown>
    if (!file || typeof file !== 'object') throw new ManifestError('manifest.files entries must be objects')
    const { path, kind, refId, size, sha256 } = file
    if (typeof path !== 'string' || !isSafeArchivePath(path)) throw new ManifestError(`unsafe entry path in manifest: ${String(path)}`)
    if (path === MANIFEST_PATH) throw new ManifestError('manifest cannot list itself')
    if (seen.has(path)) throw new ManifestError(`duplicate entry path in manifest: ${path}`)
    seen.add(path)
    if (typeof kind !== 'string' || !KINDS.has(kind)) throw new ManifestError(`unknown entry kind for ${path}`)
    if (refId !== null && refId !== undefined && typeof refId !== 'string') throw new ManifestError(`bad refId for ${path}`)
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) throw new ManifestError(`bad size for ${path}`)
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new ManifestError(`bad sha256 for ${path}`)
    files.push({ path, kind: kind as WorkspaceEntryKind, refId: (refId as string | null | undefined) ?? null, size, sha256 })
  }
  const mediaRaw = Array.isArray(m.media) ? (m.media as unknown[]) : []
  const media: WorkspaceMediaInfo[] = []
  for (const x of mediaRaw) {
    const info = x as Record<string, unknown>
    if (!info || typeof info !== 'object' || typeof info.id !== 'string' || typeof info.path !== 'string' || typeof info.mime !== 'string') {
      throw new ManifestError('manifest.media entries must have id, path and mime')
    }
    if (!isSafeArchivePath(info.path) || !seen.has(info.path)) throw new ManifestError(`media ${info.id} points at an unlisted path`)
    media.push({ id: info.id, path: info.path, mime: info.mime, name: typeof info.name === 'string' ? info.name : null, size: Number(info.size ?? 0) })
  }
  const countsRaw = (m.counts ?? {}) as Record<string, unknown>
  const counts = { ...EMPTY_COUNTS }
  for (const key of Object.keys(EMPTY_COUNTS) as (keyof WorkspaceManifest['counts'])[]) {
    const v = countsRaw[key]
    if (v !== undefined) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ManifestError(`bad counts.${key}`)
      counts[key] = v
    }
  }
  return {
    format: WORKSPACE_ARCHIVE_FORMAT,
    version: WORKSPACE_ARCHIVE_VERSION,
    schemaVersion: m.schemaVersion,
    exportedAt: m.exportedAt,
    appVersion: typeof m.appVersion === 'string' ? m.appVersion : null,
    counts,
    files,
    media,
  }
}

// ── verification (restore step 1) ────────────────────────────

export interface VerifyResult {
  ok: boolean
  checked: number
  missing: string[]
  errors: string[]
}

/** Verify every manifest entry against the bytes actually present.
 *  `entries` is consumed one at a time — bytes are never accumulated. */
export function verifyWorkspaceArchive(
  manifest: WorkspaceManifest,
  entries: Iterable<{ path: string; bytes: Uint8Array }>
): VerifyResult {
  const byPath = new Map<string, WorkspaceFileSummary>()
  for (const f of manifest.files) byPath.set(f.path, f)
  const result: VerifyResult = { ok: true, checked: 0, missing: [], errors: [] }
  for (const entry of entries) {
    const expected = byPath.get(entry.path)
    if (!expected) {
      result.errors.push(`${entry.path}: not listed in the manifest`)
      continue
    }
    byPath.delete(entry.path)
    result.checked += 1
    if (entry.bytes.byteLength !== expected.size) result.errors.push(`${entry.path}: size ${entry.bytes.byteLength} ≠ manifest ${expected.size}`)
    const digest = sha256Hex(entry.bytes)
    if (digest !== expected.sha256) result.errors.push(`${entry.path}: sha256 mismatch`)
  }
  result.missing = [...byPath.keys()]
  result.ok = result.errors.length === 0 && result.missing.length === 0
  return result
}

// ── schema compatibility (restore step 2) ────────────────────

export interface SchemaCompatibility {
  ok: boolean
  level: 'exact' | 'archive-newer' | 'archive-older'
  message: string
}

/** Migration names are zero-prefixed and ordered (0015_… < 0016_…), so
 *  the numeric prefix is the comparable part. An archive newer than the
 *  target is REFUSED (data would be silently lost); an older archive is
 *  accepted only when the target has a migration path (the integration
 *  layer runs `prisma migrate` first) — this function reports, it does
 *  not guess. */
export function checkRestoreCompatibility(manifest: WorkspaceManifest, target: { schemaVersion: string }): SchemaCompatibility {
  const a = migrationRank(manifest.schemaVersion)
  const b = migrationRank(target.schemaVersion)
  if (a === null || b === null) return { ok: false, level: 'exact', message: 'Unrecognized schema version format — restore refused' }
  if (a === b) return { ok: true, level: 'exact', message: `Schema ${manifest.schemaVersion} matches the target` }
  if (a < b) {
    return {
      ok: true,
      level: 'archive-older',
      message: `Archive schema ${manifest.schemaVersion} is older than the target ${target.schemaVersion} — migrate the target before importing`,
    }
  }
  return {
    ok: false,
    level: 'archive-newer',
    message: `Archive schema ${manifest.schemaVersion} is NEWER than this instance (${target.schemaVersion}) — upgrade Canvix before importing`,
  }
}

function migrationRank(name: string): number | null {
  const m = /^(\d{3,})_/.exec(name)
  return m ? Number(m[1]) : null
}

// ── media references (restore step 3) ────────────────────────

const MEDIA_REF_RE = /\/api\/media\/([A-Za-z0-9_-]{1,128})(?=[^\w-]|$)/g

/** Every media-store id referenced from the pages of the exported
 *  designs (image/frame src, group children, any nested object). */
export function collectMediaIds(pages: unknown, into: Set<string> = new Set<string>()): Set<string> {
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (value && typeof value === 'object') {
      for (const child of Object.values(value as Record<string, unknown>)) {
        if (typeof child === 'string') {
          for (const m of child.matchAll(MEDIA_REF_RE)) into.add(m[1]!)
        } else walk(child)
      }
    }
  }
  walk(pages)
  return into
}

/** Deep copy of `pages` with `/api/media/<old>` rewritten to the ids the
 *  restore created (ids are instance-local and may collide). The
 *  live document is never mutated. */
export function remapMediaIds<T>(pages: T, idMap: Readonly<Record<string, string>>): T {
  const copy: unknown = JSON.parse(JSON.stringify(pages))
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>
      for (const key of Object.keys(obj)) {
        const child = obj[key]
        if (typeof child === 'string') {
          obj[key] = child.replace(MEDIA_REF_RE, (whole: string, id: string) => (idMap[id] ? `/api/media/${idMap[id]}` : whole))
        } else walk(child)
      }
    }
  }
  walk(copy)
  return copy as T
}

/** Media ids referenced by designs but absent from the archive — the
 *  restore UI must surface these (broken images) instead of failing. */
export function missingMediaReferences(manifest: WorkspaceManifest, referenced: Iterable<string>): string[] {
  const present = new Set(manifest.media.map((m) => m.id))
  return [...new Set(referenced)].filter((id) => !present.has(id))
}
