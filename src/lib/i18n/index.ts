// ─────────────────────────────────────────────────────────────
// App-shell i18n — dependency-free, source-text-as-key.
//
// The English string in the code IS the key: `t('Add a text box')`.
// English therefore renders byte-identical to the pre-i18n UI (the
// Playwright suite selects by text), a locale with a missing entry
// falls back to English, and a new upstream string never breaks a
// translated build — it just shows up in `npm run i18n:check`.
//
// Locale choice: localStorage → NEXT_PUBLIC_CANVIX_DEFAULT_LOCALE →
// 'en'. The server and the first client paint always use 'en' (the
// useSyncExternalStore server snapshot), so there is no hydration
// mismatch; a non-English locale applies right after hydration.
// ─────────────────────────────────────────────────────────────

import { useCallback, useSyncExternalStore } from 'react'
import { ko } from './locales/ko'

export type Dictionary = Readonly<Record<string, string>>
export type Vars = Readonly<Record<string, string | number>>

export const LOCALES = {
  en: { label: 'English', dict: {} as Dictionary },
  ko: { label: '한국어', dict: ko },
} as const

export type Locale = keyof typeof LOCALES
export const DEFAULT_LOCALE: Locale = 'en'
const STORAGE_KEY = 'canvix:locale'

export function isLocale(v: unknown): v is Locale {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(LOCALES, v)
}

/** `{name}` placeholders → values. Unknown placeholders stay as written. */
export function interpolate(text: string, vars?: Vars): string {
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

/** Separates an optional disambiguating context from the source text.
 *  A key written as `to` + `##` + `page range` renders "to" in English and
 *  lets a locale translate it differently from the same word elsewhere. */
export const CONTEXT_SEPARATOR = '##'

function sourceText(key: string): string {
  const i = key.indexOf(CONTEXT_SEPARATOR)
  return i === -1 ? key : key.slice(0, i)
}

/** Pure lookup: the locale's entry, else the English source text. */
export function translate(locale: Locale, text: string, vars?: Vars): string {
  const hit = LOCALES[locale].dict[text]
  return interpolate(hit || sourceText(text), vars)
}

// ── tiny external store (no provider needed) ──────────────────
function initialLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (isLocale(saved)) return saved
  } catch {
    /* storage blocked — fall through */
  }
  const env = process.env.NEXT_PUBLIC_CANVIX_DEFAULT_LOCALE
  return isLocale(env) ? env : DEFAULT_LOCALE
}

let current: Locale = initialLocale()
const listeners = new Set<() => void>()

function applyHtmlLang(locale: Locale) {
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}
if (current !== DEFAULT_LOCALE) applyHtmlLang(current)

export function getLocale(): Locale {
  return current
}

export function setLocale(locale: Locale): void {
  if (locale === current) return
  current = locale
  try {
    window.localStorage.setItem(STORAGE_KEY, locale)
  } catch {
    /* storage blocked — the choice lasts for this tab */
  }
  applyHtmlLang(locale)
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Current locale, reactive. Server + first paint: 'en'. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, () => DEFAULT_LOCALE)
}

export type TFunction = (text: string, vars?: Vars) => string

/** Reactive translator for components: `const t = useT()`. */
export function useT(): TFunction {
  const locale = useLocale()
  return useCallback((text: string, vars?: Vars) => translate(locale, text, vars), [locale])
}

/** Marks a string for translation without translating it — for
 *  module-level data (a `label` field in a constant array) that a component
 *  later renders through `t(item.label)`. Identity at runtime; it only
 *  makes the literal visible to `npm run i18n:check`. */
export function msg(text: string): string {
  return text
}

/** Non-reactive translator for event handlers and plain modules
 *  (toasts, status messages). */
export function tNow(text: string, vars?: Vars): string {
  return translate(current, text, vars)
}
