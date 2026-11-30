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
//     selection is HOST-SCOPED (v4 review fix P0-3):
//       * localhost/127.0.0.1 → debug provider. The registered
//         debug token is supplied by the DEVELOPER PER BROWSER via
//         localStorage('FIREBASE_APPCHECK_DEBUG_TOKEN') — NEVER via
//         an env var, because Next.js inlines NEXT_PUBLIC_* values
//         into the public bundle at BUILD time (a runtime
//         localhost check cannot prevent that). Unset → throwaway
//         token; Chrome prints a fresh one to register.
//       * any other host → reCAPTCHA Enterprise with the site key
//         from NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY (a public
//         identifier, safe to embed). No site key → hard, visible
//         error. Registered debug tokens can NEVER end up in a
//         public bundle — the code does not read them from the
//         build at all.
//   - Recovery (v3 review fix #5): a REJECTED init/App-Check
//     promise is never cached — the next call retries, so one
//     transient network failure cannot brick the session until
//     reload. Only SUCCESS is memoized, and the App Check INSTANCE
//     is kept so a retry re-exchanges the token instead of
//     double-initializing (the SDK rejects a second registration).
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
 * Provider choice is HOST-SCOPED and honest (v4 fix P0-3):
 *   - localhost → debug provider; the registered token comes from
 *     localStorage('FIREBASE_APPCHECK_DEBUG_TOKEN') — developer-
 *     pasted per browser, never read from the build (NEXT_PUBLIC_*
 *     env vars are inlined into the public bundle at BUILD time;
 *     a runtime host check cannot prevent that embedding, so the
 *     env var is not read at all). Unset → throwaway flag; Chrome
 *     prints a fresh token to register.
 *   - non-localhost → ReCaptchaEnterpriseProvider with
 *     NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY (a public identifier).
 *     Missing key = visible error. A registered debug token cannot
 *     ship in a public bundle because the code never reads one.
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

/**
 * The registered debug token for LOCAL development, set by the
 * developer in the BROWSER (localStorage), never by the build.
 *
 * v4 review fix (P0-3): the token used to be read from
 * NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN — but Next.js inlines
 * every NEXT_PUBLIC_* value into the public JavaScript bundle at
 * BUILD time, so the runtime localhost check could never prevent a
 * registered token from shipping inside the production bundle. The
 * env var is gone entirely now: a developer pastes their token once
 * per browser at
 *
 *   localStorage.setItem('FIREBASE_APPCHECK_DEBUG_TOKEN', '<uuid>')
 *
 * (or leaves it unset and lets Chrome print a throwaway token to
 * register), and public deployments require the reCAPTCHA Enterprise
 * site key (NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY — a public
 * identifier by design, safe to embed).
 */
const APPCHECK_DEBUG_TOKEN_KEY = 'FIREBASE_APPCHECK_DEBUG_TOKEN'

/** The App Check instance — kept so a retry after a failed token
 *  exchange reuses it instead of calling initializeAppCheck() twice
 *  (the SDK throws on duplicate registration). */
let appCheckInstance: unknown = null

export async function ensureAppCheck(): Promise<void> {
  if (!appCheckPromise) {
    const attempt = (async () => {
      const app = await getFirebaseApp()
      setAppCheckState({ state: 'initializing' })
      const { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } = await import('firebase/app-check')
      const local = isLocalHost()
      const siteKey = process.env.NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY
      let provider: 'debug' | 'recaptcha-enterprise'
      if (local) {
        // Local development ONLY. The token comes from localStorage
        // (developer-pasted, never build-inlined); when unset, the
        // throwaway `true` makes Chrome print a fresh token to
        // register at Firebase console → App Check → Manage debug
        // tokens.
        let debugToken: string | true = true
        try {
          const stored = window.localStorage.getItem(APPCHECK_DEBUG_TOKEN_KEY)
          if (stored) debugToken = stored
        } catch {
          /* storage unavailable → throwaway token */
        }
        ;(window as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken
        provider = 'debug'
      } else if (!siteKey) {
        throw new Error(
          'App Check is not configured for this deployment: set NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY (reCAPTCHA Enterprise site key registered for this domain). Canvix Hybrid requires App Check before any AI call — debug tokens are local-only by design. See docs/HYBRID.md.',
        )
      } else {
        provider = 'recaptcha-enterprise'
      }
      // v4 fix: initialize ONCE per app instance; a retry after a
      // failed token exchange reuses the registered instance (the
      // SDK rejects a second initializeAppCheck for the same app).
      if (!appCheckInstance) {
        appCheckInstance = initializeAppCheck(app as never, {
          provider: new ReCaptchaEnterpriseProvider(
            local ? '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI' : siteKey!,
          ),
          isTokenAutoRefreshEnabled: true,
        })
      }
      // Explicit token exchange: a failure sets a VISIBLE state —
      // never swallowed. fix #5: the failed promise is NOT cached;
      // the next call retries the EXCHANGE against the kept instance.
      try {
        await getToken(appCheckInstance as never, false)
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
 * gesture (a click) — the Prompt API enforces this (Chrome's
 * LanguageModel.create() throws without a recent activation, and the
 * SDK's download() calls create()). Reports honest progress (0..1)
 * while downloading; resolves immediately when the model is already
 * available. fix #4: runs on the DEVICE rails — no App Check
 * exchange, no cloud params, no network prerequisite beyond the
 * model download itself.
 *
 * v4 fix (P0-2) — the model is constructed in ONLY_ON_DEVICE mode,
 * exactly as the SDK's runtime source prescribes for a device-only
 * download: initializeDeviceModel() then reports availability
 * honestly (UNAVAILABLE → visible error instead of the silent
 * no-op PREFER_ON_DEVICE performs). No inCloudParams is set: the
 * device path never reads them (the SDK would only use them — and
 * its own model-name default — for a CLOUD request, which this
 * helper can never make).
 */
export async function initializeDeviceModel(
  generativeModel: DeviceInitializable,
  onProgress?: (progress: number) => void,
): Promise<void> {
  await generativeModel.initializeDeviceModel(onProgress)
}

/** A generative model bound to the device rail (ONLY_ON_DEVICE). */
export interface DeviceModel extends DeviceInitializable {
  generateContent(request: unknown, options?: { signal?: AbortSignal }): Promise<unknown>
}

/**
 * Build the device-rail generative model used for the Gemini Nano
 * download AND all local-only inference. Only OnDeviceParams are
 * provided; the ONLY_ON_DEVICE mode guarantees the request can never
 * silently serve from the cloud (SDK: cloud fallback is impossible in
 * this mode — an unavailable model throws).
 */
export async function getDeviceModel(onDeviceParams?: {
  promptOptions?: unknown
  createOptions?: unknown
}): Promise<DeviceModel> {
  const ai = await getDeviceRails()
  const { getGenerativeModel, InferenceMode } = await import('firebase/ai')
  return getGenerativeModel(ai as never, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    ...(onDeviceParams ? { onDeviceParams: onDeviceParams as never } : {}),
  }) as unknown as DeviceModel
}

export interface DeviceInitializable {
  initializeDeviceModel(onDownloadProgress?: (progressValue: number) => void): Promise<void>
}
