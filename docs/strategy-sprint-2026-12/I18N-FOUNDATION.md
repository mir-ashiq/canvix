# App-shell i18n Foundation — Canvix v0.36.4

**Scope:** `src/lib/i18n/**`, `scripts/i18n-check.mjs`, `docs/I18N.md`, `tests/e2e/i18n.spec.ts`, and a
heuristic sweep of app-shell surfaces (left rail, top bar, panels, dashboard, settings, empty states),
read at `eb11123` on `sprint/strategy-2026-12`. Every claim cites `file:line`.
**Goal:** the smallest foundation on which Korean (`ko`) can land as a drop-in PR, with Japanese (`ja`)
and Spanish (`es`) as mirrors of the same layout, and Persian/Arabic/Urdu (`fa`/`ar`/`ur`) pre-wired for
`dir` without shipping any RTL behaviour yet.
**Changed in this sprint:** `scripts/i18n-check.mjs` only (two structure checks, §4). No component,
locale file or `src/lib/i18n/index.ts` line was touched — canvas RTL text rendering is unaffected.
**Companion:** `ISSUE-88-NOTE.md` (same folder) for the #88 thread state and the draft follow-up.

---

## 1. Summary

- The foundation the maintainer asked for in #88 **already exists and is merged** (PR #102, 2026-11-30):
  a 124-line, dependency-free, source-text-as-key module (`src/lib/i18n/index.ts`), one locale (`ko`),
  one surface (PanelShell + Text panel, **22 strings**), 7 unit tests and 3 Playwright tests.
- Coverage is the gap, not plumbing: those 22 strings sit beside roughly **700 candidate hardcoded
  string sites** across 27 shell files (heuristic, §3.4). There is **no language picker** (`setLocale`
  has zero call sites), **no `dir` data**, and `i18n:check` **runs nowhere in CI**.
- The planned PR 2 (expand coverage) and PR 3 (Korean dictionary + completeness check) from the #88
  thread were **never opened**; #88 was closed as *completed* on 2026-12-23 without a closing comment.
- Recommended path (§5–§7): do not add a framework. Register `dir` on the `LOCALES` table, wrap the
  next surfaces with the existing `useT()` / `msg()` idiom, keep one dictionary file per surface, and
  let the (now slightly stricter) checker guard the structure. The Korean PR needs no new API.

## 2. What exists today

### 2.1 Module — `src/lib/i18n/index.ts` (124 lines)

| Export | Lines | Behaviour |
|---|---|---|
| `LOCALES` | 22–25 | `{ en: { label, dict: {} }, ko: { label: '한국어', dict: ko } } as const`. English has an **empty dictionary**: the source text is the key, so English renders byte-identical to the pre-i18n UI. |
| `isLocale` | 31–33 | `hasOwnProperty` guard; unknown values fall to `en`. |
| `interpolate` | 36–39 | `{name}` placeholders; unknown placeholders are left as written. |
| `CONTEXT_SEPARATOR = '##'` | 44–49 | `'to##page range'` renders `to` in English and lets a locale translate it differently from a bare `to`. |
| `translate(locale, text, vars)` | 52–55 | Pure lookup: locale entry, else English source text. |
| `initialLocale` | 58–68 | `localStorage['canvix:locale']` → `NEXT_PUBLIC_CANVIX_DEFAULT_LOCALE` → `'en'`. |
| `applyHtmlLang` | 73–75 | Sets `document.documentElement.lang` only. **No `dir` handling exists.** |
| `setLocale` / `useLocale` | 82–102 | Tiny external store; `useSyncExternalStore` server snapshot is `'en'`, so server and first paint agree (no hydration mismatch); a saved locale applies after hydration. |
| `useT()` | 107–110 | Reactive `t(text, vars)` bound to the current locale. |
| `msg(text)` | 116–118 | Identity function that marks module-level labels for the checker. |
| `tNow(text, vars)` | 122–124 | Non-reactive translator for handlers/toasts. |

The design rationale (source-text keys, no `next-intl`, no routing change) is documented in
`docs/I18N.md:69–84` and matches the maintainer's requirements in the #88 thread
(comment 1, 2026-11-26: English default, English fallback, no URL/state impact, UI language separate
from canvas content, no hydration issues, a way to find missing keys).

### 2.2 Locale files

