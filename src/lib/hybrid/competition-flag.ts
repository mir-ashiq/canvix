// ─────────────────────────────────────────────────────────────
// Competition gating flag (#BuildHybridAI 2026).
//
// The hackathon rules require ALL AI inference in the entry to run
// through Firebase AI Logic. The production Canvix app has its own
// BYO-provider AI features (Magic Layers, image tools, translate,
// notes AI) that are NOT part of the competition surface.
//
// When NEXT_PUBLIC_HYBRID_COMPETITION=1 at build time, those
// entry points are hidden everywhere in the app — the competition
// build exposes exactly one inference rail: Firebase AI Logic on
// /hybrid (plus the deterministic, model-free editor paths).
//
// This is build-time only: production Canvix (flag unset) is
// completely unchanged.
// ─────────────────────────────────────────────────────────────

/** True in the competition build (NEXT_PUBLIC_HYBRID_COMPETITION=1). */
export const HYBRID_COMPETITION_BUILD =
  process.env.NEXT_PUBLIC_HYBRID_COMPETITION === '1'
