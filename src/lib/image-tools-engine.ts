// ─────────────────────────────────────────────────────────────
// Image-tools engine preference (v0.22, user request).
//
// The one-click image tools — BG remover and Upscale — have two
// execution engines:
//
//   'provider'  the configured image-edit AI provider does the work
//               server-side (no local compute, no model download)
//   'device'    the local in-browser paths: the ONNX segmentation
//               cut-out (~40 MB model, downloaded once) and the
//               Lanczos-3 resampler (pure math, offline)
//
// The choice is a single per-browser preference shared by both tools,
// persisted in localStorage. Server-side rendering and private-mode
// failures degrade to the 'provider' default silently.
//
// v0.36.2 (issue #156, JrekCO): instances with NO image-edit provider
// now auto-default to 'device' the first time a tool opens — a stored
// preference always wins, and a provider-bearing instance keeps the
// 'provider' default exactly as before. The signal is the same
// `/api/ai/capabilities` boolean the panels already use.
// ─────────────────────────────────────────────────────────────

export type ImageToolsEngine = 'provider' | 'device'

const STORAGE_KEY = 'canvix.image-tools.engine'

/** The engines shown in the tool popovers, in UI order. */
export const IMAGE_TOOL_ENGINES: readonly { id: ImageToolsEngine; label: string; hint: string }[] = [
  { id: 'provider', label: 'Provider', hint: 'AI provider — server-side, nothing downloads' },
  { id: 'device', label: 'This device', hint: 'Runs locally in your browser — works offline' },
] as const

function storage(): Storage | null {
  try {
    const s = (globalThis as { localStorage?: Storage }).localStorage
    return s && typeof s.getItem === 'function' ? s : null
  } catch {
    // SecurityError in some sandboxed contexts — behave as no storage
    return null
  }
}

/**
 * Current engine — the stored preference when there is one; otherwise
 * 'provider' (today's default) unless the instance has no image-edit
 * provider, in which case 'device' (the only engine that can run).
 * The no-provider signal is set by `noteImageEditAvailability` from the
 * same capabilities probe the panels use — unknown until then, which
 * reads as 'provider' (the historical default) rather than guessing.
 */
export function getImageToolsEngine(): ImageToolsEngine {
  const s = storage()
  if (!s) return 'provider'
  try {
    const stored = s.getItem(STORAGE_KEY)
    if (stored === 'device' || stored === 'provider') return stored
    // garbage / empty: fall through to the instance default (below) —
    // a keyless instance still auto-defaults to device (issue #156)
  } catch {
    return 'provider'
  }
  return noImageEditProvider ? 'device' : 'provider'
}

/** Persist the choice (no-op when storage is unavailable). */
export function setImageToolsEngine(engine: ImageToolsEngine): void {
  const s = storage()
  if (!s) return
  try {
    s.setItem(STORAGE_KEY, engine)
  } catch {
    /* quota / private mode — the default stands for this session */
  }
}

// ── v0.36.2 (issue #156): the keyless-self-hoster auto-default ──

/**
 * Whether the instance (for this browser's probe) has NO image-edit
 * provider — set once from /api/ai/capabilities. Unknown (the initial
 * value) reads as 'provider' so nothing changes until the probe says
 * otherwise: the auto-default only fires on a POSITIVE no-provider
 * answer, never on a failed probe (offline mid-session keeps the
 * historical default rather than silently switching engines).
 */
let noImageEditProvider = false

/** Testing hook — reset the probe state between cases. */
export function __resetEngineProbeForTests(): void {
  noImageEditProvider = false
}

/**
 * Record the instance's image-edit availability (from the capabilities
 * probe). When the instance reports NO image-edit provider, tools that
 * read the engine preference default to 'device' — the local path —
 * instead of sending users into a guaranteed NO_PROVIDER error and the
 * "flip the toggle yourself" popover step. A stored preference still
 * wins (getImageToolsEngine checks storage first); provider-bearing
 * instances keep the 'provider' default untouched.
 */
export function noteImageEditAvailability(imageEditAvailable: boolean): void {
  noImageEditProvider = !imageEditAvailable
}
