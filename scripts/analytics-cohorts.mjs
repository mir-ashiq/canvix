#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// scripts/analytics-cohorts.mjs — read-only runner for analytics-cohorts.sql
// (2026-12 strategy sprint, Agent 2).
//
// WHY THIS EXISTS
//   The SQL file is written for psql (`-v start=… -v end=…`). Not every host
//   that holds DATABASE_URL has psql installed, and a psql session with a
//   privileged role can write. This wrapper runs the SAME file with the
//   `pg` driver the app already ships (resolved through @prisma/adapter-pg —
//   no new dependency) inside a READ ONLY transaction, so the worst a bug can
//   do is fail. It also never needs the generated Prisma client.
//
//   The SQL is aggregate-only by construction (COUNT / DISTINCT COUNT /
//   DATE_TRUNC / percentiles). This wrapper adds no per-user output: it
//   prints exactly the rows the file selects.
//
// USAGE
//   DATABASE_URL=postgresql://… node scripts/analytics-cohorts.mjs \
//     [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--json] [--dry-run] [--sql PATH]
//
//   --start / --end   UTC calendar dates; window is [start, end) — end is
//                     EXCLUSIVE. Defaults: end = today (UTC), start = end−90
//                     (the retention horizon of TrafficStat / AIUsage).
//   --json            machine-readable results (one array, printed at the end)
//   --dry-run         substitute + split + list the statements, never touches
//                     a database (works without DATABASE_URL)
//
// STILL use a read-only role for anything touching production — the
// transaction flag is a seatbelt, not the policy. The least-privilege grants
//   are in the header of analytics-cohorts.sql.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_SQL = path.join(HERE, 'analytics-cohorts.sql')
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const PSQL_VAR_RE = /:'([A-Za-z_][A-Za-z0-9_]*)'/g

// ── args ────────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const out = { start: null, end: null, json: false, dryRun: false, sql: DEFAULT_SQL, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--start') out.start = next()
    else if (a === '--end') out.end = next()
    else if (a === '--json') out.json = true
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--sql') out.sql = path.resolve(next())
    else if (a === '--help' || a === '-h') out.help = true
    else throw new Error(`unknown argument: ${a}`)
  }
  for (const [k, v] of [['start', out.start], ['end', out.end]]) {
    if (v === null) continue
    if (!DATE_RE.test(v)) throw new Error(`--${k} must be YYYY-MM-DD (UTC), got "${v}"`)
    // strict calendar check — Date.parse alone rolls 2026-02-30 over to March
    if (Number.isNaN(Date.parse(v)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
      throw new Error(`--${k} is not a real calendar date: ${v}`)
    }
  }
  if (out.start && out.end && out.start >= out.end) {
    throw new Error('--start must be before --end (window is [start, end), end exclusive)')
  }
  if (!out.end) out.end = utcToday()
  if (!out.start) out.start = addDays(out.end, -90)
  return out
}

function utcToday() {
  return new Date().toISOString().slice(0, 10)
}

function addDays(iso, delta) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}

// ── psql-variable substitution (only :'start' / :'end') ─────────────────────

/** Replace `:'start'` / `:'end'` with quoted literals; refuse anything else. */
export function substituteVars(sql, vars) {
  const out = sql.replace(PSQL_VAR_RE, (m, name) => {
    if (!(name in vars)) throw new Error(`unsupported psql variable :'${name}' (this runner only provides start/end)`)
    return `'${vars[name]}'`
  })
  if (/:'/.test(out)) throw new Error('unsubstituted psql variable remains in the SQL')
  return out
}

// ── statement splitter (strings, quoted identifiers, -- and nested /* */ comments) ──

/** Split a SQL script on `;` outside strings/identifiers/comments. */
export function splitStatements(sql) {
  const stmts = []
  let buf = ''
  let state = 'normal' // normal | single | double | line | block
  let depth = 0
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]
    const nx = sql[i + 1]
    if (state === 'normal') {
      if (ch === "'") { state = 'single'; buf += ch; continue }
      if (ch === '"') { state = 'double'; buf += ch; continue }
      if (ch === '-' && nx === '-') { state = 'line'; buf += '  '; continue }
      if (ch === '/' && nx === '*') { state = 'block'; depth = 1; buf += '  '; i++; continue }
      if (ch === ';') { push(); continue }
      buf += ch
      continue
    }
    if (state === 'single') {
      if (ch === "'") {
        if (nx === "'") { buf += "''"; i++; continue }
        state = 'normal'
      }
      buf += ch
      continue
    }
    if (state === 'double') {
      if (ch === '"') {
        if (nx === '"') { buf += '""'; i++; continue }
        state = 'normal'
      }
      buf += ch
      continue
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'normal'; buf += ch } else buf += ' '
      continue
    }
    // block comment (PostgreSQL nests them)
    if (ch === '/' && nx === '*') { depth++; buf += '  '; i++; continue }
    if (ch === '*' && nx === '/') { depth--; buf += '  '; i++; if (depth === 0) state = 'normal'; continue }
    buf += ch === '\n' ? '\n' : ' '
  }
  if (state === 'single' || state === 'double') throw new Error(`unterminated ${state === 'single' ? 'string' : 'quoted identifier'} at end of SQL`)
  if (state === 'block') throw new Error('unterminated block comment at end of SQL')
  push()
  return stmts

  function push() {
    const text = buf.trim()
    buf = ''
    if (text) stmts.push(text)
  }
}

