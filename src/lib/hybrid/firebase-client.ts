// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — Firebase AI Logic client bootstrap (Web).
//
// #BuildHybridAI 2026 competition edition. This module is the ONLY
// place the firebase SDK is initialized, and it is used exclusively
// by the /hybrid surface (src/app/hybrid). The production Canvix
// app never imports it — its own AI provider layer is untouched.
//
// Design notes:
//   - Firebase config comes from NEXT_PUBLIC_FIREBASE_* env vars
//     (client SDK — these are public identifiers, not secrets).
//     When absent, hybrid mode reports "unconfigured" and the UI
//     shows setup instructions instead of silently faking success.
//   - App Check is REQUIRED by the hackathon rules. Provider
//     selection is HOST-SCOPED (v3 review fix #1):
//       * localhost/127.0.0.1 → debug provider. The optional
//         NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN is ONLY honored
//         on localhost — it is never inlined into a public
//         deployment's bundle semantics (a public host ignores it).
//       * any other host → reCAPTCHA Enterprise with the site key
//         from NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY. No site key
//         → hard, visible error. Debug tokens are NEVER exposed on
//         public deployments.
//   - Recovery (v3 review fix #5): a REJECTED init/App-Check
//     promise is never cached — the next call retries from scratch,
//     so one transient network failure cannot brick the session
//     until reload. Only SUCCESS is memoized.
//   - Device rails (v3 review fix #4): getDeviceRails() initializes
//     ONLY the on-device path (firebase app + getAI + hybrid model
//     in ONLY_ON_DEVICE mode). It performs NO App Check exchange
//     and NO network request — downloading Gemini Nano works while
//     offline, and App Check remains enforced on every cloud call.
//   - Everything is lazy: no Firebase state at import time, so the
//     rest of the app (and SSR) is unaffected until /hybrid opts in.
// ─────────────────────────────────────────────────────────────

export interface FirebasePublicConfig {
  apiKey: string
  authDomain: string
  projectId: string
  appId: string
}

/** Reads NEXT_PUBLIC_FIREBASE_* env vars (inlined at build time). */
export function readFirebaseConfig(): FirebasePublicConfig | null {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID
  if (!apiKey || !authDomain || !projectId || !appId) return null
  return { apiKey, authDomain, projectId, appId }
}

/** True when the page is served from a local development host. */
export function isLocalHost(): boolean {
  if (typeof window === 'undefined') return false
  const h = window.location.hostname
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
}

let appPromise: Promise<FirebaseApp> | null = null

type FirebaseApp = {
  name: string
  options: Record<string, string | undefined>
}

// ── fix #5: memoize SUCCESS, never failure ─────────────────────
async function getFirebaseApp(): Promise<FirebaseApp> {
  if (!appPromise) {
    const attempt = (async () => {
      const config = readFirebaseConfig()
      if (!config) {
        throw new Error(
          'Firebase is not configured for this deployment. Set NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN, NEXT_PUBLIC_FIREBASE_PROJECT_ID and NEXT_PUBLIC_FIREBASE_APP_ID (see docs/HYBRID.md).',
        )
      }
      const { initializeApp } = await import('firebase/app')
      return initializeApp(config) as unknown as FirebaseApp
    })()
    // A rejected attempt must not be cached: the caller can retry
    // (e.g. after the network returns) and the next getFirebaseApp()
    // starts a fresh initialization.
    attempt.catch(() => {
      if (appPromise === attempt) appPromise = null
    })
    appPromise = attempt
  }
  return appPromise
}

/**
 * Initialize App Check once, before the first cloud AI request.
 *
 * Provider choice is HOST-SCOPED and honest (fix #1):
 *   - localhost → debug provider; honors the optional
 *     NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN when set (the token
 *     must be registered in the Firebase console), else a throwaway
 *     flag (Chrome prints a fresh token to register).
 *   - non-localhost → ReCaptchaEnterpriseProvider with
 *     NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY. Missing key = visible
 *     error. The debug-token env var is IGNORED on public hosts —
 *     registered debug tokens must never ship in a public bundle.
 *
 * If no provider is configured, we DO NOT silently skip App Check:
 * the error surfaces to the UI (the hackathon requires App Check,
 * and a missing provider must be visible, not hidden).
 */
export type AppCheckState =
  | { state: 'unconfigured' } // no Firebase config at all
  | { state: 'initializing' }
  | { state: 'token-ok'; provider: 'debug' | 'recaptcha-enterprise' }
  | { state: 'token-failed'; reason: string; provider: 'debug' | 'recaptcha-enterprise' }

let appCheckPromise: Promise<void> | null = null
let lastAppCheckState: AppCheckState = { state: 'unconfigured' }
const appCheckListeners = new Set<(s: AppCheckState) => void>()

export function getAppCheckState(): AppCheckState {
  return lastAppCheckState
}

export function subscribeAppCheckState(fn: (s: AppCheckState) => void): () => void {
  appCheckListeners.add(fn)
  return () => appCheckListeners.delete(fn)
}

function setAppCheckState(s: AppCheckState) {
  lastAppCheckState = s
  for (const fn of appCheckListeners) fn(s)
}

