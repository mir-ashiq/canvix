// ─────────────────────────────────────────────────────────────
// Comment display-name validation (F-03, post-v0.36.4 security audit).
//
// The display name is client-chosen on both rails — a guest (or an MCP
// agent) could post as "Alice", the owner, and the thread renders it
// exactly like Alice's own comment. The server-derived authorId keeps
// edit/delete rights safe, but the NAME is the thing humans trust.
//
// This module is the shared fix:
//   · sanitizeCommentDisplayName — strip what shouldn't be in a name
//     (control/bidi-mimic characters, unsafe punctuation), collapse
//     whitespace, cap the length.
//   · guestDisplayName / agentDisplayName — the visible provenance
//     badges: every guest is visibly a guest ("Guest · X"), every agent
//     comment is visibly an agent ("AI Agent" / "AI Agent (X)"), so a
//     badge-less name can never be forged by either rail.
//   · namesMatch — normalized (NFKC + casefold + separator-stripped)
//     comparison used by the routes to refuse a name that already
//     belongs to a different participant in the thread.
//
// CONTRACT: pure module (no server/DB imports) — imported by both the
// REST comment routes and the MCP tool layer.
// ─────────────────────────────────────────────────────────────

/** Max stored display-name length (schema-level cap, same as before). */
export const COMMENT_NAME_MAX = 40

/** Characters allowed in a stored name: letters, digits, space, . _ -. */
const NAME_CHAR = /[^\p{L}\p{N} ._-]/gu

/**
 * Clean a caller-supplied display name: strip control and zero-width /
 * bidi-override characters (visual spoofing), drop everything outside
 * letters/digits/space/._-, collapse whitespace, trim, cap the length.
 * Returns '' when nothing presentable survives.
 */
export function sanitizeCommentDisplayName(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '') // control + zero-width + bidi
    .replace(NAME_CHAR, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, COMMENT_NAME_MAX)
}

/**
 * The stored display name for a GUEST comment. Guests are always visibly
 * badged: `Guest · <name>` (or plain `Guest` when no presentable name
 * survives). A guest can therefore never render exactly as a named
 * participant. The name budget is capped so the STORED value never
 * exceeds COMMENT_NAME_MAX.
 */
export function guestDisplayName(raw: string): string {
  const clean = sanitizeCommentDisplayName(raw)
  if (!clean) return 'Guest'
  const budget = Math.max(1, COMMENT_NAME_MAX - 'Guest · '.length)
  return `Guest · ${clean.slice(0, budget)}`
}

/**
 * The stored display name for an AGENT comment (MCP rail). Always
 * visibly an agent: `AI Agent` when unnamed, else `AI Agent (<name>)`
 * with the name capped so the stored value never exceeds
 * COMMENT_NAME_MAX.
 */
export function agentDisplayName(raw: string): string {
  const clean = sanitizeCommentDisplayName(raw)
  if (!clean) return 'AI Agent'
  const budget = COMMENT_NAME_MAX - 'AI Agent ()'.length // 40 - 11
  return `AI Agent (${clean.slice(0, Math.max(1, budget))})`
}

/**
 * Normalized equality for name-collision checks: NFKC-fold, casefold,
 * strip every non-alphanumeric separator so "Alice", "alice",
 * "Al ice", "alice\u200b" all compare equal. Used to refuse posting
 * under a name that already belongs to a DIFFERENT author in the same
 * thread (the owner's or a teammate's).
 */
export function namesMatch(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
  return norm(a) === norm(b) && norm(a).length > 0
}