```
src/lib/i18n/locales/ko/index.ts    (6 lines)   → export const ko: Dictionary = { ...editor }
src/lib/i18n/locales/ko/editor.ts   (31 lines)  → 22 entries, one per line (lines 8–30)
```

Per-surface files merged in the locale's `index.ts` are the project's **namespace** mechanism
(`docs/I18N.md:45–54`). Only `ko` exists.

### 2.3 Consumers — exactly two files

- `src/components/editor/panels/panel-shell.tsx:6` (import), `:27` (`useT()`), calls at `:41, :59, :61,
  :71, :72, :74, :76, :77` — close button, search input, AI prompt buttons.
- `src/components/editor/panels/TextPanel.tsx:7` (import); 15 call sites (`:15 … :125`) covering the
  panel title/subtitle and every text-box card.
- Props that flow **into** `PanelShell` (`title`, `subtitle`, `searchPlaceholder`) are rendered verbatim
  (`panel-shell.tsx:39, :46, :57`); the **caller** translates them (`TextPanel.tsx:15`). Every other
  panel passes raw English literals (§3.1).

No other file imports `@/lib/i18n`. `setLocale`, `useLocale`, `tNow` and `msg` have **zero call sites**
outside the module (grep over `src/`, excluding `src/lib/i18n` and tests).

### 2.4 Tests

- `src/lib/i18n/i18n.test.ts` — 7 tests (`:5–41`): English identity, ko lookup, English fallback,
  `{placeholder}` interpolation, **placeholder parity for every dictionary entry** (`:24–29`), `##context`,
  `isLocale`. Runs under `vitest run` (`vitest.config.ts:12` includes `src/**/*.test.ts`).
- `tests/e2e/i18n.spec.ts` — 3 Playwright tests (`:35`, `:46`, `:75`): English unchanged and
  `<html lang="en">`; a saved `ko` locale translates the Text panel after hydration with no URL change
  and no hydration error (`:48–73`); an unknown saved locale is ignored. The test itself records the
  current limit: *“the rail is not translated yet → it falls back to English”* (`:55–56`).

### 2.5 Contributor docs

`docs/I18N.md` (84 lines): how the key scheme works, the API table, call-site rules, how to add strings
and languages, the `i18n:check` commands, and the “why not `next-intl`” section. It is accurate for the
code as of this commit. Gaps around it are listed in §3.6.

## 3. Gaps (evidence)

### 3.1 Hardcoded app-shell strings — the surfaces a Korean PR would cover

| Surface | Evidence (file:line) |
|---|---|
| Left rail tabs | `LeftRail.tsx:15–27` — `PANELS` array with `label:` literals (Templates, Elements, Text, Brand, Uploads, Photos, Videos, Audio, Tools, Projects, Apps) at module level → the `msg()` case; `:49` `aria-label="Editor tools"` |
| Panel titles passed to `PanelShell` | `BrandPanel.tsx:250` (`title="Brand" subtitle="Your colours, fonts, palettes & logos."`), `AudioPanel.tsx:211`, `AppsPanel.tsx:22`, `ProjectsPanel.tsx:59` (`searchPlaceholder="Search your designs"`) |
| Top bar | `TopBar.tsx:74` (`aria-label="Back to home" title="Home"`), `:113` “File menu”, `:175` “Editing mode”, `:214/:217` Undo/Redo, `:231` “Preview design”, `:238–239` “Present with speaker notes” |
| Zoom / page bar | `ZoomControls.tsx:50, :56, :63, :73, :85, :87`; `PageBar.tsx:93–94, :101–102, :115–116, :131, :168` (Duplicate/Delete/Add page, Speaker notes, Resize this page) |
| Dashboard / empty states | `Dashboard.tsx:559–560` “Create a design”, `:782` “Start a new design”, `:955` “Recent designs”, `:1033–1035` “New folder”, `:1121` “Create a folder first — ‘New folder’ above” |
| Settings / profile | `ProfilePanel.tsx:71–81` — capability rows with `label` and `hint` literals |
| Shell + error states | `AppShell.tsx:17` “Loading editor…”; `ErrorBoundary.tsx:165` “Something went wrong” |

### 3.2 Magnitude (heuristic)