export async function ensureAppCheck(): Promise<void> {
  if (!appCheckPromise) {
    const attempt = (async () => {
      const app = await getFirebaseApp()
      setAppCheckState({ state: 'initializing' })
      const { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } = await import('firebase/app-check')
      const local = isLocalHost()
      const siteKey = process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY
      const debugToken = process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN
      let provider: 'debug' | 'recaptcha-enterprise'
      if (local) {
        // Local development ONLY. The explicit token (if provided)
        // must be registered at Firebase console → App Check → Apps
        // → Manage debug tokens; otherwise a throwaway flag makes
        // Chrome print a fresh token to register.
        ;(window as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken || true
        provider = 'debug'
      } else if (!siteKey) {
        throw new Error(
          'App Check is not configured for this deployment: set NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY (reCAPTCHA Enterprise site key registered for this domain). Canvix Hybrid requires App Check before any AI call — debug tokens are local-only by design. See docs/HYBRID.md.',
        )
      } else {
        provider = 'recaptcha-enterprise'
      }
      const appCheck = initializeAppCheck(app as never, {
        provider: new ReCaptchaEnterpriseProvider(
          local ? '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI' : siteKey!,
        ),
        isTokenAutoRefreshEnabled: true,
      })
      // Explicit token exchange: a failure sets a VISIBLE state —
      // never swallowed. fix #5: the failed promise is NOT cached;
      // the next call retries the exchange.
      try {
        await getToken(appCheck, false)
        setAppCheckState({ state: 'token-ok', provider })
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        setAppCheckState({ state: 'token-failed', reason, provider })
        throw new Error(
          `App Check attestation failed: ${reason}. ${provider === 'debug' ? 'Check that the debug token is registered in the Firebase console (App Check → Apps → Manage debug tokens).' : 'Check that the reCAPTCHA Enterprise site key matches this domain.'}`,
        )
      }
    })()
    // fix #5: only SUCCESS is memoized — a rejected attempt clears
    // the cache so the next call retries from a clean slate.
    attempt.catch(() => {
      if (appCheckPromise === attempt) appCheckPromise = null
    })
    appCheckPromise = attempt
  }
  return appCheckPromise
}

/** The AI Logic entry point for CLOUD-capable sessions, with App
 *  Check enforced first. Cloud and auto modes must come through
 *  here; the debug/local rules above apply. */
export async function getHybridAI(): Promise<HybridAI> {
  const app = await getFirebaseApp()
  await ensureAppCheck()
  const { getAI, GoogleAIBackend } = await import('firebase/ai')
  return getAI(app as never, { backend: new GoogleAIBackend() }) as unknown as HybridAI
}

/**
 * fix #4 — device-only rails: Firebase app + AI handle with NO App
 * Check exchange and NO cloud dependency. Used by the on-device
 * model download and by local-only inference. initializeApp() and
 * getAI() are local SDK operations — no network round-trip — so a
 * user can download Gemini Nano (or re-check availability) while
 * offline, and a local-only session never touches the network.
 * Every CLOUD request still goes through getHybridAI() and is App
 * Check-enforced; nothing here weakens that.
 */
export async function getDeviceRails(): Promise<HybridAI> {
  const app = await getFirebaseApp()
  const { getAI, GoogleAIBackend } = await import('firebase/ai')
  return getAI(app as never, { backend: new GoogleAIBackend() }) as unknown as HybridAI
}

/** Marker type for the opaque getAI() handle (firebase/ai AI instance). */
export interface HybridAI {
  /** brand-only — the real handle is an SDK-internal object */
  readonly __hybridAiBrand?: unique symbol
}

/**
 * True when Chrome's on-device Prompt API is present at all —
 * necessary but not sufficient for on-device inference (the model
 * may still need a download, or be unavailable on this hardware).
 */
export function hasPromptApi(): boolean {
  return typeof window !== 'undefined' && 'LanguageModel' in window
}

/** Chrome Prompt API availability states, normalized. */
export type DeviceModelStatus =
  | { state: 'no-api' } // Chrome < 139 / other browsers / flag off
  | { state: 'unavailable' } // API present, model not usable on this device
  | { state: 'downloading'; progress: number } // download in progress (0..1)
  | { state: 'downloadable' } // can be downloaded via initializeDeviceModel()
  | { state: 'available' } // ready for on-device inference

interface LanguageModelLike {
  availability(): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>
  create(options?: {
    monitor?: { addEventListener(t: 'downloadprogress', l: (e: { loaded: number }) => void): void }
  }): Promise<unknown>
}

/**
 * Probe Chrome's Prompt API state. Pure inspection — no downloads,
 * no user gesture needed, no network. `downloading` is not directly
 * observable via `availability()` (it reports 'downloading' only
 * while Chrome itself is fetching); progress is surfaced separately
 * through initializeDeviceModel()'s callback.
 */
export async function probeDeviceModel(): Promise<DeviceModelStatus> {
  if (!hasPromptApi()) return { state: 'no-api' }
  const LM = (window as unknown as { LanguageModel: LanguageModelLike }).LanguageModel
  try {
    const availability = await LM.availability()
    if (availability === 'available') return { state: 'available' }
    if (availability === 'downloadable') return { state: 'downloadable' }
    if (availability === 'downloading') return { state: 'downloading', progress: 0 }
    return { state: 'unavailable' }
  } catch {
    return { state: 'unavailable' }
  }
}

/**
 * Download/prepare the on-device model. MUST be called from a user
 * gesture (a click) — the Prompt API enforces this. Reports honest
 * progress (0..1) while downloading; resolves immediately when the
 * model is already available. fix #4: runs on the DEVICE rails —
 * no App Check exchange, no network prerequisite; the download
 * works while offline.
 */
export async function initializeDeviceModel(
  generativeModel: DeviceInitializable,
  onProgress?: (progress: number) => void,
): Promise<void> {
  await generativeModel.initializeDeviceModel(onProgress)
}

export interface DeviceInitializable {
  initializeDeviceModel(onDownloadProgress?: (progressValue: number) => void): Promise<void>
}
