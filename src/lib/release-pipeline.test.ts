// Regression spec for the release-image pipeline's tag & promotion
// rules (PR #101 review finding 9). The rules themselves live in
// scripts/release-tags.sh — one authority, sourced by the workflow —
// so this spec wraps scripts/test-release-pipeline.sh (the fixture
// table + workflow structural invariants) and fails the unit suite
// when any of them regress. Direct assertions on the fixture script
// would duplicate the rules; running the harness keeps a single
// source of truth.

import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const harness = path.join(repoRoot, 'scripts', 'test-release-pipeline.sh')

describe('release-image pipeline (scripts/release-tags.sh + workflow invariants)', () => {
  it('passes every tag-rule fixture: version-tag protection, namespace enforcement, alias rules, prerelease isolation, injection', () => {
    // execFileSync throws on non-zero exit — the harness exits 1 on
    // any failed fixture and prints PASS/FAIL per line
    const out = execFileSync('bash', [harness], { encoding: 'utf8', cwd: repoRoot })
    expect(out).toContain('release-pipeline suite:')
    const m = out.match(/release-pipeline suite: (\d+) passed, (\d+) failed/)
    expect(m, `suite summary line missing in output:\n${out}`).not.toBeNull()
    expect(Number(m![2]), `failing fixtures:\n${out}`).toBe(0)
    // the suite must actually assert something (a gutted harness
    // that asserts nothing would otherwise "pass")
    expect(Number(m![1])).toBeGreaterThanOrEqual(60)
  })

  it('protects version tags from manual dispatch by construction (the documented tags a release owns)', () => {
    // spot-check the two highest-value rules inline, independent of
    // the harness: manual runs cannot ask for a version tag or an
    // alias — the exact defects B and C from the review
    const probe = (input: string): string =>
      execFileSync(
        'bash',
        [
          '-c',
          `set -eu; . "${path.join(repoRoot, 'scripts', 'release-tags.sh')}"; OUT=$(resolve_manual_tags "$1") && { echo "ACCEPTED"; printf '%s\\n' "$OUT"; } || echo "REJECTED"`,
          'probe',
          input,
        ],
        { encoding: 'utf8' },
      )
    expect(probe('v0.34.3')).toContain('REJECTED')
    expect(probe('0.34.3')).toContain('REJECTED')
    expect(probe('latest')).toContain('REJECTED')
    expect(probe('test-rc1')).toContain('ACCEPTED')
  })
})