A regex sweep of the 27 shell files (editor rail/top bar/page bar/zoom/properties bar, all panels,
dashboard, profile, MCP card, auth dialog, error boundary, app shell) counts **333 JSX attributes**
(`aria-label`/`title`/`placeholder`/`label`/…), **64 object-literal labels** and **304 JSX text nodes**
with Latin text — about **700 candidate sites**, of which 22 are translated. Treat this as an upper
bound: the sweep cannot tell an icon `name` from a visible label. Largest surfaces: `PropertiesBar.tsx`
(152 + 57), `Dashboard.tsx` (28 + 5 + 72), `TopBar.tsx` (20 + 24).

### 3.3 No way to choose a language in the UI

The locale can only be set by writing `localStorage['canvix:locale']` (the e2e test does exactly this,
`tests/e2e/i18n.spec.ts:48`) or via `NEXT_PUBLIC_CANVIX_DEFAULT_LOCALE`. `docs/I18N.md:38` describes
`useLocale()` / `setLocale()` / `LOCALES` as the building blocks for a picker, but none is rendered.
`NEXT_PUBLIC_CANVIX_DEFAULT_LOCALE` is also absent from `.env.example`.

### 3.4 No RTL readiness

- `LOCALES` carries no direction; `applyHtmlLang` sets only `lang` (`index.ts:73–75`).
- Layout uses physical utilities: in `TopBar.tsx`, `LeftRail.tsx`, `panel-shell.tsx` and `Dashboard.tsx`
  there are **46** `left-/right-/pl-/pr-/ml-/mr-/border-l-/border-r-/rounded-l-/rounded-r-/text-left/right`
  occurrences and **0** logical (`start/end/ps/pe/ms/me/border-s/border-e/text-start/end`) ones.
- `Tip` positions tooltips with physical sides (`tooltip.tsx:14`, `'right'` for the vertical rail) and
  estimates width as `label.length * 7` px (`tooltip.tsx:27`) — a Latin assumption that under-sizes
  Hangul/CJK tooltips (the same class of bug fixed for text measurement in #88 comment 5).

What **must not change**: canvas text direction is a per-element property. `element-node.tsx:221`
(`t.direction === 'rtl'`), `:236` (explicit Konva `direction`) and `:244–246` (alignment mirroring;
again `:757–760`), and the DOM editing overlay pins `direction` from the element
(`CanvasStage.tsx:938`). Nothing in the UI-locale layer reads or writes these.

### 3.5 `i18n:check` is not a gate

`.github/workflows/*.yml` contains no reference to `i18n:check`; `--strict` (documented at
`docs/I18N.md:60`) is therefore never exercised. A new `t('…')` call without a `ko` entry passes every
gate the project runs.

### 3.6 Checker conventions and blind spots (pre-sprint)

`scripts/i18n-check.mjs` (103 lines before this sprint):

- Sees only **string-literal first arguments** to `t(`, `tNow(`, `msg(` (`:53`); dynamic keys and plain
  props/JSX attributes are invisible — which is why the ~700 sites in §3.2 do not appear in the report.
- Reads dictionaries with a line-anchored regex (`:68–72`): an entry must **start a line**. A dictionary
  written on one line is silently read as empty (observed during verification, §8.3).
- `index.ts` of a locale is skipped (`:83`), so a surface file that is **not spread** into it still
  counts as translated — the report would say “translated” while the app shows English.
- A folder under `locales/` is reported even if the locale is **not registered** in `LOCALES`.
- Placeholder parity is enforced by vitest (`i18n.test.ts:24–29`), not by the checker.
- `--strict` exited 1 on `missing` only (`:103`).

### 3.7 Documentation drift

- `CHANGELOG.md`, `CONTRIBUTING.md`, `AGENTS.md` and `README.md` contain no i18n reference; the merged
  PR #102 is not mentioned in the changelog (grep for `i18n`, `korean`, `locale`, `locali[sz]`,
  `translation` → only line 4602, the design-translation feature).
- `ROADMAP.md:212` still lists “i18n framework” under *choose deliberately* and `:258` lists
  “app-shell i18n” as a later item, although the foundation is merged.
- `docs/I18N.md` describes the runtime API accurately but says nothing about RTL, the per-surface
  file convention as a *requirement* (it is only a suggestion there), or the checker's line-anchored
  reading.

### 3.8 Issue #88

