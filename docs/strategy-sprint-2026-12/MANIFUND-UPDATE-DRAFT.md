# Manifund update — public draft (NOT POSTED)

**Sprint:** strategy-2026-12 · **Baseline:** v0.36.4 (`eb11123`) · **Status:** DRAFT — maintainer reviews, fills the placeholders, and posts. Agents never post.
**Target:** the Canvix project update on Manifund (listing dated **26 Nov 2026**, showing **$0 of $5,000** funded — `TO_UPDATE` at publish time).
**Purpose of this update:** (1) correct a stale, unverified figure that is currently public, (2) report the v0.36.4 security response honestly, (3) show i18n progress, (4) explain the open-core model without contradicting the project's "free forever" promise.

**Placeholder legend:** `TO_FILL` = value to supply · `TO_VERIFY` = fact to confirm before publishing · `TO_UPDATE` = value that must be re-read on the day of posting.

---

## 0. Maintainer notes (not part of the public text)

### 0.1 The correction, in one paragraph

The 26 Nov listing publicly cites **"~80% AI-call failure"**. That figure is **stale and was never backed by a
published audit** — it must not stay on the page as if it described today's build. The replacement number
comes from the **AI failure-rate audit** (launch gate item **a**). Until that audit lands, the honest public
statement is: *the old figure is withdrawn, the audited figure will be published with its methodology.*
Do **not** substitute a guess, a "much lower now" or an anecdote.

### 0.2 Two ways to publish — maintainer's choice (`TO_DECIDE`)

| Path | When | What the correction section says |
|---|---|---|
| **Now, before the audit** | The stale number is doing harm today (it is the first thing a donor reads). | Withdraw the figure; state the audit is running and give the date it will be published (`TO_FILL`). |
| **With the audit** | The audit is days away. | Withdraw the figure **and** publish the audited number with window / sample / provider mix (§1.1 template). |

Either way the text in §1.1 is the same up to the bracketed audited paragraph — delete the paragraph that does not apply.

### 0.3 Numbers in this draft and where they come from

| Number / claim | Status | Source |
|---|---|---|
| $0 of $5,000 funded | `TO_UPDATE` | Manifund listing snapshot (26 Nov 2026) |
| Listing date 26 Nov 2026 | verified (sprint context) | lead |
| ~80% AI-call failure | **withdrawn — do not repeat as a current figure** | the listing itself |
| Audited AI failure rate | `TO_FILL` | AI failure-rate audit (gate a) |
| GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r (critical), GHSA-rwfv-fhhc-5r83 (medium); reporters @mdpsec, @dolhan, @blissito; thank-you discussion #192 | verified | `CHANGELOG.md` v0.36.4; sprint context |
| 16 new regression tests in v0.36.4 (10 MCP + 6 SVG); test wall at release: 2,027 unit tests / 145 files | verified in `CHANGELOG.md` at v0.36.4 — `TO_UPDATE` if a later release ships before posting | `CHANGELOG.md` |
| i18n: framework shipped; locales `en` + `ko`; Korean dictionary complete on the current app-shell surface (22/22 strings, 0 missing) | verified — `node scripts/i18n-check.mjs` on the v0.36.4 worktree | `src/lib/i18n/`, `docs/I18N.md` |
| Templates 366, MCP tools 21, Next.js 16 / React 19 / Konva / Prisma / PostgreSQL | verified in repo — `TO_UPDATE` on posting day | `README.md`, `package.json` |
| Stars / forks / users / designs / requests | `TO_VERIFY` — `funding.json` carries **dated, self-reported** Nov-2026 figures; do not reuse without re-pulling | `funding.json` |
| What the $5,000 funds (budget lines) | `TO_FILL` — must match the live Manifund page | Manifund listing |

### 0.4 Consistency guard (read before posting)

- The README promises: *"Every feature in Canvix is free, and it stays free. Forever. There is no Pro tier, no
  subscription, no trial countdown, no watermark ransom."* The open-core section (§1.5) is written to be
  **compatible with that sentence**: the paid items are *services around the editor* (hosting, AI credits,
  API, support), never editor features. If the maintainer intends anything else, the README must change
  first — and that is outside this draft's scope.
