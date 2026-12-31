# Brand-collision memo — "Canvix" vs canvix.io / canvix.me / com.canvix.app

**Sprint:** strategy-2026-12 · **Baseline:** v0.36.4 (`eb11123`) · **Status:** DRAFT for a human decision
**Owner of the decision:** the maintainer (Ashiq Hussain Mir) — this memo frames the decision, it does not make it.
**Decision needed by:** before any broad launch promotion (launch gate item **d** — "brand-collision decision made").
**Placeholder legend:** `TO_VERIFY` = a fact someone must confirm · `TO_FILL` = a value someone must supply · `TO_DECIDE` = the human call.

> Nothing in this document is legal advice. If the checklist in §3 turns up a registered mark or a live
> same-category product, the next step is a trademark professional, not a longer memo.

---

## 0. TL;DR — what is being decided, and why now

Three other identifiers containing "Canvix" have been flagged: **canvix.io**, **canvix.me** and
**com.canvix.app**. Canvix (this project) lives at **canvix.app** and **github.com/mir-ashiq/canvix**.

The decision is binary in shape but not in cost:

| Option | One-line shape | What it buys | What it costs |
|---|---|---|---|
| **A. Disambiguate in place** | Keep the name; make *which* Canvix unambiguous everywhere (domain, descriptor, structured data, handles, trademark if clear). | Zero continuity loss: repo, stars, advisories, listings, `cvx_` keys, env vars and docs all stay valid. | Ongoing SEO/brand dilution if a colliding party is active and in the same category; residual trademark risk. |
| **B. Rename** | New project name + domain; 301s and GitHub redirect. | A clean SERP, a name that can be registered, no shared identity. | A long list of technical and community touchpoints (§5), momentum loss at exactly the wrong moment, and a *new* clearance exercise for the new name. |

**This memo's recommendation is a framework, not a pick (§6).** The short version: the answer hinges on two
verified facts that nobody has written down yet — *is any colliding party a live, same-category product?* and
*who used the name first?* Everything else is secondary.

One fact that is **already** verified and must not be confused with a collision: Canvix itself uses the
reserved reverse-domain namespace **`com.canvix.*`** for its first-party plugin IDs (for example
`com.canvix.wordcloud` — `src/lib/plugins/firstparty.ts`, `docs/PLUGINS.md`). So a reverse-domain string that
contains "canvix" is not, on its own, evidence of a third party. **`com.canvix.app` specifically** has to be
looked up (`TO_VERIFY` — see §2 row 3) before it is treated as a collision.

---

## 1. What we know today (verified) vs what we must find out

### 1.1 Verified in the repository at v0.36.4

