# Issue #88 — Closure Note and Draft Follow-up

**Issue:** [#88 “Proposal: app-shell i18n framework + Korean translation (offering to contribute)”](https://github.com/mir-ashiq/canvix/issues/88)
**Data source:** read-only GitHub API via `scripts/ghv-api.sh GET …` on 2026-12-31 (issue, comments,
timeline, PR #102, PR/issue search). No token was printed; nothing was posted.
**Repo cross-check:** `eb11123` (v0.36.4) — `src/lib/i18n/**` matches what PR #102 shipped; see
`I18N-FOUNDATION.md` §2.
**Companion:** `I18N-FOUNDATION.md` (same folder) — audit, design and the checker change.

---

## 1. Closure state (facts)

| Field | Value |
|---|---|
| State | **closed**, `state_reason: completed` |
| Closed by | `mir-ashiq` (OWNER) |
| Closed at | 2026-12-23T04:44:04Z (3 weeks after the last comment, 2026-12-02T13:41:21Z) |
| Closing comment | **none** — the `closed` timeline event is the last of 27 events; no comment explains the closure |
| Opened by / when | `ongocompany` (CONTRIBUTOR), 2026-11-26T05:16:44Z |
| Comments | 6 (5 by the maintainer, 1 by the contributor) |
| Labels / assignees / milestone | none |
| Reactions | 1 × 👍 on the issue body |
| Linked PRs | #102 (by `ongocompany`, **merged**), #103 (by `mir-ashiq`, closed) |
| Linked issue | #127 (custom fonts, by `mir-ashiq`, closed) |

### 1.1 Thread timeline

| # | Author · UTC | Substance |
|---|---|---|
| body | ongocompany · 11-26 05:16 | Proposal: dependency-light app-shell i18n + `ko`, three small PRs; asked (1) whether upstream wants it now, (2) library preference, (3) surfaces to avoid. |
| 1 | mir-ashiq · 11-26 06:14 | **Welcome.** Prefers a lightweight typed dictionary + hook (open to `next-intl` if clearly better; decide in PR 1 review); “avoiding unnecessary dependencies, routing changes, or complexity”. Agrees to the 3-PR plan: PR 1 foundation + one editor surface, PR 2 editor + dashboard coverage, PR 3 Korean + completeness checks. Out of scope: admin console, landing page, API contracts. Compatibility list: English default and unchanged, English fallback, no URL/state/document impact, UI language separate from canvas text / AI prompts / design-translate, no hydration issues, tests + a way to find missing keys. Invites PR 1 against `main`. |
| 2 | ongocompany · 11-30 00:23 | **PR 1 opened: #102** — dependency-free source-text-as-key foundation (`src/lib/i18n`, `npm run i18n:check`, unit + Playwright tests, `docs/I18N.md`) + PanelShell/Text panel (22 strings). Also a self-hosted + MCP write-up with five rough edges. |
| 3 | mir-ashiq · 11-30 04:47 | PR #102 “has landed 🎉”. Rough edge #1 (IPv6-first SSRF pin) fixed in PR #103 with dual-stack dialling instead of an IPv4 preference. Asks for focused issues for #2–#5. |
| 4 | mir-ashiq · 12-02 05:27 | Rough edge #2 (Gemini `thinking` param) fixed on `main` (8b90fa0). |
| 5 | mir-ashiq · 12-02 12:48 | Rough edge #3 (CJK/Hangul text width) fixed on `main` (6f6e1b9); new `src/lib/text-width.ts`. Closes with: *“This issue stays open — PR 2/PR 3 of the i18n plan and rough edge #4 … are still tracked here.”* |
| 6 | mir-ashiq · 12-02 13:41 | Rough edge #4 (progressive JPEG in PDF) fixed (aebb8aa); wishlist #5a `delete_design` shipped (8819ad9); #5b split into #127. Closes with: *“This issue stays open — PR 2/PR 3 of the i18n plan are still the live thread.”* |
| — | mir-ashiq · 12-02 19:13 | Timeline references commit a5943e36 (site fonts for #127) — not an i18n change. |
| — | mir-ashiq · 12-23 04:44 | **Issue closed** as `completed`, no comment. |

### 1.2 PR #102 (the only PR from `ongocompany`)

`feat(i18n): app-shell i18n foundation + Text panel proof of concept` — opened 2026-11-30T00:22:56Z,
**merged** 2026-11-30T04:24:46Z (merge commit `bd97be38…`), +506 / −26 over 10 files, base `main`,
head `upstream-pr/i18n-foundation`. The body says `Refs #88` (not `Closes`), so the merge did not
auto-close the issue. A repo-wide search for PRs by `ongocompany` returns exactly this one PR; a search
for i18n/locale/translation PRs or issues returns only #102 and #88.

### 1.3 What was decided

1. **App-shell i18n + Korean are wanted upstream** (comment 1), with the editor and dashboard as the
   first scope and the admin console, landing page and API contracts excluded.
2. **Architecture: dependency-free, source-text-as-key dictionary + hook** — the maintainer's stated
   preference, confirmed by merging PR #102 with that design (`next-intl` was left as a “switch later
   if formatting/plural rules need it” option; `docs/I18N.md:69–84`).
3. **Delivery in small PRs:** PR 1 foundation + proof of concept → **merged**; PR 2 coverage → **not
   opened**; PR 3 Korean dictionary + completeness check → **not opened**.
4. **Compatibility contract** (comment 1) is the review checklist for every later i18n PR: English
   byte-identical, English fallback, no URL/editor-state/document changes, UI language separate from
   design content and prompts, no hydration mismatch, tests, missing-key report.
5. **Closure:** recorded as *completed* by the maintainer without a stated reason. The thread itself
   (comments 5 and 6) had said it would stay open for PR 2/PR 3, so the closure is **not explained on
   the record**; whether the maintainer considers the proposal fulfilled by PR 1, or intends to drive
   coverage in-house, is unknown from the public data.

### 1.4 What is *not* done relative to the thread's plan

- PR 2 (editor + dashboard coverage): 22 strings translated out of roughly 700 candidate sites
  (`I18N-FOUNDATION.md` §3.2); the left rail named in the e2e test as untranslated
  (`tests/e2e/i18n.spec.ts:55`).
- PR 3 (Korean dictionary + completeness checks): no `--strict` gate runs in CI
  (`I18N-FOUNDATION.md` §3.5); no language picker exists (§3.3).
- No maintainer note to `ongocompany` after comment 6.

## 2. Draft follow-up comment — **DRAFT, NOT POSTED**

> **Status: DRAFT for the maintainer to review, edit and post. Nothing has been submitted to GitHub.**
> Bracketed `[…]` parts are optional or need a maintainer decision. Remove this box before posting.

```markdown
@ongocompany — a late but sincere follow-up on this thread.

First, thank you again. PR #102 gave Canvix its app-shell i18n foundation — `src/lib/i18n`, the
source-text-as-key `t()` / `msg()` helpers, `npm run i18n:check`, the unit and Playwright tests and
`docs/I18N.md` — and the Text panel has been shipping in Korean since it merged. Your self-hosted +
MCP write-up also turned into four fixes (#103 for the IPv6-first SSRF pin, plus the Gemini
`thinking` param, CJK/Hangul text-width estimation and progressive JPEG in PDF export), the
`delete_design` MCP tool, and #127 for custom fonts.

I closed this issue as completed once the foundation landed, and I should have said so here at the
time. To be clear about what that closure does **and does not** mean: the framework part of your
proposal is done; PR 2 (editor + dashboard coverage) and PR 3 (the full Korean dictionary and a
completeness gate) are still open work, and the offer you made in your first comment still stands.

For anyone picking that up — you, or another Korean speaker — the drop-in path is intentionally
small:

1. In a component, `const t = useT()` and wrap the visible text, `aria-label`s and placeholders with
   `t('…')`; for labels in module-level arrays use `msg('…')` and render them with `t(item.label)`.
   `docs/I18N.md` has the full API table.
2. Run `npm run i18n:check` and add the keys it lists to
   `src/lib/i18n/locales/ko/<surface>.ts` (one file per surface, one entry per line). Missing keys
   fall back to English, so a partial dictionary is safe — the check just makes it visible.
   [If merged: The checker now also fails `--strict` when a locale folder is not registered in
   `LOCALES`, or when a surface file is not spread into the locale's `index.ts`.]
3. One surface group per PR, English output byte-for-byte unchanged, and the `i18n:check` report pasted
   into the description. The left rail and the panel titles are the natural next step (~20 strings),
   then the top bar / page bar / zoom controls, then the dashboard.

The same layout is ready for Japanese and Spanish (mirror the `ko` file set), and the registry will
carry a `dir` field so Persian/Arabic/Urdu can be added later — with RTL layout mirroring treated as
its own follow-up, and canvas text direction staying a per-element setting that the UI language never
touches.

If you'd like to send PR 2 or PR 3, they are very welcome against the latest `main`; if your
priorities have moved on, no problem at all — the foundation is there for whoever picks it up next.
[Optional: I've opened #<issue> to track remaining coverage so it does not depend on this thread.]

— Canvix maintainer
```

### 2.1 Notes for whoever posts the draft

- **Closure sentence.** The draft states only what the API shows (closed as completed after the
  foundation merged) and adds an apology for the missing note. If the actual reason differs, replace
  that sentence rather than the rest of the comment.
- **Checker sentence in step 2.** It describes the `scripts/i18n-check.mjs` change made in this sprint
  (`I18N-FOUNDATION.md` §4). Keep it only once that change is merged; otherwise delete the bracket.
- **Tracking issue.** Opening a small “app-shell i18n coverage” issue and linking it here gives PR 2/3 a
  home that does not depend on a closed thread; the draft works with or without it.
- **Do not** promise RTL layout, a language picker or a `ko` ship date in the comment; they are
  follow-ups listed in `I18N-FOUNDATION.md` §9.

## 3. API calls made (read-only)

```
GET /repos/mir-ashiq/canvix/issues/88
GET /repos/mir-ashiq/canvix/issues/88/comments?per_page=100
GET /repos/mir-ashiq/canvix/issues/88/timeline?per_page=100
GET /repos/mir-ashiq/canvix/pulls/102
GET /repos/mir-ashiq/canvix/commits/a5943e36
GET /search/issues?q=repo:mir-ashiq/canvix+is:pr+author:ongocompany
GET /search/issues?q=repo:mir-ashiq/canvix+is:pr+i18n+OR+locale+OR+korean+OR+translation+in:title
GET /search/issues?q=repo:mir-ashiq/canvix+is:issue+i18n+OR+locale+OR+translation+in:title
```

All returned HTTP success; response bodies were parsed locally and not committed anywhere.