- Any change to the Manifund page's goal amount or budget must be mirrored in `funding.json` / README if
  they reference it (`TO_VERIFY` — currently they reference FOSS United and NLnet, not Manifund).

---

## 1. Public update text (paste-ready after filling placeholders)

**Title:** Canvix update — December 2026: a security release, a correction, and what "open-core" will mean here
*(publish date: `TO_FILL`)*

### 1.1 First, a correction

> The previous update on this page cited an AI-call failure rate of roughly 80%. **We are withdrawing that
> figure.** It came from an early, informal observation, it was never produced by a documented audit, and it
> does not describe the current build. We should not have published it without the methodology behind it, and
> we are sorry for the confusion it caused.
>
> *[Path A — publish before the audit]* We are running a proper failure-rate audit now — fixed window, every
> provider in the chain, request-level logs, with the method published alongside the number. It will be
> posted here by **`TO_FILL` (date)**.
>
> *[Path B — publish with the audit]* The audit is complete. Over **`TO_FILL` (window)**, across
> **`TO_FILL` (N)** AI requests (`TO_FILL`: provider mix, anonymised), the failure
> rate was **`TO_FILL` (x%)**; the breakdown by failure type (provider 4xx/5xx, timeouts, content refusals,
> malformed output) and the method are in **`TO_FILL` (link to the audit write-up)**. We will re-run it
> quarterly and publish each run.
>
> Where the numbers come from: **`TO_FILL` (which instance(s), window, provider mix, how user content was
> excluded)**.
>
> Why it matters to you as a backer: this project's credibility rests on publishing numbers it can defend.
> That standard applies to the good ones too.

### 1.2 v0.36.4 — a coordinated-disclosure security release

> In December we shipped **v0.36.4**, a security release handled through coordinated disclosure with three
> independent researchers, all credited on the advisories:
>
> - **GHSA-mv4r-x877-x57f** (critical) — reported by **@mdpsec**
> - **GHSA-2265-3m6c-5p2r** (critical) — reported by **@dolhan**
> - **GHSA-rwfv-fhhc-5r83** (medium) — reported by **@blissito**
>
> The two critical reports described the same flaw from two directions: the MCP endpoint (the interface AI
> agents use to drive the editor) parsed the `Authorization` header's scheme case-insensitively in one layer
> and case-sensitively in another. A request with a lowercase `bearer` and an arbitrary `cvx_` value could
> therefore fall through to the **operator** rail — the unscoped trust level — on an affected build. An
> anonymous caller with no account and no key could, on such a build, read, edit and delete designs that were
> not theirs and spend the operator's AI provider keys. The medium report was an attribute-breakout injection
> in SVG export: unescaped attribute values could close an attribute and inject markup into the exported file.
>
> What we changed: the auth scheme is now parsed in exactly one place; a `cvx_` bearer that does not resolve
> to a real key is a hard **401** — never a silent fall-through; the operator rail is granted **only** when the
> presented token matches the configured operator secret, using a timing-safe comparison. SVG export now goes
> through a single document-wide sanitizer at one choke point, with 6 regression tests including the
> reporter's payloads; the MCP fix carries 10 regression tests, including the exploit shape end to end.
>
> **If you self-host: upgrade** (`git pull` + redeploy, or pull the new image — `ghcr.io/mir-ashiq/canvix:latest`).
> The advisories list the affected versions. We also published a public thank-you to the reporters
> (discussion #192) and the release notes carry the acknowledgments.
>
> We are telling you about this because it is the kind of project you are backing: one that ships a fix with
> the reporters' names on it, not a quiet patch.

### 1.3 Internationalisation — the foundation is in

> Canvix's interface can now be translated. The framework is deliberately small and dependency-free: the
> English string in the code is the key, missing translations fall back to English (so a new feature never
> breaks a translated build), and the language is a user preference that does not touch URLs or saved designs.
>
> The first locale, **Korean (`ko`)**, is complete on the current app-shell surface — 22 of 22 strings, zero
> missing, as measured by the project's own `npm run i18n:check` on the v0.36.4 tree. We want to be honest about the
> size: the translated surface
> is still small, and the next step is widening the surface (editor, dashboard, export dialogs) and adding
> the next locales (`TO_FILL` — which ones, and whether a native-speaker reviewer has signed up). If you want
> Canvix in your language, the contributing guide for translations is `docs/I18N.md` — it is a single file
> per surface.

### 1.4 Where the funding stands

> As of this update: **`TO_UPDATE` ($ raised) of `TO_UPDATE` ($ goal)**. Nothing about this update changes
> what the raise is for — **`TO_FILL` (one sentence: the budget lines exactly as the Manifund page lists
> them)**. The security work above was not billed to any grant or to this raise; it was maintenance, and it
> is the sort of work that keeps a tool you can self-host trustworthy.

### 1.5 The business model, stated plainly: open-core

> People reasonably ask how a solo-maintained, MIT-licensed project survives. Here is the plan, so you can
> hold us to it:
>
> - **The editor is free and open source, permanently.** MIT licence, self-hostable with Docker, every
>   feature included, no watermarks, no account required to try it. Nothing in the paid items below gates an
>   editor feature — that is the promise the README makes and it is not changing.
> - **Managed cloud hosting.** We run Canvix for people who do not want to run Postgres. Same code, same
>   exports, your data in a workspace we operate and back up (`TO_VERIFY` — workspace backup is a launch-gate
>   item; do not describe it as shipped until it is).
> - **Usage-based AI credits.** The editor's AI features run against your own keys by default (bring-your-own-key,
>   per user, keys never leave the server). If you would rather not manage providers, you can buy credits and
>   we route the calls — priced per use, with the model and provider visible to you. (`TO_FILL` — pricing
>   when it exists; if it does not exist yet, say "when we launch it".)
> - **API access.** Scoped `cvx_` API keys and the MCP server are part of the open-source product. Paid API
>   access means higher-rate managed access with a support expectation — not a different API.
> - **Enterprise support.** Priority fixes, deployment help, security questionnaires, invoicing.
> - **Sponsorships and grants.** GitHub Sponsors, programme funding (FOSS United application; NLnet pending)
>   and raises like this one fund the work that has no customer: correctness, accessibility, translations,
>   security response.
>
> The short version: **the software is the commons; the services are the business.** A self-hoster with their
> own database and their own keys gets the whole product for the price of a VPS, and that is by design.