| Asset | Value | Evidence |
|---|---|---|
| Primary domain | `canvix.app` (live, serves the app, `/api/health`, `funding.json`, `.well-known/funding-manifest-urls`) | `docs/FUNDING-VALIDATION.md` §4/§8, `README.md` |
| Repository | `github.com/mir-ashiq/canvix` | `package.json`, `funding.json` |
| Package name | `canvix` (npm publish status: `TO_VERIFY` — the repo's `package.json` is `"private": false`, but whether a package is actually published under that name was not checked) | `package.json` |
| License / legal line | MIT © 2026 Ashiq Hussain Mir; README states Canvix is *not affiliated with, endorsed by, or connected to Canva* | `LICENSE`, `README.md` |
| Docker image | `ghcr.io/mir-ashiq/canvix:<tag>` (multi-arch) | `docs/DOCKER.md` |
| Plugin ID namespace | `com.canvix.*` (reserved, first-party) | `src/lib/plugins/firstparty.ts` |
| Trademarks held by the project | `TO_VERIFY` — the repo carries no record of a filing; assume **none** until confirmed | — |
| First public use of the name | `TO_FILL` — derive from the first release tag / first commit date and the v0.1.0 changelog entry | `CHANGELOG.md` |

### 1.2 The three flagged identifiers — nothing below is verified yet

| # | Identifier | What it is | Owner / operator | Category | Live? | Geography | Trademark | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | `canvix.io` | `TO_VERIFY` (website? redirect? parked?) | `TO_VERIFY` (RDAP registrant, where not redacted) | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | Check Wayback history and certificate transparency (`crt.sh`) for subdomains and timeline. |
| 2 | `canvix.me` | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | Same method as row 1. |
| 3 | `com.canvix.app` | `TO_VERIFY` — reverse-domain application identifier (mobile app bundle ID, desktop app ID, or similar) **or** something else entirely | `TO_VERIFY` (App Store / Play Store developer listing) | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | `TO_VERIFY` | **Not the same as our `com.canvix.*` plugin namespace.** If this is a published mobile app called "Canvix", rows 1–3 may be the same party. |

**Why these three fields matter most:** *category* (same-class goods/services → real conflict risk) and
*first use* (seniority decides who has the stronger claim in most jurisdictions). Everything else
(domain authority, likes, backlinks) affects SEO, not legality.

### 1.3 Our own name footprint — what a rename would have to touch

Verified by grep at v0.36.4 (counts are approximate greps, exact lists `TO_VERIFY` before any rename):

| Touchpoint | Where | Rename cost / note |
|---|---|---|
| GitHub repository URL | `github.com/mir-ashiq/canvix` | GitHub redirects a renamed repo (stars, forks, issues, PRs, releases survive). **GHSA advisories reference the old URL** — the redirect covers humans, not every crawler. |
| npm package name | `package.json` `"name": "canvix"` | Trivial if unpublished; a deprecation notice + new package if published (`TO_VERIFY`). |
| **API key prefix** `cvx_` | `src/lib/auth/api-key.ts` (`API_KEY_PREFIX = 'cvx_'`), 8 source files | **Do not rename casually.** Keys are persisted by hash on every self-hoster's database; a changed prefix invalidates every minted `cvx_…` key. Keep `cvx_` as a legacy-stable string, or accept a dual-prefix window. |
| **Environment variable prefix** `CANVIX_*` | ~27 distinct identifiers across `src/`, `scripts/`, `docs/`, env examples | Every self-hoster's `.env` and every hosting template (RepoCloud, PikaPods request, compose files) depends on these. Keep the names; at most alias. |
| Browser storage key | `canvix:locale` (`src/lib/i18n/index.ts`) | Silent preference loss per user if renamed without migration. |
| Docker image | `ghcr.io/mir-ashiq/canvix:*` | New package name; old tags keep pulling but never update — must publish a "moved" note. |
| Plugin IDs | `com.canvix.wordcloud` and the reserved `com.canvix.*` namespace (`src/lib/plugins/firstparty.ts`, `docs/PLUGINS.md`) | Installed plugin records reference the ID; renaming breaks installs unless aliased. |
| Funding identity | `funding.json` (`webpageUrl: https://canvix.app`), `public/funding.json`, `.well-known/funding-manifest-urls` (six URL forms), FOSS United directory entry, Manifund listing | Each listing is keyed to the project name and domain; all need coordinated edits. |
| Directory listings | AlternativeTo, LibHunt, SaaSHub, opensource.builders, RepoCloud template, PikaPods request | Every one must be re-filed or re-pointed. |
| Documentation | `README.md` (~85 KB), `docs/*.md`, `SECURITY.md`, `GOVERNANCE.md`, `AGENTS.md` | Mechanical, large, reviewable. |
| Email / social / package registry handles | `TO_VERIFY` (which handles exist under "canvix") | — |

The point of this table is not to argue against a rename. It is to make the **price** explicit so the
decision in §6 can weigh it honestly: the technical side is a few days; the *identity* side (listings,
grants, advisories, citations) is the expensive part and compounds with every week of growth under the old name.

---

## 2. Why the collision matters (ranked by how much it should influence the decision)

1. **Trademark exposure (legal, potentially existential).** If a colliding party offers design/photo software
   or SaaS (nice classes 9 and 42) and has senior use or a registration, continuing to expand under the
   same name increases exposure — including *reverse confusion* if they outgrow us. `TO_VERIFY` everything
   in §3.2 before weighing this further.
2. **Navigational search dilution (SEO, measurable).** A user who types "canvix" should land on
   `canvix.app`. If `canvix.io` / `canvix.me` are live sites, the branded SERP splits, and click-through on
   our result falls. Current branded-query volume and our share: `TO_VERIFY` (§3.1).
3. **Entity confusion in AI assistants (growing channel).** LLM answers and agent tools resolve names to
   entities; two "Canvix" products make the assistant's answer a coin flip. Mitigable with structured data
   and a clear official-domains statement (§4, option A) regardless of the final decision.
4. **Security communication clarity.** Our advisories, upgrade notes and "official domain" statements are
   part of the security posture now that v0.36.4 exists. A second "Canvix" that users might visit makes
   phishing and mirror confusion easier. Cheap to mitigate: publish the list of official domains.
5. **Support and billing misrouting** (if the colliding party sells anything). Low probability, low cost to
   mitigate with the same official-domains statement.
6. **App-store discoverability** (only if `com.canvix.app` is a published app called "Canvix"). `TO_VERIFY`.

---

## 3. Evidence-gathering checklist (do this before deciding; nothing here is legal work)

### 3.1 SEO checklist

- [ ] Branded queries: pull Search Console data for `canvix`, `canvix app`, `canvix design`, `canvix github` (clicks, impressions, CTR, last 90 days). Search Console access and property status: `TO_VERIFY`.
- [ ] Manual SERP check (incognito, desktop + mobile, target countries `TO_FILL`): who ranks for "canvix"? Record positions for `canvix.app`, `canvix.io`, `canvix.me`, GitHub, and any app-store result. Repeat from at least one non-home country.
- [ ] Domain metrics for the colliding domains (authority/rating, backlinks, estimated traffic): `TO_VERIFY` with whichever tool the maintainer trusts — record tool + date.
- [ ] Is anyone bidding on "canvix" in search ads? `TO_VERIFY`.
- [ ] Wayback Machine history for `canvix.io` and `canvix.me`: first capture, what the site was, is it still changing. `TO_VERIFY`.
- [ ] Certificate transparency (`crt.sh`): subdomains and issuance timeline for both domains — a cheap signal of how active they are. `TO_VERIFY`.
- [ ] Our own technical SEO baseline on `canvix.app`: `SoftwareApplication` + `Organization` JSON-LD present? `title`/`description` consistent? GitHub social preview set? `TO_VERIFY`.
- [ ] Entity presence: Wikidata item, Crunchbase, GitHub topics, AlternativeTo/LibHunt/SaaSHub entries — which exist and which name they canonicalise to. `TO_VERIFY`.

### 3.2 Trademark checklist

- [ ] Search "CANVIX" (and close variants) in **USPTO** (TESM), **EUIPO** (eSearch), **WIPO Global Brand Database**, **UKIPO**, and the maintainer's home registry — `funding.json` describes the maintainer as based in India, so **IP India**'s public search is the first stop (`TO_VERIFY` that this is still the right jurisdiction set). Record: mark, owner, classes 9/42 status (live/dead), filing and priority dates. `TO_VERIFY`.
- [ ] Establish **our** first-use date: first commit, first public release, first public post (`TO_FILL` from git history / release tags / CHANGELOG v0.1.0 entry). Keep evidence (tag URLs, dated posts).
- [ ] Establish **their** first-use date from the registries and the Wayback captures above. `TO_VERIFY`.
- [ ] Note "Canva" proximity: a mark examiner or Canva's counsel may or may not see "Canvix" as confusingly similar to "Canva" for design software. `TO_VERIFY` with counsel if the search in bullet 1 is clean and a filing is being considered — this risk exists for the *current* name and is relevant to option B as well.

### 3.3 Domain checklist

- [ ] RDAP/WHOIS for `canvix.io`, `canvix.me`: registrar, creation date, expiry, registrant country (where visible), nameservers. `TO_VERIFY`.
- [ ] DNS/MX: are they serving mail, a website, or nothing? `TO_VERIFY`.
- [ ] For-sale status and asking price for both (`TO_VERIFY`) — a defensive acquisition is a third path nobody has priced yet (§4, option C).
- [ ] Our own defensive registrations: which of `canvix.com/.io/.org/.dev/.net/.so/.xyz` and common typos are registered, by whom, at what price (`TO_VERIFY`). If acquisition is on the table, budget: `TO_FILL`.
- [ ] `canvix.app` registration: expiry, auto-renew, registrar lock, 2FA on the registrar account — the single most important asset; confirm it is locked. `TO_VERIFY`.
- [ ] Social handles under "canvix" / "canvixapp" (X, Bluesky, Mastodon, LinkedIn, YouTube, Product Hunt, Discord, npm, Docker Hub, PyPI-not-applicable): which exist and which are ours. `TO_VERIFY`.

**Time estimate for the whole checklist:** `TO_FILL` (half a day to two days depending on registry access). It should be done **before** the launch gate is cleared, because the answer changes the launch copy itself (which domain to emphasise, whether to file, whether to print the name on anything durable).

---

## 4. The options

### Option A — Disambiguate in place (keep "Canvix")

**What it is.** The name stays. Every surface states *which* Canvix this is and where the official home is.

**Tactics (in order of value per hour):**

1. A one-line canonical descriptor used everywhere: **"Canvix — the open-source, MIT-licensed design editor · canvix.app"** (`TO_DECIDE` wording). Put it in the GitHub repo description, the homepage `<title>`, README first line, social bios, every directory listing.
2. **Official-domains statement** in `SECURITY.md` and on the site footer: `canvix.app` and `github.com/mir-ashiq/canvix` are the only official homes; anything else is unaffiliated. This doubles as the anti-phishing control from §2.4.
3. Structured data on `canvix.app`: `SoftwareApplication` (name, `applicationCategory: DesignApplication`, `license: MIT`, `url`, `downloadUrl`/repo) and `Organization`/`Person` with `sameAs` listing the GitHub repo and the official socials. Helps search engines and LLM entities bind the name to the right URL.
4. Claim the free handles and the GitHub social preview; keep the names consistent.
5. File a trademark **if and only if** §3.2 comes back clean (cost and jurisdictions `TO_FILL`; a professional search first). Filing converts "we were here first" into an enforceable position.
6. Monitor: a quarterly re-run of §3.1 (SERP) and §3.2 (new filings) until the project is the dominant meaning of the word.

**Trade-offs.**

| Pro | Con |
|---|---|
| Zero continuity cost — every touchpoint in §1.3 stays valid. | SERP stays split for as long as the other sites are live; LLM-entity confusion only *reduces*, it does not vanish. |
| Keeps the identity that the security advisories, grant applications (FOSS United, NLnet pending) and the Manifund listing already carry. | Trademark risk is only *managed* (by senior use and possibly a filing), not removed. |
| Reversible — a rename stays available later. | Every month under a contested name adds backlinks and citations that a later rename must carry. |

### Option B — Rename

**What it is.** A new name, a new domain, 301s from `canvix.app`, a GitHub repository rename (redirects stars/forks/issues), and a coordinated update of every listing in §1.3.

**Preconditions.** (1) The new name passes the §3.2/§3.3 checklist *cleanly* — otherwise the exercise repeats; (2) `cvx_` and `CANVIX_*` are explicitly kept as stable legacy strings (or aliased) so no self-hosters' keys and env files break; (3) the plugin namespace `com.canvix.*` is either kept as a legacy ID or aliased.

**Trade-offs.**

| Pro | Con |
|---|---|
| Clean SERP and a registerable name, if the collision is real and same-category. | The §1.3 touchpoints — several days of engineering plus a long tail of listing edits. |
| Removes the shared-identity problem permanently. | Momentum: stars, citations, grant files and advisories all point at the old name during the exact window the launch is meant to build recognition. |
| — | The new name inherits the "Canva similarity" question if it stays in the same family of names. |
| — | Must be done *before* the launch posts go out, or the launch itself markets a name that is about to die. |

### Option C — Acquire the collision (a third path, price-dependent)

If §3.3 shows `canvix.io` and/or `canvix.me` are for sale at a modest price (`TO_VERIFY`), buying them and
301-redirecting to `canvix.app` removes the SEO half of the problem for a one-time cost and makes option A
much stronger. It does **nothing** for a registered trademark held by someone else, and nothing for an app
on the stores. Budget ceiling: `TO_DECIDE`.

### Option D — Hybrid qualifier

Keep "Canvix" as the project and repository name, but market under a qualified name ("Canvix Studio",
"Canvix OSS", …) — `TO_DECIDE` if either A or B feels wrong. In practice this splits SEO across two
phrases and tends to produce the weakest of both; it is listed for completeness and is **not** recommended
as a first move.

---

## 5. Decision criteria (to be scored by the maintainer)

Score each 1–5 for each option, weight 1–3, then compare. `TO_FILL`.

| # | Criterion | Weight | A. Disambiguate | B. Rename | Notes |
|---|---|---|---|---|---|
| 1 | Legal risk after the action (lower = better) | | | | Depends on §3.2. |
| 2 | SEO: time to a clean branded SERP | | | | A: never if they stay live (unless C); B: ~3–6 months (`TO_VERIFY` typical) |
| 3 | Engineering cost (lower = better) | | | | §1.3 |
| 4 | Community continuity (stars, forks, citations, advisories) | | | | |
| 5 | Grant/funding continuity (FOSS United, NLnet pending, Manifund) | | | | |
| 6 | Launch timing impact | | | | B must precede launch |
| 7 | Reversibility | | | | A → B stays possible; B → A is a second rename |
| 8 | Cash cost (filings, domains) | | | | `TO_FILL` |

---

## 6. Recommendation framework (how to decide — not what to decide)

Answer these in order. The first "stop" wins.

1. **Is any colliding party a live product in design / photo / creative software or SaaS (classes 9/42)?**
   - **No** (parked domains, unrelated business, dormant app) → the collision is an SEO nuisance, not a legal one. **Option A**, optionally strengthened by **C** if a domain is cheap. File a trademark if §3.2 is clean. Revisit yearly.
   - **Yes** → go to 2.

2. **Who has senior use, and is their mark registered?**
   - **They predate us and are registered (or clearly senior and active)** → the legal exposure is real. Get counsel; the realistic paths are a **coexistence/geographic or category limit** (if they agree) or **Option B** before the launch amplifies the name. Budget and sequence per §4-B preconditions.
   - **We predate them, or they are unregistered and dormant** → we are the likely senior user. **Option A**, plus **file** (if clear) to lock the position, plus the official-domains statement. Document our first-use evidence now.
   - **Unclear** → treat as "they predate us" until proven otherwise; do the filings search before launch.

3. **Can the rename be scheduled without compounding?** If step 2 points to B, every week of delay adds
   listings, backlinks and citations under the old name. If B is chosen, it must be **before** the launch kit
   is posted (`LAUNCH-KIT-POST-GREEN.md`), and the kit's copy must be regenerated for the new name.

4. **Regardless of A/B:** take the no-regret actions in §7 **now** — they cost under a day, they are
   correct under every option, and they are the only part of this memo that should happen before the
   checklist is complete.

---

## 7. No-regret actions (valid under A, B and C — do these first)

- [ ] Publish the **official-domains statement** (`canvix.app`, `github.com/mir-ashiq/canvix`) in `SECURITY.md` and the site footer. *(Owner: maintainer; agents do not edit these files in this sprint.)*
- [ ] Lock down `canvix.app`: registrar lock, auto-renew, 2FA. `TO_VERIFY`.
- [ ] Record **first-use evidence**: first release tag URL + date, first public post URL + date — stored in `docs/` (`TO_FILL`).
- [ ] Adopt the canonical descriptor line on GitHub, README first line, homepage `<title>` (`TO_DECIDE` wording).
- [ ] Add `SoftwareApplication` + `Organization` JSON-LD to `canvix.app` (`TO_VERIFY` whether already present).
- [ ] Run §3.1–3.3 and fill §1.2 and §5.
- [ ] Claim free handles under the chosen descriptor (do **not** buy ads on "canvix" until the decision is made).

---

## 8. Decision record (to be completed by the maintainer)

```
Decision:            [ ] A — disambiguate in place   [ ] B — rename to: ________   [ ] C — acquire domain(s) + A   [ ] D — hybrid
Decided by:          ________________   Date: ________
Key evidence:        (reference the §1.2 rows and §3 findings that drove it)
Trigger to revisit:  e.g. "new same-category registrant", "SERP share for 'canvix' < __%", "____"
Follow-ups owned:    filing / domain purchase / listing edits / launch-kit copy update — who, when
```

---

## Appendix A — Verified sources used

- `README.md` (license line, non-affiliation with Canva, repo identity), `LICENSE` (MIT), `package.json` (name, v0.36.4)
- `CHANGELOG.md` v0.36.4 entry (advisories GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r, GHSA-rwfv-fhhc-5r83; reporters)
- `src/lib/auth/api-key.ts` (`API_KEY_PREFIX = 'cvx_'`), `src/lib/i18n/index.ts` (`canvix:locale`), `src/lib/plugins/firstparty.ts` (`com.canvix.*`)
- `docs/DOCKER.md` (image path), `docs/FUNDING-VALIDATION.md` (live `canvix.app` checks), `funding.json`
- Lead-supplied verified context for this sprint (directory state, launch gate, differentiators)

## Appendix B — Explicitly **not** verified in this memo

Everything marked `TO_VERIFY` above; in particular the ownership, category, liveness and trademark status of
`canvix.io`, `canvix.me` and `com.canvix.app`, our own trademark/filing status, branded-search volumes,
domain metrics and prices, and the maintainer's home jurisdiction for registry searches (`TO_FILL`).