// ── output ──────────────────────────────────────────────────────────────────

function isNumericLike(v) {
  return v !== null && /^[+-]?\d+(\.\d+)?$/.test(String(v))
}

/** Minimal aligned table (no dependency). Dates print as UTC YYYY-MM-DD. */
export function formatTable(fieldNames, rows) {
  if (rows.length === 0) return '(0 rows)\n'
  const cells = rows.map((r) => fieldNames.map((f) => render(r[f])))
  const widths = fieldNames.map((f, i) => Math.max(f.length, ...cells.map((c) => c[i].length)))
  const numeric = fieldNames.map((_, i) => rows.every((r) => r[fieldNames[i]] === null || isNumericLike(r[fieldNames[i]])))
  const line = (vals) => vals.map((v, i) => (numeric[i] ? v.padStart(widths[i]) : v.padEnd(widths[i]))).join('  ')
  const head = line(fieldNames)
  const out = [head, fieldNames.map((_, i) => '-'.repeat(widths[i])).join('  ')]
  for (const c of cells) out.push(line(c))
  out.push(`(${rows.length} rows)`)
  return out.join('\n') + '\n'
}

function render(v) {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return String(v)
}

function jsonValue(v) {
  if (v === null || v === undefined) return null
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return Number(v)
  if (typeof v === 'string' && /^-?\d+\.\d+$/.test(v)) return Number(v)
  return v
}

function isSectionBanner(res) {
  return (
    res.command === 'SELECT' &&
    res.fields.length === 1 &&
    res.fields[0].name === 'section' &&
    res.rows.length === 1 &&
    typeof res.rows[0].section === 'string'
  )
}

// ── runner ──────────────────────────────────────────────────────────────────

async function run() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'))
    return 0
  }

  const raw = readFileSync(opts.sql, 'utf8')
  const substituted = substituteVars(raw, { start: opts.start, end: opts.end })
  const statements = splitStatements(substituted)

  console.error(`# analytics-cohorts: window [${opts.start}, ${opts.end}) UTC · ${statements.length} statements · source ${path.relative(process.cwd(), opts.sql)}`)

  if (opts.dryRun) {
    statements.forEach((s, i) => {
      const first = s.split('\n').find((l) => l.trim().length > 0) ?? ''
      console.log(`${String(i + 1).padStart(2)}. ${first.length > 110 ? first.slice(0, 109) + '…' : first}`)
    })
    console.error('# dry-run: no database connection opened')
    return 0
  }

  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    console.error('DATABASE_URL is not set — export it (read-only role!) or use --dry-run')
    return 2
  }

  const { default: pg } = await import('pg')
  // pg parses DATE (OID 1082) as local-midnight Date objects; keep the raw
  // UTC calendar string so the printed day never shifts with the host TZ.
  pg.types.setTypeParser(1082, (v) => v)

  const pool = new pg.Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 15_000,
    application_name: 'canvix-analytics-cohorts',
  })
  const client = await pool.connect()
  const results = []
  let failed = false
  try {
    await client.query('BEGIN TRANSACTION READ ONLY')
    await client.query("SET LOCAL TIME ZONE 'UTC'")
    await client.query("SET LOCAL statement_timeout = '15min'")
    for (let i = 0; i < statements.length; i++) {
      const text = statements[i]
      try {
        const res = await client.query(text)
        if (isSectionBanner(res)) {
          console.log(`\n${res.rows[0].section}`)
          continue
        }
        const fieldNames = res.fields.map((f) => f.name)
        const rows = res.rows
        if (opts.json) {
          results.push({ statement: i + 1, fields: fieldNames, rows: rows.map((r) => Object.fromEntries(fieldNames.map((f) => [f, jsonValue(r[f])]))) })
        } else {
          console.log(formatTable(fieldNames, rows))
        }
      } catch (err) {
        failed = true
        console.error(`\n! statement ${i + 1} failed: ${err.message}`)
        console.error(`  ${text.split('\n')[0].slice(0, 160)}`)
        break
      }
    }
    await client.query('ROLLBACK') // read-only: nothing to commit, ever
  } finally {
    client.release()
    await pool.end()
  }
  if (opts.json) console.log(JSON.stringify({ window: { start: opts.start, end: opts.end, end_exclusive: true }, results }, null, 2))
  return failed ? 1 : 0
}

// Run only when executed directly (node scripts/analytics-cohorts.mjs …), so the
// helpers above can be imported by tests / verification scripts side-effect-free.
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isDirectRun) {
  run()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`analytics-cohorts: ${err.message}`)
      process.exit(2)
    })
}
