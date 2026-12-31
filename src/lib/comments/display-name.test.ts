// F-03 regression tests — comment display-name validation/sanitization
// (post-v0.36.4 security audit).
//
// Invariants under test:
//   1. sanitizeCommentDisplayName strips control, zero-width and
//      bidi-override characters (visual spoofing), everything outside
//      letters/digits/space/._-, collapses whitespace and caps length
//   2. guestDisplayName ALWAYS produces a visibly-badged name
//      ("Guest · X" / "Guest") — a guest can never render exactly as
//      a named participant
//   3. agentDisplayName ALWAYS produces a visibly-badged agent name
//      ("AI Agent" / "AI Agent (X)") within the 40-char column cap
//   4. namesMatch is NFKC + casefold + separator-insensitive equality
//      so "alice", "Alice", "Al ice", "alice\u200b" collide (and two
//      empty names never collide)

import { describe, it, expect } from 'vitest'
import {
  sanitizeCommentDisplayName,
  guestDisplayName,
  agentDisplayName,
  namesMatch,
  COMMENT_NAME_MAX,
} from './display-name'

describe('sanitizeCommentDisplayName (F-03)', () => {
  it('keeps letters, digits, spaces and . _ -', () => {
    expect(sanitizeCommentDisplayName('Ada Lovelace 2.0')).toBe('Ada Lovelace 2.0')
    expect(sanitizeCommentDisplayName('j.doe_e')).toBe('j.doe_e')
  })

  it('drops emoji, markup and other punctuation', () => {
    expect(sanitizeCommentDisplayName('Bob <script>alert(1)</script>')).toBe('Bob scriptalert1script')
    expect(sanitizeCommentDisplayName('🚀Alice🚀')).toBe('Alice')
  })

  it('strips control characters and zero-width / bidi-override characters', () => {
    // C0 control, RTL/LTR overrides, zero-width space, BOM
    expect(sanitizeCommentDisplayName('Ali\u202Ece')).toBe('Alice') // RLO
    expect(sanitizeCommentDisplayName('Ali\u200Bce')).toBe('Alice') // ZWSP
    expect(sanitizeCommentDisplayName('Ali\uFEFFce')).toBe('Alice') // BOM
    expect(sanitizeCommentDisplayName('Ali\u0000ce')).toBe('Alice')
    expect(sanitizeCommentDisplayName('Ali\u2068ce')).toBe('Alice') // FSI
  })

  it('collapses whitespace and trims', () => {
    expect(sanitizeCommentDisplayName('  Alice   the   Great  ')).toBe('Alice the Great')
  })

  it('caps at COMMENT_NAME_MAX characters', () => {
    expect(sanitizeCommentDisplayName('A'.repeat(200)).length).toBe(COMMENT_NAME_MAX)
  })

  it('returns the empty string when nothing presentable survives', () => {
    expect(sanitizeCommentDisplayName('')).toBe('')
    expect(sanitizeCommentDisplayName('***')).toBe('')
    expect(sanitizeCommentDisplayName('\u200B\u202E')).toBe('')
  })
})

describe('guestDisplayName (F-03 REST rail)', () => {
  it('badges every guest visibly — "Guest · <name>"', () => {
    expect(guestDisplayName('Alice')).toBe('Guest · Alice')
  })

  it('falls back to plain "Guest" when no presentable name survives', () => {
    expect(guestDisplayName('')).toBe('Guest')
    expect(guestDisplayName('***')).toBe('Guest')
  })

  it('never lets a guest render exactly as a bare participant name', () => {
    const stored = guestDisplayName('Alice')
    expect(stored.startsWith('Guest')).toBe(true)
    expect(stored).not.toBe('Alice')
  })

  it('the stored value stays within the column cap', () => {
    expect(guestDisplayName('A'.repeat(200)).length).toBeLessThanOrEqual(COMMENT_NAME_MAX)
  })
})

describe('agentDisplayName (F-03 MCP rail)', () => {
  it('uses plain "AI Agent" when no author name is supplied', () => {
    expect(agentDisplayName('')).toBe('AI Agent')
  })

  it('wraps any supplied name in a visible "AI Agent (<name>)" badge', () => {
    expect(agentDisplayName('Helper')).toBe('AI Agent (Helper)')
  })

  it('sanitizes hostile input inside the badge', () => {
    expect(agentDisplayName('Bob\u202E')).toBe('AI Agent (Bob)')
    expect(agentDisplayName('***')).toBe('AI Agent')
  })

  it('the stored value never exceeds the column cap', () => {
    expect(agentDisplayName('A'.repeat(200)).length).toBeLessThanOrEqual(COMMENT_NAME_MAX)
  })

  it('can never render exactly as a human participant name', () => {
    expect(agentDisplayName('Alice')).not.toBe('Alice')
    expect(agentDisplayName('Alice').startsWith('AI Agent')).toBe(true)
  })
})

describe('namesMatch (F-03 collision check)', () => {
  it('is case-insensitive and separator-insensitive after NFKC folding', () => {
    expect(namesMatch('Alice', 'alice')).toBe(true)
    expect(namesMatch('Alice', 'Al ice')).toBe(true)
    expect(namesMatch('alice', 'alice\u200b')).toBe(true)
    expect(namesMatch('J.Doe', 'jdoe')).toBe(true)
  })

  it('still distinguishes genuinely different names', () => {
    expect(namesMatch('Alice', 'Bob')).toBe(false)
  })

  it('never treats two empty names as a collision', () => {
    expect(namesMatch('', '')).toBe(false)
    expect(namesMatch('***', 'Guest · Alice')).toBe(false)
  })
})
