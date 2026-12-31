# Repo hygiene — 2026-12 strategy sprint (Agent 6)

**Date:** 2026-12-31 · **Repo state examined:** `canvix-sprint` worktree of
`mir-ashiq/canvix` at v0.36.4 (commit `eb11123` per the sprint brief; this agent
ran no git commands) · **Branch:** `sprint/strategy-2026-12`

**Scope of this document:** (1) version-sync verification, (2) final-state triage of
the Dependabot PRs #160–#169 with lockfile-drift implications, (3) trade-dress and
visual-differentiation findings and proposals addressing the "Canva clone" perception,
(4) hygiene findings outside this agent's file ownership, handed to the lead.

**Method.** Read-only inspection of the worktree plus read-only GitHub REST calls via
`scripts/ghv-api.sh GET …`. No installs, no git, no writes outside the three owned
files (`README.md`, this document, `EXA-OSS-READINESS.md`). Every claim below is
tagged with how it was established; anything not established is marked **UNVERIFIED**.
This is engineering hygiene documentation, not legal advice.

---

## 1. Version-sync verification — IN SYNC at v0.36.4

| Frame | Value found | Evidence |
|---|---|---|
| `package.json` → `version` | `0.36.4` | `package.json:3` |
| `CHANGELOG.md` → newest release heading | `v0.36.4` ("security — the MCP endpoint can no longer be talked into the operator rail; SVG exports can no longer smuggle script") | `CHANGELOG.md:6`; next-newest is v0.36.3 at line 74 |
| `ROADMAP.md` → status line | "Changelog state: v0.36.4 · `package.json` 0.36.4 · latest published GitHub release: v0.36.4", status date 2026-12-29 | `ROADMAP.md:7` |
| GitHub Release (API) | `v0.36.4`, published `2026-12-29T15:49:13Z` | `GET /repos/mir-ashiq/canvix/releases/latest` |
| Open issues / open PRs | 0 issues; 1 open PR (#193, see §2.4) | `GET …/issues?state=open`, `GET …/pulls?state=open` |

**Result:** no version drift. All four frames (package manifest, changelog, roadmap
status line, published release) agree on v0.36.4. Nothing was edited — per the brief,
these three files are outside this agent's write scope.

Reproduce with (read-only):

```bash
rg -n '"version"' package.json
rg -n -m 3 '^### Release — v' CHANGELOG.md
rg -n -m 1 'Changelog state' ROADMAP.md
/home/z/my-project/scripts/ghv-api.sh GET /repos/mir-ashiq/canvix/releases/latest
```

### 1.1 Stale version frames found elsewhere (not in the three files — flagged, not fixed)

| Where | What | Why it matters | Suggested owner action |
|---|---|---|---|
| `SECURITY.md` → "Supported versions" table | Listed **0.23.x** as "✅ current release line" when this audit started (05:1x); observed updated to **0.36.x** at 05:24 by a concurrent agent — **resolved during the sprint**, not by this agent | A stale table would have left reporters on 0.36.x unable to map their build to the policy | None left for the table; close the root cause in the next row |
| `RELEASE-CHECKLIST.md` §1 step 4 | Greps `docs/ README.md` for stale `v0.2[0-3]` references | `SECURITY.md` is not in the grep path, which is how the 0.23.x row survived | Add `SECURITY.md` (and the root `*.md` set) to the grep in the checklist |
| `src/lib/mcp/tools.ts:34` → `SERVER_VERSION = '0.6.1'` | Reported verbatim as `serverInfo.version` on `initialize` (`server.ts:249`) and as `version` in `get_capabilities` (`tools.ts:1368`) | Every MCP client and agent is told the server is **Canvix 0.6.1** while the product is 0.36.4 — an agent-native product should report its real build | Import the package version through one constant (or read `process.env.npm_package_version`/a generated build constant) so `get_capabilities` matches `package.json` |
| `README.md` → "AI & Development Disclosure" paragraph | Cites "1,693 unit tests (127 files) and 39 end-to-end Playwright specs" as the CI gate | Framed as the historical gate of the v0.1–v0.23.2 era, so not wrong, but a reader comparing it to the roadmap's 2,027 / 145 / 40 will see a mismatch | Optional: add "(at the time)" or refresh the number at the next disclosure edit |
| `public/plugins/wordcloud/manifest.json` → `engines.canvix` | `">=0.13.4 <0.40.0"` | Not stale now — recorded so the next ceiling trip is expected at **v0.40.0** (the v0.22.0/v0.23.0 incident class) | None now; checklist item at v0.40.0 |
| `README.md` header nav → `[Self-hosting](#-self-hosting)` | No `## Self-hosting` heading exists; the section is "## ☁️ Deploy — Vercel, Netlify, Cloudflare Workers, or your own box" | Dead in-page anchor on the first screen | **Fixed in this sprint** (README is owned): the link now targets the Deploy heading's anchor |

---

## 2. Dependabot PRs #160–#169 — final-state triage

### 2.1 Final states (GitHub REST API, read 2026-12-31)

All ten were opened by `dependabot[bot]` on **2026-12-21 between 07:00:24Z and
07:05:51Z** (the configured weekly Monday 06:00 UTC window plus processing), base
`main`, label `dependencies`, head branches under `dependabot/npm_and_yarn/…`. All
are **closed**; nine were **merged**, one (#160) was **closed unmerged**. Not one is
open — the brief's "no longer open" is confirmed.

| PR | Change (abbreviated title) | Final state | `merged_at` / `closed_at` (UTC, 2026-12-22) | Files in the PR | Merge commit |
|---|---|---|---|---|---|
| #160 | dev-dependencies group — **110 updates** | **Closed, not merged** — Dependabot closed it itself with the comment *"Looks like these dependencies are updatable in another way, so this is no longer needed."* (superseded by the per-package PRs #161–#169 opened minutes later). The Cloudflare Workers preview build on the PR had reported status **Failed** (decoded from the `cloudflare-workers-and-pages[bot]` comment payload) | closed 03:04:20 | `package.json` (+15/−15), `package-lock.json` (+860/−835) — **no `bun.lock`** | — |
| #161 | `eslint-config-next` 16.5.1 → 16.5.3 (production-dependencies group) | Merged | merged 03:11:47 | `bun.lock` (+1/−1), `package-lock.json` (+8/−8), `package.json` (+1/−1) | `a289738` |
| #162 | `@babel/types` 7.29.18 → 7.29.20 | Merged | merged 02:49:55 | `package-lock.json` only (+13/−13) | `913d001` |
| #163 | `@babel/helper-module-imports` 7.29.7 → 7.29.17 | Merged | merged 02:50:01 | `package-lock.json` only (+7/−7) | `d1ea701` |
| #164 | `@floating-ui/dom` 1.8.0 → 1.8.1 | Merged | merged 02:50:06 | `package-lock.json` only (+14/−14) | `e75ba0d` |
| #165 | `@babel/generator` 7.29.17 → 7.29.21 | Merged | merged 02:50:11 | `package-lock.json` only (+22/−22) | `5af474a` |
| #166 | `@babel/core` 7.29.17 → 7.29.21 | Merged | merged 02:50:16 | `package-lock.json` only (+63/−63) | `b95af9a` |
| #167 | `@floating-ui/react-dom` 2.1.9 → 2.1.10 | Merged | merged 02:50:21 | `package-lock.json` only (+18/−18) | `2456907` |
| #168 | `eslint` 9.39.5 → **10.17.0** (major; reviewed alone per `dependabot.yml` `exclude-patterns`) | Merged | merged 03:03:50 | `bun.lock` (+1/−1), `package-lock.json` (+309/−471), `package.json` (+1/−1) | `033bfdd` |
| #169 | `@babel/helper-string-parser` 7.29.17 → 7.29.20 | Merged | merged 02:50:26 | `package-lock.json` only (+5/−5) | `b922a7f` |

Sources: `GET /repos/mir-ashiq/canvix/pulls/<n>`, `GET …/pulls/<n>/files`,
`GET …/issues/160/comments`, `GET …/issues/160/timeline` (closed and
`head_ref_deleted` events both by `dependabot[bot]`).

Note on volume: `dependabot.yml` sets `open-pull-requests-limit: 10` for the npm
ecosystem; exactly ten npm PRs were open that Monday. The grouped #160 plus nine
singles means the limit was saturated and the next weekly run would have been
throttled until some closed — which they were, within ~20 hours.

### 2.2 Lockfile-drift-gate implications

The repo ships **two lockfiles on purpose** (`scripts/check-lockfile-drift.py` header):
`package-lock.json` for npm-built artifacts (GitHub Actions, Docker, Vercel) and
`bun.lock` for the Cloudflare Workers build (`bun install --frozen-lockfile`). CI
runs the drift check as a pure-parse step (`ci.yml:58`, "Lockfile drift check (npm ↔
bun)"). It verifies three classes:

1. the `overrides` snapshot saved in `bun.lock` equals `package.json`'s `overrides`;
2. each override actually resolved inside `bun.lock`;
3. every **direct** dependency/devDependency of `package.json` resolves to the **same
   version** in `package-lock.json` and `bun.lock`.

Implications per PR class:

| Class | PRs | What the drift gate would see | Implication |
|---|---|---|---|
| Direct-dependency bump, `bun.lock` updated in the same PR | #161, #168 | Class 3 passes (both lockfiles move together) | Clean. This is the shape every direct-dep PR should have |
| Direct-dependency bumps **without** `bun.lock` | #160 (15 direct deps) | Class 3 would report a version drift for each bumped direct dep; and a Cloudflare `--frozen-lockfile` install would reject the changed `package.json` against the stale snapshot | Could not have merged green as-is; moot because Dependabot closed it in favour of the singles |
| **Transitive** bumps touching only `package-lock.json` | #162–#167, #169 (7 of 9 merges) | **Invisible to the gate.** Class 3 compares direct deps only; transitive versions are never compared across lockfiles, so CI passed while `bun.lock` kept the pre-bump transitive pins for the Cloudflare artifact | The npm-built images and the Bun-built Worker ran *different transitive versions* until `bun.lock` was regenerated — the exact artifact-divergence the gate was written to prevent, one level down |

Current state (verified today at v0.36.4, after later `bun.lock` regeneration — the
aligning commit is **UNVERIFIED**, find it with `git log -1 --format=%h -- bun.lock`):

| Package | `package-lock.json` | `bun.lock` |
|---|---|---|
| `@babel/types` | 7.29.20 | 7.29.20 |
| `@babel/core` | 7.29.21 | 7.29.21 |
| `@babel/generator` | 7.29.21 | 7.29.21 |
| `@babel/helper-module-imports` | 7.29.17 | 7.29.17 |
| `@babel/helper-string-parser` | 7.29.20 | 7.29.20 |
| `@floating-ui/dom` | 1.8.1 | 1.8.1 |
| `@floating-ui/react-dom` | 2.1.10 | 2.1.10 |
| `eslint-config-next` | 16.5.3 | 16.5.3 |
| `eslint` | 10.17.0 | 10.17.0 |

`python3 scripts/check-lockfile-drift.py` on the worktree → *"lockfiles consistent:
overrides snapshot, override resolutions, and cross-lockfile pins all match"* (exit 0).

### 2.3 Recommendations (for the lead; no changes made by this agent)

1. **Close the transitive blind spot in the gate.** Add a class 4 to
   `scripts/check-lockfile-drift.py`: for every package present in both lockfiles
   (npm `packages` keys ↔ bun `packages` keys), fail on version mismatch. If that is
   too strict in practice (Bun and npm can legitimately dedupe differently), start
   with a security-relevant allowlist (`minimatch`, `cross-spawn`, `glob`, `zod`,
   `sharp`, `terser`, `ws`, `effect`, `deepmerge-ts` — the packages with prior
   Dependabot alerts) and widen later.
2. **PR-level guard.** In `ci.yml`, after the drift step, warn (or fail) when a PR
   changes `package-lock.json` but not `bun.lock` — a cheap heuristic that would have
   flagged all seven transitive-only merges.
3. **Regenerate `bun.lock` in the same PR as any Dependabot merge** (delete + `bun
   install`, which imports npm's resolutions — the script's own advice), or add a
   follow-up chore commit per weekly batch, and say so in the PR body.
4. Leave `.github/dependabot.yml` as is for grouping; the weekly cadence is fine.
   Optionally add `bun` as a second `package-ecosystem` so Dependabot proposes
   `bun.lock` updates natively — evaluate first whether Bun ecosystem support would
   double the PR volume against the `open-pull-requests-limit: 10` budget.

### 2.4 Open PR #193 — noted, not touched

`#193 chore(deps): bump minimatch to 11.0.31 — fixes GHSA-p9q2-3w37-w9wr (Dependabot
alert #15)` — state **open**, author `mir-ashiq` (not Dependabot), head
`chore/dep15-minimatch`, base `main`, created `2026-12-31T05:10:57Z`, 3 files
(`bun.lock` +3/−4, `package-lock.json` +11/−11, `package.json` +1/−1 — the correct
three-lockfile shape). It addresses the **only open Dependabot alert** (#15: minimatch,
medium, `>= 11.0.0, < 11.0.25`, development scope, manifest `package-lock.json`,
CVE-2026-162207, created 2026-12-30). Both lockfiles currently pin root `minimatch`
at **11.0.18**; alerts #1–#14 are all `fixed`. This agent did not read, review,
comment on, or modify #193 beyond the metadata above.

---

## 3. Trade-dress and visual differentiation — evidence and proposals

### 3.1 What a reviewer sees (verified in the worktree)

The "reads as a Canva clone" observation (a Japanese review is cited in the sprint
brief; the review itself is **UNVERIFIED** by this agent) is not only a naming
coincidence — the editor chrome was built to Canva's measured specifications, and the
source comments say so. The comments are not user-visible, but the geometry and
colours they describe are:

| Element | Where | What the code/comment says | Differentiation reading |
|---|---|---|---|
| Editor top bar | `src/components/editor/TopBar.tsx:24` | "Canva-2026 editor topbar: **56px cyan→purple gradient**, white text, File/Resize/Editing left, Preview/Share right" | The signature Canva header gradient, reproduced as the product's own chrome — the single most recognisable "clone" cue |
| Left rail | `src/components/editor/LeftRail.tsx:11,16–26` | "Canva-2026 rail: … 72×72 tabs" — labels **Templates / Elements / Text / Brand / Uploads** / Photos / Videos / Audio / Tools / **Projects / Apps** | Six labels (Elements, Text, Brand, Uploads, Projects, Apps) match Canva's editor sidebar vocabulary in the same relative order, with Photos/Videos/Audio/Tools inserted between |
| Snapping guides / marquee | `src/components/editor/canvas/CanvasStage.tsx:41,1032,1095` | "canva-measured tokens"; "snapping guides — canva **#9954FF** 2px"; "marquee selection rect (canva: **#7630D7** border…)" | Interaction colours copied to the hex |
| Other surfaces | `rulers.tsx`, `tooltip.tsx`, `ShareDialog.tsx`, `VersionHistoryDialog.tsx`, `AnimatePanel.tsx`, `ResizeDialog.tsx`, `CollabOverlay.tsx`, `element-node.tsx` | All described as "canva-style" / "Canva Magic Resize dialog" | The parity was deliberate and systematic, so a reviewer reads the whole product the same way |
| Feature names | `TopBar.tsx:161,166`; README §Free forever | **Magic Layers**, **Magic Resize**, **Magic Write**, **Magic Edit** | "Magic Write", "Magic Edit" and "Magic Resize" are Canva feature names (Magic Studio); sharing them invites both user confusion and the clone reading |
| Logo | `public/canvix.svg` | Linear gradient **#00C4CC → #7D2AE8 → #FF5C8A**; README MIT badge colour `00C4CC` | `#00C4CC` is present on canva.com/brand (fetched 2026-12-31, 4 occurrences). `#7D2AE8` is widely associated with Canva's palette but was **not** confirmable from canva.com in this sandbox (**UNVERIFIED**) |
| Positioning copy | `README.md:9`, headings at v0.2.0 and v0.3.0 | "a community-built Canva alternative"; "**the Canva-accurate dark refresh**"; "**deep visual parity**" | Search engines index these headings; "Canva-accurate" is a self-description as a clone |
| First-run experience | — | No onboarding / tour / first-run component exists (a case-insensitive search for *onboarding*, *tour* and *first-run* over `src/components` and `src/app` returns nothing) | A Canva-literate user maps every panel to Canva and is never told what is different |
| Neutral base | `src/app/globals.css:54,88` | `--primary` is a neutral greyscale (`oklch(0.205 0 0)` light / `0.922 0 0` dark) | The brand gradient lives in the logo, landing (`text-brand-gradient`) and the editor top bar — so a top-bar change is low-blast-radius |

These are engineering observations about resemblance, not a legal conclusion. If
Canva ever makes contact, that is a question for counsel; the proposals below are
worth doing regardless because they also sharpen the product's own identity.

### 3.2 Proposals — UI chrome, copy, onboarding

Ordered by visible effect per unit of work. Each is independently shippable; none
changes a feature's behaviour.

**A. Chrome — own the top bar (1–2 days).** Replace the cyan→purple top-bar gradient
with a Canvix-specific treatment: the existing neutral `--primary` surface with the
brand tri-stop gradient reserved for a thin 2 px accent line (or the active-tab
underline). Keep 56 px height and layout. Update the two interaction colours
(`#9954FF` guides, `#7630D7` marquee) to values derived from the logo's third stop
(`#FF5C8A`) or the neutral scale so they no longer match Canva's hex. Acceptance:
a side-by-side screenshot no longer shares Canva's header; e2e `security-headers`-
style visual assertions unaffected (they test headers, not pixels).

**B. Logo — move off Canva's exact teal (0.5 day, maintainer decision).** Keep the
three-bar "stack" mark (it is distinctive) and shift the gradient's first stop away
from `#00C4CC` to a neighbouring teal/cyan the maintainer picks; regenerate the
README badge colour to match. Lowest-cost visible change; do it before any press or
grant outreach so screenshots are consistent.

**C. Vocabulary — rename the "Magic *" family and two rail labels (1 day + i18n).**
The product already has an umbrella brand, "Canvix AI" (the v0.29.5 consolidation into
one app with Chat/Generate/Write/Image/Theme tabs). Use it:

| Current | Proposed | Note |
|---|---|---|
| Magic Layers | **Canvix AI · Layers** | Keep "Magic Layers" as the search/alias string for one release |
| Magic Resize | **Canvix AI · Resize** | Same alias treatment; `ResizeDialog` title follows |
| Magic Write / Magic Edit | **Canvix AI · Write / Edit** | They already live inside the Canvix AI app |
| Rail: Brand | **Brand kits** | The data model is already `BrandKitRecord` |
| Rail: Apps | **Plugins** | The feature is called plugins everywhere (`docs/PLUGINS.md`) except the rail |
| Rail: Projects | **My designs** | The dashboard and API already say "designs" |

Keep Templates / Elements / Text / Uploads — those are generic category words and
changing them would hurt learnability for no differentiation gain.

**D. Agent identity in the editor (1 day).** Add a TopBar chip **"Agents (MCP)"** with
a state dot — *off* (no token) / *personal token active* / *operator rail* — that opens
Settings → API keys. Canva has no in-editor agent surface; making the MCP rail visible
turns the main differentiator into something a reviewer sees in the first ten seconds.

**E. Onboarding — a first-run, three-card panel (2 days).** Dismissible, no telemetry,
`localStorage` key `canvix:onboarding.v1`, respects `prefers-reduced-motion`. Cards:
(1) *Your keys, your server* — BYOK and self-hosting in two sentences with a link to
the AI provider setup; (2) *Agents welcome* — "any MCP client can drive this editor;
mint a personal token in Settings → API keys"; (3) *Export without lock-in* — editable
PPTX, true-vector SVG/PDF, WebCodecs video rendered in the browser. Show once after
the first design is created; never again unless the user clears the key. Copy lives in
the i18n catalogue so it localises with everything else. Acceptance: 6–8 strings, one
component, 2 unit tests (renders once, respects reduced motion) + 1 e2e (first visit
shows, dismiss persists).

**F. Positioning copy (0.5 day; README is owned, deferred to the lead's call).** Lead
the README's first paragraph with what Canvix *is* — "an MIT-licensed, self-hostable
design editor with a Model Context Protocol server" — and keep "Canva alternative" as
the secondary clause (it is the search term users arrive with, so it should stay). The
historical headings "Canva-accurate dark refresh" and "deep visual parity" could be
softened to "dark refresh" and "editor depth" in a docs pass; this sprint did **not**
change them (brief: preserve structure and tone).

**G. Empty states (0.5 day).** The dashboard's first-design empty state should mention
the agent path ("…or let your AI assistant create it through MCP") so the second
creation route is discoverable without reading the README.

### 3.3 Brand-collision verifications that feed the sibling memo

`docs/strategy-sprint-2026-12/BRAND-COLLISION-MEMO.md` §1.2 lists the three colliding
identifiers as `TO_VERIFY`. Today's read-only checks:

| Identifier | Verified 2026-12-31 | Still UNVERIFIED |
|---|---|---|
| `canvix.me` | HTTP redirect chain ends at **`https://canvix.io/edit/`** — same operator as canvix.io | — |
| `canvix.io` | Live; serves a Cloudflare challenge (HTTP 403 "Just a moment…") to non-browser clients | Content, pricing model ("freemium" per the brief), ownership, registrant |
| `com.canvix.app` | Google Play listing title **"Canvix: Offline BG & Converter"** (`play.google.com/store/apps/details?id=com.canvix.app`) | Developer identity, install base |
| HyCanvas (comparison target) | GitHub API: `hyscaler/HyCanvas`, license **AGPL-3.0**, 410 stars, homepage hycanvas.com | — |

---

## 4. Findings outside this agent's ownership — hand-off list

| # | Finding | File | Suggested action |
|---|---|---|---|
| 1 | Supported-versions table named 0.23.x as current | `SECURITY.md` | Was fixed by a concurrent agent during the sprint (now 0.36.x) — no action left |
| 2 | Release checklist's stale-version grep misses root markdown | `RELEASE-CHECKLIST.md` §1 | Add `SECURITY.md` to the grep |
| 3 | MCP `SERVER_VERSION = '0.6.1'` is reported to agents | `src/lib/mcp/tools.ts`, used in `server.ts` | Derive from `package.json` |
| 4 | Drift gate has no transitive parity check | `scripts/check-lockfile-drift.py` | §2.3 items 1–2 |
| 5 | README tool table said "21 tools" and omitted `add_chart` and `vision_ground`; `buildTools()` returns 23 | `README.md` | **Fixed in this sprint** (table now lists 23) |
| 6 | README nav `#-self-hosting` dead anchor | `README.md` | **Fixed in this sprint** |
| 7 | Brief assumption to correct: HyCanvas **does** ship an MCP server (`/mcp`, Bearer `hyk_…`), PPTX export (plus PowerPoint import) and BYOK with provider presets — per its README today. MCP, PPTX and BYOK are therefore *not* unique differentiators; the defensible deltas are the **MIT license, personal MCP tokens scoped to the owner's designs, the in-browser WebCodecs export pipeline, RTL, and a zero-dependency connector model** | Sprint positioning docs | Reflect in any pitch/README wording (the README table added today states this honestly) |

---

## 5. Changes made by this agent

| File | Change |
|---|---|
| `README.md` | Added "Canvix OSS (canvix.app) — which "Canvix" is this?" under *What is Canvix?* (disambiguation from canvix.io / canvix.me / com.canvix.app / Canva); added a private vulnerability-reporting pointer to `SECURITY.md` as the first bullet of *Security notes*; added "License in context — Canvix (MIT) vs HyCanvas (AGPL-3.0)" table under *License*; corrected the MCP tool table to 23 tools (`add_chart`, `vision_ground`); fixed the dead `Self-hosting` nav anchor |
| `docs/strategy-sprint-2026-12/REPO-HYGIENE-2026-12.md` | This document |
| `docs/strategy-sprint-2026-12/EXA-OSS-READINESS.md` | Optional Exa web-search provider pluggability spec |

Nothing else in the repository was modified. A scratch helper
(`/home/z/my-project/.agent6-scratch/`, outside the worktree) was used for JSON
pretty-printing and lockfile comparison and can be deleted.
