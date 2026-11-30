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
//   - App Check is REQUIRED by the hackathon rules. It runs with
//     the reCAPTCHA Enterprise provider in production and the
//     debug provider when the site is localhost (debug token must
//     be registered in the Firebase console; docs/HYBRID.md).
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

let appPromise: Promise<FirebaseApp> | null = null

type FirebaseApp = {
  name: string
  options: Record<string, string | undefined>
}

async function getFirebaseApp(): Promise<FirebaseApp> {
  if (!appPromise) {
    appPromise = (async () => {
      const config = readFirebaseConfig()
      if (!config) {
        throw new Error(
          'Firebase is not configured for this deployment. Set NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN, NEXT_PUBLIC_FIREBASE_PROJECT_ID and NEXT_PUBLIC_FIREBASE_APP_ID (see docs/HYBRID.md).',
        )
      }
      const { initializeApp } = await import('firebase/app')
      return initializeApp(config) as unknown as FirebaseApp
    })()
  }
  return appPromise
}

/**
 * Initialize App Check once, before the first AI request.
 *
 * Provider choice is automatic and honest:
 *   - NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN set (any host,
 *     including the competition deployment) → the debug provider
 *     with THAT token — the hackathon rules explicitly allow debug
 *     tokens in submissions, and this is how judges on an
 *     unregistered-domain deployment can still pass attestation.
 *   - localhost → debug provider with a throwaway token (Chrome
 *     prints a fresh one to register in the console).
 *   - everywhere else → ReCaptchaEnterpriseProvider with the real
 *     site key from NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY.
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
    appCheckPromise = (async () => {
      const app = await getFirebaseApp()
      setAppCheckState({ state: 'initializing' })
      const { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } = await import('firebase/app-check')
      const isLocal =
        typeof window !== 'undefined' &&
        (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
      const siteKey = process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY
      const debugToken = process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN
      let provider: 'debug' | 'recaptcha-enterprise'
      if (debugToken) {
        // Explicit debug token: the deployment opts into the debug
        // provider (rules allow it for hackathon submissions). Must
        // be set BEFORE initializeAppCheck.
        ;(window as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken
        provider = 'debug'
      } else if (isLocal) {
        // Local development: debug provider with a throwaway token;
        // Chrome prints a real token to register at Firebase
        // console → App Check → Apps → Manage debug tokens.
        ;(window as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = true
        provider = 'debug'
      } else if (!siteKey) {
        throw new Error(
          'App Check is not configured: set NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY (reCAPTCHA Enterprise site key) for this domain, or NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN to use the debug provider allowed for hackathon judging. Canvix Hybrid requires App Check before any AI call — see docs/HYBRID.md.',
        )
      } else {
        provider = 'recaptcha-enterprise'
      }
      // On hosted deployments the real site key is required above;
      // the well-known reCAPTCHA test key below only ever runs in
      // debug mode (the debug flag swaps in the debug provider).
      const appCheck = initializeAppCheck(app as never, {
        provider: new ReCaptchaEnterpriseProvider(
          siteKey ?? '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI',
        ),
        isTokenAutoRefreshEnabled: true,
      })
      // Explicit token exchange: a failure sets a VISIBLE state —
      // never swallowed. The first AI request surfaces the same
      // error if it retries; the UI shows the exact reason.
      try {
        await getToken(appCheck, false)
        setAppCheckState({ state: 'token-ok', provider })
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        setAppCheckState({ state: 'token-failed', reason, provider })
        // Do not cache the failure as app-check-ok; surface it on
        // the first AI request too (the throw propagates).
        throw new Error(
          `App Check attestation failed: ${reason}. ${provider === 'debug' ? 'Check that the debug token is registered in the Firebase console (App Check → Apps → Manage debug tokens).' : 'Check that the reCAPTCHA Enterprise site key matches this domain.'}`,
        )
      }
    })()
  }
  return appCheckPromise
}

/** The AI Logic entry point, with App Check enforced first. */
export async function getHybridAI(): Promise<HybridAI> {
  const app = await getFirebaseApp()
  await ensureAppCheck()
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
 * no user gesture needed. `downloading` is not directly observable
 * via `availability()` (it reports 'downloading' only while Chrome
 * itself is fetching); progress is surfaced separately through
 * initializeDeviceModel()'s callback.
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
 * model is already available.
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
