#!/usr/bin/env node
// i18n coverage report (dependency-free).
//
// Collects every literal passed to t('…') / tNow('…') / msg('…') under src/,
// then for each locale folder (src/lib/i18n/locales/<locale>/*.ts) lists (a) source strings with no entry
// and (b) entries the code no longer uses. It also checks the two ways a locale
// can be silently ignored by the app: a folder that is not a key in LOCALES
// (src/lib/i18n/index.ts), or a surface file whose dictionary is not spread
// into the folder's index.ts. Exit code 1 with
// --strict when anything is missing or unmerged — plain runs only report, so a
// new English string never blocks a merge.
//
//   node scripts/i18n-check.mjs [--strict] [--json]

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const SRC = join(ROOT, 'src')
const LOCALES_DIR = join(SRC, 'lib/i18n/locales')
const INDEX_TS = join(SRC, 'lib/i18n/index.ts')
const strict = process.argv.includes('--strict')
const asJson = process.argv.includes('--json')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name === 'generated' || name === 'node_modules') continue
      walk(p, out)
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** String literal starting at `i` (quote char at s[i]) → { value, end } (end = index after the closing quote), or null. */
function readLiteralAt(s, i) {
  const q = s[i]
  if (q !== "'" && q !== '"' && q !== '`') return null
  let out = ''
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j]
    if (c === '\\') {
      const n = s[++j]
      out += n === 'n' ? '\n' : n === 't' ? '\t' : n
    } else if (c === q) return { value: out, end: j + 1 }
    else if (q === '`' && c === '$' && s[j + 1] === '{') return null // dynamic template
    else out += c
  }
  return null
}

function readLiteral(s, i) {
  return readLiteralAt(s, i)?.value ?? null
}

const CALL = /(?<![\w.$])(?:t|tNow|msg)\(\s*(?=['"`])/g

const used = new Map() // text → first file
for (const file of walk(SRC)) {
  if (file.startsWith(LOCALES_DIR)) continue
  const s = readFileSync(file, 'utf8')
  for (const m of s.matchAll(CALL)) {
    const text = readLiteral(s, m.index + m[0].length)
    if (text !== null && !used.has(text)) used.set(text, relative(ROOT, file))
  }
}

function readDict(file) {
  const s = readFileSync(file, 'utf8')
  const keys = new Set()
  const ENTRY = /^\s*(?=['"`])/gm
  for (const m of s.matchAll(ENTRY)) {
    const i = m.index + m[0].length
    const lit = readLiteralAt(s, i)
    if (lit && /^\s*:/.test(s.slice(lit.end))) keys.add(lit.value)
  }
  return keys
}

/** Locale keys of the `LOCALES = { … } as const` registry, or null when the
 *  registry is written in a shape this regex does not recognise (check skipped). */
function registeredLocales() {
  const block = readFileSync(INDEX_TS, 'utf8').match(/\bLOCALES\s*=\s*\{([\s\S]*?)\}\s*as const/)?.[1]
  return block ? new Set([...block.matchAll(/^\s*(\w+)\s*:\s*\{/gm)].map((m) => m[1])) : null
}

const report = {}
let missingTotal = 0
let structureTotal = 0
const registered = registeredLocales()
for (const locale of readdirSync(LOCALES_DIR).filter((n) => statSync(join(LOCALES_DIR, n)).isDirectory())) {
  const dir = join(LOCALES_DIR, locale)
  const surfaces = readdirSync(dir).filter((n) => /\.ts$/.test(n) && n !== 'index.ts')
  const keys = new Set()
  const duplicates = []
  for (const name of surfaces)
    for (const k of readDict(join(dir, name))) {
      if (keys.has(k)) duplicates.push(`${k}  (${name})`)
      keys.add(k)
    }
  // every `export const x: Dictionary` in a surface file must reach the runtime
  // dictionary through `...x` in index.ts — otherwise the report counts the
  // strings as translated while the app keeps showing English
  const idx = existsSync(join(dir, 'index.ts')) ? readFileSync(join(dir, 'index.ts'), 'utf8') : ''
  const unmerged = []
  for (const name of surfaces)
    for (const m of readFileSync(join(dir, name), 'utf8').matchAll(/export\s+const\s+(\w+)\s*:\s*Dictionary\b/g))
      if (!new RegExp(`\\.\\.\\.\\s*${m[1]}\\b`).test(idx)) unmerged.push(`${name}: …${m[1]}`)
  const isRegistered = registered === null || registered.has(locale)
  structureTotal += unmerged.length + (isRegistered ? 0 : 1)
  const missing = [...used.keys()].filter((k) => !keys.has(k)).map((k) => ({ text: k, file: used.get(k) }))
  const unused = [...keys].filter((k) => !used.has(k))
  missingTotal += missing.length
  report[locale] = { sourceStrings: used.size, translated: used.size - missing.length, missing, unused, duplicates, registered: isRegistered, unmerged }
}

if (asJson) console.log(JSON.stringify(report, null, 2))
else
  for (const [locale, r] of Object.entries(report)) {
    console.log(`${locale}: ${r.translated}/${r.sourceStrings} translated, ${r.missing.length} missing, ${r.unused.length} unused, ${r.duplicates.length} duplicate`)
    if (!r.registered) console.log(`  unregistered  locale folder "${locale}" is not a key in LOCALES  (src/lib/i18n/index.ts)`)
    for (const u of r.unmerged) console.log(`  unmerged  ${u} is not spread into index.ts`)
    for (const m of r.missing) console.log(`  missing  ${JSON.stringify(m.text)}  (${m.file})`)
    for (const d of r.duplicates) console.log(`  duplicate ${JSON.stringify(d)}`)
    for (const u of r.unused) console.log(`  unused   ${JSON.stringify(u)}`)
  }

process.exit(strict && (missingTotal > 0 || structureTotal > 0) ? 1 : 0)