### 1.6 What is next

> Before we ask for broader attention, we are holding ourselves to a short list: finish and publish the AI
> failure-rate audit; ship workspace backup; and settle a naming question we have been open about internally
> (`TO_DECIDE` — whether to mention the brand-collision review publicly; if not, delete this clause).
> `TO_FILL` (one or two concrete roadmap items from `ROADMAP.md` that a backer would care about).
>
> Thank you for reading this far — and especially to @mdpsec, @dolhan and @blissito.
>
> — Ashiq Hussain Mir, maintainer

---

## 2. Pre-post checklist (maintainer)

- [ ] Pick Path A or B (§0.2); delete the unused paragraph in §1.1.
- [ ] `TO_FILL` every placeholder; `TO_UPDATE` the funding totals from the live page on the day.
- [ ] `TO_VERIFY` the GHSA IDs and reporter handles against the advisories (copy-paste, do not retype).
- [ ] `TO_VERIFY` the version/upgrade line (`ghcr.io/mir-ashiq/canvix:latest` is the documented alias in `docs/DOCKER.md`).
- [ ] `TO_VERIFY` no sentence promises a paid feature that is not live (hosting, credits, API tiers, backup) — use "when we launch it" where true.
- [ ] `TO_VERIFY` the README "free forever" paragraph still reads consistently with §1.5.
- [ ] Confirm the Manifund page has an "update" mechanism and whether it notifies existing backers (`TO_VERIFY`); if the page has no update facility, publish the same text as a project post and link it from the page (`TO_DECIDE`).
- [ ] Re-read once as a donor who only skimmed the previous update: is the correction the first thing visible?

---

## 3. What this draft deliberately does not do

- Does not give a new failure-rate number before the audit exists (gate a).
- Does not reuse the dated self-reported adoption figures from `funding.json` (Nov 2026) — re-pull first.
- Does not describe workspace backup as shipped (gate c).
- Does not describe usage-based credits, managed hosting tiers or enterprise support as live if they are not.
- Does not disclose cohort/retention internals (gate b) — those are for the maintainer's decision, not this update.