Closed as *completed* by `mir-ashiq` on 2026-12-23T04:44:04Z with no closing comment; the last thread
comment (2026-12-02) said the issue “stays open — PR 2/PR 3 of the i18n plan are still the live
thread”. `ongocompany` has authored exactly one PR in the repo (#102). Details and a draft follow-up
are in `ISSUE-88-NOTE.md`.

## 4. What `i18n:check` enforces — before and after this sprint

Run: `npm run i18n:check` (`package.json:18` → `node scripts/i18n-check.mjs`), flags `--strict`, `--json`.

| Check | Before | After (this sprint) |
|---|---|---|
| Source strings: every literal in `t(`/`tNow(`/`msg(` under `src/` (tests, `generated/`, locale files excluded) | ✔ | ✔ unchanged |
| Per locale: `missing` (source strings without an entry), `unused` (entries no call site uses), `duplicate` (same key in two surface files) | ✔ | ✔ unchanged |
| **Registered**: every folder in `locales/` must be a key in `LOCALES` (`index.ts`) | ✘ | ✔ new — `scripts/i18n-check.mjs:81–86, :110` |
| **Merged**: every `export const x: Dictionary` in a surface file must be spread (`...x`) into the locale's `index.ts` | ✘ | ✔ new — `:102–109` |
| `--strict` exit 1 on | `missing` | `missing` **or** an unregistered locale **or** an unmerged surface (`:129`) |
| `--json` shape | `{ sourceStrings, translated, missing, unused, duplicates }` | adds `registered: boolean`, `unmerged: string[]` (`:115`) |

Design notes: the plain-text summary line is byte-identical to before when the tree is healthy; the new
lines are printed only when there is something to report. If the `LOCALES = { … } as const` block is
ever rewritten in a shape the regex does not recognise, the registration check is skipped rather than
flagging every locale (`:84–85`). `en` needs no folder (its dictionary is the identity), and a
registered-but-missing-folder locale fails at import time, so only the folder→registry direction is
checked.

## 5. Design — the minimal foundation

### 5.1 String registry shape (unchanged)

Keep **source-text-as-key** with **one `Dictionary` file per surface**, merged in the locale's
`index.ts`. Do **not** introduce a central `app-shell-strings.ts`:

- The checker reads **call sites**, not a registry; a separate registry of labels would duplicate the
  literals that already live in components and drift from them.
- The project idiom for module-level labels is `msg('…')` in the owning component file, rendered later
  through `t(item.label)` (`index.ts:112–118`, `docs/I18N.md:37`). `LeftRail.tsx:15–27` is the
  textbook case.
- A registry file with no consumer would be dead code. For that reason **no `app-shell-strings.ts` was
  created in this sprint**, and no vitest file was added for one.

### 5.2 Hook / helper API (unchanged, one addition proposed)

Use what exists: `const t = useT()` in components; `tNow()` in handlers/toasts; `msg()` for
module-level labels; `t('…', { n })` for variables; `t('word##context')` for ambiguous words; one `t`
call per plural/conditional branch (no ICU).

Proposed for the next PR that touches `index.ts` (design only here — `index.ts` is outside this
agent's ownership):

```ts
export type TextDirection = 'ltr' | 'rtl'
export const LOCALES = {
  en: { label: 'English', dir: 'ltr', dict: {} as Dictionary },
  ko: { label: '한국어', dir: 'ltr', dict: ko },
} as const
```

That single field is the whole RTL data model. Consumers read `LOCALES[locale].dir`; no new hook is
needed. `applyHtmlLang` keeps setting `lang` only (§5.4 explains why it must not set `dir`).

### 5.3 Locale file layout — ko / ja / es and the RTL locales

```
src/lib/i18n/locales/
  ko/ index.ts  editor.ts  shell.ts  dashboard.ts      ← shell.ts = rail, top bar, page/zoom bars
  ja/ index.ts  editor.ts  shell.ts  dashboard.ts      ← same file set as ko
  es/ index.ts  editor.ts  shell.ts  dashboard.ts
  fa/ index.ts  editor.ts  shell.ts  dashboard.ts      ← + dir: 'rtl' on the LOCALES entry
  ar/ …  ur/ …
```

Rules:

1. **Mirror the reference file set.** A new locale creates the same surface files as `ko`; each file
   exports one `Dictionary`; `index.ts` imports and spreads every file. The checker now fails
   `--strict` when a file is forgotten in `index.ts` or the locale is not registered (§4).
2. **Partial is allowed, visible is required.** A locale may trail behind English — fallback is by
   design — but `npm run i18n:check` must show the exact `missing` list, and the PR description should
   paste that report.
3. **One entry per line, key at line start** (checker convention, `scripts/i18n-check.mjs:72–77`).
4. **Placeholders must match the source** (`i18n.test.ts:24–29` fails the suite otherwise).
5. **Never translate** canvas content, AI prompts, API payloads, MCP tool schemas, or the design
   *Translate* feature (thread requirement; `docs/I18N.md:3–5`). Strings that are persisted into
   documents (e.g. default element text) stay English at the call site.

### 5.4 RTL `dir` readiness — data now, scoped application later

1. **Now:** `dir` on every `LOCALES` entry (all `'ltr'`). Zero runtime effect.
2. **When the first RTL locale is registered**, apply `dir` **only to app-shell chrome roots** —
   `LeftRail`'s `<nav>` (`LeftRail.tsx:44`), `TopBar`'s root, each `PanelShell` root
   (`panel-shell.tsx:36`), the dashboard root — via `dir={LOCALES[locale].dir}`.
   **Never on `<html>` or `<body>`**: portaled dialogs and popovers mount under `body`
   (`src/components/ui/dialog.tsx:21–24, :58`) and would not inherit a chrome-level `dir` anyway, while
   a document-level `dir` would be inherited by every DOM surface that shows design text (comments,
   notes, presenter notes) and by future overlays. The two places that render canvas text already pin
   direction per element (`element-node.tsx:236`, `CanvasStage.tsx:938`) and must keep doing so.
3. **Portaled surfaces** read the direction themselves: wrap `DialogContent` / `PopoverContent` /
   `DropdownMenuContent` in `src/components/ui/*` with `dir` from `LOCALES[useLocale()].dir` so dialog
   chrome mirrors with the shell while their design-content children stay untouched.
4. **CSS before `dir`:** migrate physical utilities to logical ones (`ps-/pe-/ms-/me-/start-/end-`,
   `border-s/e`, `rounded-s/e`, `text-start/end`) per surface *before* enabling `dir`; flip directional
   icons (chevrons, arrows) with `[dir=rtl] &` rotations; give `Tip` logical sides and a width estimate
   that tolerates wide glyphs (`tooltip.tsx:14, :27`).
5. **Keep `lang` correct:** `ko`, `ja`, `es`, `fa`, `ar`, `ur` are valid BCP 47 tags; `applyHtmlLang`
   already writes them (`index.ts:73–75`).

Until step 2 happens, `fa`/`ar`/`ur` can be registered for **translation review** with `dir: 'ltr'`
overridden per surface — but the honest statement for contributors is: RTL *layout* is a follow-up to
the first RTL *dictionary*, not a side effect of it.

### 5.5 How the Korean translation PR drops in

Checklist for the contributor (works for ja/es identically):

1. Branch from `main`; no framework change is needed. Pick **one surface group** per PR (§6).
2. In each component: `import { useT } from '@/lib/i18n'`, `const t = useT()`, wrap visible text and
   `aria-label`/`title`/`placeholder` with `t('…')`. For labels in module-level arrays use
   `msg('…')` and `t(item.label)` at render. For props passed to `PanelShell`, translate at the caller
   (`TextPanel.tsx:15` pattern).
3. Run `npm run i18n:check`. Add every reported key to `locales/ko/<surface>.ts` (one per line). If you
   add a new surface file, spread it in `locales/ko/index.ts`; if you add a locale, register it in
   `LOCALES` — both are now checked.
4. Run `npx vitest run src/lib/i18n/i18n.test.ts` (placeholder parity) and the English path of
   `tests/e2e/i18n.spec.ts`; extend the `ko` test to the surface you translated.
5. In the PR description paste the `i18n:check` output and state the English-diff is zero.

What the reviewer checks: English output unchanged (the e2e suite selects by text), no dynamic keys,
no `dir`/`<html>` changes, no translated strings persisted into documents.

### 5.6 How `i18n:check` extends to new namespaces

Nothing to wire: a “namespace” is a surface file, and the checker already reads every `*.ts` in a
locale folder (except `index.ts`), reports duplicates across files, and — as of this sprint — verifies
each file is merged and each locale registered. Optional later flags, **not** implemented now to keep
the script lean: `--locale ko` (filter the report), `--md` (translator checklist for a PR description).

## 6. Rollout order for coverage (PR 2 in the #88 plan)

| Step | Surface | Why first | Approx. strings |
|---|---|---|---|
| 1 | Left rail labels + `PanelShell` titles/subtitles/placeholders | Highest visibility per effort; the e2e test already names the rail as untranslated (`tests/e2e/i18n.spec.ts:55`) | ~15–20 |
| 2 | Top bar, zoom controls, page bar | Always visible in the editor | ~70 |
| 3 | Panels (Elements, Photos, Templates, Brand, Uploads, Tools, Layers, Apps, Projects, Audio, Videos, Background) | Bulk of editor strings | ~250 |
| 4 | Dashboard + profile panel | Second surface in the maintainer's scope | ~110 |
| 5 | Properties bar, dialogs, menus, error/empty states | Long tail | ~300 |

Admin console, landing page and API contracts stay out of scope (thread decision, comment 1).

## 7. Non-goals

- No `next-intl` or any i18n dependency; no locale routing, cookies or URL segments.
- No translation of canvas content, prompts, MCP/REST contracts or the design-translate feature.
- No RTL layout work and no `dir` on `<html>`/`<body>` in this milestone.
- No translation of the app in this sprint (the lead's instruction); design and structure checks only.

## 8. Verification record (this sprint)

### 8.1 Before the change — `node scripts/i18n-check.mjs`

```
ko: 22/22 translated, 0 missing, 0 unused, 0 duplicate
```

(`--strict` exit 0; `--json`: `sourceStrings 22, translated 22, missing [], unused [], duplicates []`.)

### 8.2 After the change — same command, same tree

```
ko: 22/22 translated, 0 missing, 0 unused, 0 duplicate
```

`--strict` exit 0. `--json` now also reports `"registered": true, "unmerged": []` for `ko`.

### 8.3 Synthetic tree (outside the repo, deleted afterwards)

A copy of the script was run against a throw-away `src/` with three locales: `ko` (an extra
`dashboard.ts` **not** spread into `index.ts`), `ja` (clean, `{ ... editor }` with a space), and `es`
(complete but **not** registered in `LOCALES`):

```
es: 1/1 translated, 0 missing, 0 unused, 0 duplicate
  unregistered  locale folder "es" is not a key in LOCALES  (src/lib/i18n/index.ts)
ja: 1/1 translated, 0 missing, 0 unused, 0 duplicate
ko: 1/1 translated, 0 missing, 1 unused, 0 duplicate
  unmerged  dashboard.ts: …dashboard is not spread into index.ts
  unused   "Create a design"
```

Plain run exit 0; `--strict` exit 1. A registry written as `satisfies Record<…>` produced **no**
`unregistered` lines (check skipped). A `fa` entry with `dir: 'rtl'` was recognised as registered.
The same run confirmed the pre-existing line-anchored dictionary reading: single-line dictionaries
were counted as empty until rewritten one entry per line.

### 8.4 Other checks

- `npx vitest run src/lib/i18n/i18n.test.ts` → 7 passed.
- `npx eslint scripts/i18n-check.mjs` → clean; `node --check scripts/i18n-check.mjs` → OK.
- Not run (by instruction): full vitest suite, build, Playwright.

## 9. Recommended next actions (for the lead)

1. Post the drafted follow-up on #88 (`ISSUE-88-NOTE.md` §5) so the standing invitation and the drop-in
   path are on the record after the silent closure.
2. Open PR 2 with step 1 of §6 (rail + panel titles) and add `dir` to `LOCALES` in the same PR; wire
   `npm run i18n:check -- --strict` into CI once `ko` covers the strings PR 2 adds.
3. Add `NEXT_PUBLIC_CANVIX_DEFAULT_LOCALE` to `.env.example`; add an i18n pointer to `CONTRIBUTING.md`
   and a line to `ROADMAP.md:212/:258` reflecting that the framework exists and coverage is open.
4. Add a language picker (settings/profile) built on `useLocale()` / `setLocale()` — the first
   user-facing way to reach `ko`.
