# Launch kit — posts to publish ONLY after the four-point gate is green (DRAFTS, NOT POSTED)

**Sprint:** strategy-2026-12 · **Baseline:** v0.36.4 (`eb11123`) · **Status:** DRAFT — the maintainer posts; agents never post anything anywhere.
**Audience of the drafts:** Show HN, r/selfhosted, r/opensource.
**Positioning rule for every text below:** lead with **engineering differentiators** — MIT vs AGPL-3.0, the agent-native MCP server with scoped `cvx_` tokens, the WebCodecs video export pipeline, editable PPTX, working RTL text, and the v0.36.4 coordinated-disclosure transparency. **Not** positioned as "free Canva". Canvix is an independent project; the README already states it is not affiliated with Canva — the posts carry one plain sentence to that effect and nothing more.

**Placeholder legend:** `TO_FILL` = value to supply · `TO_VERIFY` = fact to confirm on posting day · `TO_UPDATE` = re-read the live value on posting day · `TO_DECIDE` = maintainer's call.

---

## 0. The gate — do not post until all four are signed off

| # | Gate item | What "green" means | Signed off by / date |
|---|---|---|---|
| a | **AI failure-rate audit clean** | Audit published (window, sample, provider mix, method) with a defensible failure rate; Manifund correction posted or scheduled with the number. | ______________ |
| b | **WAU / D7 / D30 cohorts pulled** | Cohort tables exist and have been read by the maintainer; the posts do not cite them unless the maintainer chooses to (`TO_DECIDE`). | ______________ |
| c | **Workspace backup shipped** | Backup is in the release the posts link to, documented in `docs/BACKUP-AND-RESTORE.md`, and the posts' wording matches what actually shipped. | ______________ |
| d | **Brand-collision decision made** | Decision record completed in `BRAND-COLLISION-MEMO.md` §8. If the decision is **rename**, these drafts must be regenerated for the new name *before* posting. | ______________ |

**Pre-post checklist (every post, on the day):**

- [ ] All numbers in §5 re-pulled from GitHub / the live site / the repo and the `TO_UPDATE` cells replaced. No number goes out that was not read that day.
- [ ] Every link resolves: repo, `canvix.app`, advisories, `docs/DOCKER.md`, `SECURITY.md`, release URL for the version named.
- [ ] The version named in the post is the latest release (`TO_UPDATE`) and includes v0.36.4 or later.
- [ ] Maintainer disclosure sentence present ("I'm the maintainer").
- [ ] No "free Canva", no "Canva killer", no "better than X" — see §6 for the approved comparative wording.
- [ ] Re-read each community's rules on the day (§7) — they change.
- [ ] Do not post the three texts in the same hour; see §4 for cadence.
- [ ] Block 48 hours in the calendar to answer every comment. An unanswered launch thread is worse than no thread.

---

## 1. Show HN

### 1.1 Title (≤ 80 characters — pick one, `TO_DECIDE`)

1. `Show HN: Canvix – MIT-licensed, self-hostable design editor with an MCP server for AI agents`
2. `Show HN: Canvix – an open-source design editor (MIT) that AI agents drive over MCP`
3. `Show HN: Canvix – self-hosted design editor in Next.js with WebCodecs video export and editable PPTX`

### 1.2 Body (HN prefers short; the depth goes in the first comment, §1.3)

> I'm the maintainer of Canvix (`canvix.app`, repo: github.com/mir-ashiq/canvix). It's a browser-based design editor — posts, presentations, posters, video — built with Next.js 16, React 19, Konva, Prisma and PostgreSQL, MIT-licensed, self-hostable with Docker. The parts I think are interesting to this audience:
>
> - **An agent-native MCP server.** 21 tools (`generate_design`, `vision_ground`, page/element CRUD, export). Agents authenticate with scoped `cvx_` API keys that users mint themselves; the operator rail is a separate secret. Edits stream live into an open editor session over SSE, so you watch the agent work.
> - **A WebCodecs export pipeline.** A second video export engine using `VideoEncoder` (VP9, VP8 fallback) feeding a hand-rolled WebM muxer — no new dependencies. Frame pacing is deterministic (`frame/fps` timestamps, no wall clock), so slow rendering makes the export take longer, never drop or duplicate a frame. MediaRecorder remains the fallback and the path for designs with page audio.
> - **Editable PPTX export.** Native slides — text, shapes, images, lines, stickers, speaker notes as notes slides — with a raster fallback for charts/tables/embeds. Zero dependencies; verified through LibreOffice conversion.
> - **RTL and complex-script text** that works in the editor and across the export paths (one documented approximation: some PDF text cases rasterise).
> - **Bring-your-own-key AI.** Per-user provider keys, resolved before the instance's keys, write-only at rest, never sent to the browser. The editor enables exactly the AI features the user can actually run.
>
> **On security and transparency.** v0.36.4 is a coordinated-disclosure release: two critical reports on the same MCP auth flaw (GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r — @mdpsec, @dolhan) and an SVG export injection (GHSA-rwfv-fhhc-5r83 — @blissito), all fixed and credited. A case-variant `Authorization` scheme could fall through to the operator rail on affected builds; it's now a hard 401 and the operator rail requires a timing-safe secret match. Self-hosters on older builds should upgrade. Details in the release notes.
>
> Try it at canvix.app (no account needed to start) or self-host: `docker compose -f docker-compose.prebuilt.yml up -d` with a Postgres 17 — docs in `docs/DOCKER.md`. License MIT. The closest comparable project is AGPL-3.0; we chose MIT so people can build on it without a licence decision.
>
> I'd particularly like feedback on the MCP tool surface and the export pipelines — where they fall short for you is the roadmap. Happy to go deep on any of it.
>
> Canvix is an independent project, not affiliated with Canva.

### 1.3 Maintainer's first comment (depth for the people who click through)

> A few implementation notes for anyone evaluating it:
>
> **MCP auth model.** Three rails: anonymous (whatever the instance allows), a user API key (`cvx_…` with an `mcp` scope — the user's own designs, nothing else), and the operator rail (only when the bearer equals the configured `CANVIX_MCP_TOKEN`, compared in constant time). The v0.36.4 bug was that the scheme word (`Bearer`/`bearer`) was parsed inconsistently between two layers and a failed parse became "no key" rather than "bad key"; the fix was to parse in exactly one place and make an unparseable `cvx_` bearer a hard 401. Ten regression tests cover the exploit shape and the decision matrix.
>
> **SVG export.** Text was escaped; attribute values weren't. Rather than chase each interpolation, export now walks a deep copy of the document through one sanitizer that strips `"`, `<`, `>` from every string value except the keys that are neutralised downstream. Six regression tests include the reporter's payloads.
>
> **Video.** Both export engines share one render session, so pixels are identical. The WebCodecs engine seeks every visible video element to its exact per-frame position before drawing; the MediaRecorder engine plays in wall clock. Design notes are in the README's export section.
>
> **What's not there yet** — being upfront: the translated UI surface is still small (framework + a complete Korean locale). Workspace backup shipped in `TO_UPDATE` (version; gate c — confirm and link `docs/BACKUP-AND-RESTORE.md` on posting day). Numbers I'm comfortable stating on posting day: `TO_UPDATE` (tests, templates, MCP tools).

---

## 2. r/selfhosted

### 2.1 Title (`TO_DECIDE`)

- `Canvix – self-hosted, MIT-licensed design editor (Next.js + Postgres, multi-arch Docker image, AI via MCP)`
- `[Self-hosted] Canvix – browser design editor with an MCP server for agents; MIT; Docker image, BYOK for AI`

### 2.2 Body

> **What it is.** Canvix is a browser-based design editor (social posts, presentations, posters, video) that you run on your own box: Next.js 16, React 19, Konva, Prisma, PostgreSQL. MIT licence. I'm the maintainer.
>
> **Why it may be interesting here.** Everything lives in one Postgres database — designs, accounts, sessions, comments, version snapshots, templates, and uploaded media as `bytea`. No object storage, no Redis, no second state to back up: a `pg_dump` is the whole instance (there's a restore drill in `docs/BACKUP-AND-RESTORE.md`). Exports (PNG/JPG/WebP/SVG/PDF/PPTX/GIF/video) render in the browser. AI features use your own provider keys (per-user BYOK, keys stored write-only server-side) — or no keys at all, in which case the AI features simply don't appear.
>
> **Running it.**
> ```
> cp .env.docker.prebuilt.example .env      # set POSTGRES_PASSWORD
> docker compose -f docker-compose.prebuilt.yml up -d
> # → http://<host>:3000 ; health: GET /api/health
> ```
> - Image: `ghcr.io/mir-ashiq/canvix:latest` or a pinned `:v0.x.y` — multi-arch (amd64/arm64), SBOM + provenance attestations, cosign signatures. There's a no-build compose file and a build-from-source one.
> - Needs: Postgres 17 (bundled in compose) or bring your own — Supabase/Neon/RDS URLs work; migrations apply on boot; the template library syncs from code on boot.
> - Port 3000 (`CANVIX_PORT`); the app container is stateless, the DB volume is the only state. Media is capped at 32 MB/file by default.
> - Optional: `CANVIX_MCP_TOKEN` enables the operator rail for AI agents (users can mint their own scoped `cvx_` keys without it); provider keys for stock media; rate limits and SSE limits are configurable. Full list in `.env.example`.
> - Also deploys to Vercel/Node, Cloudflare Workers (OpenNext) and Netlify if you'd rather not run a box. A one-click VPS template exists on RepoCloud (`TO_VERIFY` link and that it points at the current release).
>
> **Security.** v0.36.4 is a coordinated-disclosure security release — two critical MCP auth-bypass reports and an SVG export injection, all fixed and credited (GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r, GHSA-rwfv-fhhc-5r83). If you run an older build, upgrade: `docker compose -f docker-compose.prebuilt.yml pull && docker compose -f docker-compose.prebuilt.yml up -d`. The advisories list affected versions. `SECURITY.md` has the reporting process.
>
> **Honest limits.** Single-node app (scale the DB, not the app — `TO_VERIFY` whether that's accurate for your setup before repeating it); the UI translations are early (English + Korean on a small surface); mobile editing is `TO_UPDATE` (status on posting day). Workspace-level backup/export is `TO_UPDATE` (status on posting day — say only what shipped).
>
> **Feedback wanted.** If you try it: what broke, what was confusing, and what would make you keep it running. Issue tracker: `TO_VERIFY` link. Canvix is an independent project, not affiliated with Canva.
>
> *License: MIT. Repo: github.com/mir-ashiq/canvix.*

---

## 3. r/opensource

### 3.1 Title (`TO_DECIDE`)

- `Canvix: an MIT-licensed design platform whose latest release is a credited, coordinated-disclosure security fix (v0.36.4)`
- `Canvix — MIT-licensed, self-hostable design editor with an MCP server for agents; a security release done in the open`

### 3.2 Body

> I'm the maintainer. I'd like to talk about Canvix less as a product and more as a project — the licence choice, the security process, and how it's funded — because those are the questions this community tends to ask first.
>
> **Licence: MIT, deliberately.** The closest comparable project in the space (HyCanvas) is AGPL-3.0. That's a legitimate choice; it just wasn't ours. We wanted anyone — a company, a hobbyist, a hosted competitor — to be able to build on the editor without a licence decision. The trade-off we accept: nothing in the licence stops someone from offering it as a service. Our answer to that is to be the best-run instance and the best-maintained codebase, not a clause.
>
> **Security in the open.** v0.36.4 shipped this month as a coordinated-disclosure release. Two researchers (@mdpsec, @dolhan) independently reported the same critical flaw: a case-variant `Authorization` scheme on the MCP endpoint could fall through to the operator rail on affected builds. A third (@blissito) reported an SVG export attribute injection. All three are credited on the advisories (GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r, GHSA-rwfv-fhhc-5r83), in the release notes, and in a public thank-you thread (#192). The fixes: one auth-scheme parser, hard 401 on unresolvable keys, operator rail only on a timing-safe secret match, and a single document-wide SVG export sanitizer. 16 regression tests. We published the advisories with the release, not after it.
>
> **Engineering that's a bit unusual for a web editor.** A WebCodecs video export engine with deterministic frame pacing and a dependency-free WebM muxer; editable PPTX export with no libraries; RTL/complex-script text layout shared across the canvas, SVG, PDF and video renderers; a sandboxed plugin system with plugin-owned canvas renderers; an MCP server with 21 tools and scoped API keys so agents act with a user's permissions, not the operator's. Every feature lands with unit tests, an e2e spec and documentation.
>
> **AI disclosure.** Parts of the codebase were written with AI assistance and are reviewed and tested like anything else; the README has a section on it. AI features are provider-agnostic and bring-your-own-key by default.
>
> **Funding.** Solo-maintained. GitHub Sponsors, a FOSS United grant application, a pending NLnet application, and a small crowdfunding raise (`TO_UPDATE` amount raised — currently $0 of the goal, which is a fine thing to say out loud). The plan is open-core: the MIT editor stays complete and free; managed hosting, usage-based AI credits, API access and enterprise support pay for maintenance. No feature paywalls.
>
> **Where help is wanted.** Translations (the i18n framework is in; one complete locale so far), export-parity testing across browsers, and self-hosting reports. `CONTRIBUTING.md` and `GOVERNANCE.md` are in the repo.
>
> Repo: github.com/mir-ashiq/canvix · Site: canvix.app · Licence: MIT. Canvix is an independent project, not affiliated with Canva.

---

## 4. Cadence and mechanics

| When | Where | Notes |
|---|---|---|
| Day 1 (weekday; morning in the maintainer's target audience's timezone — `TO_DECIDE` which) | Show HN | Submit from the maintainer's own long-standing account (`TO_VERIFY` account age/karma — brand-new accounts get flagged). Post §1.3 as the first comment within a minute of submitting. |
| Day 2 or 3 | r/selfhosted | Not the same text as HN; §2.2 is already written differently. Set flair; put the licence in the post. |
| Day 4 or 5 | r/opensource | §3.2. Avoid posting during a major news cycle (`TO_VERIFY` on the day). |
| Any time after | Link the threads from the repo's README? **No** — README edits are out of scope for this sprint and "as seen on HN" badges age badly. (`TO_DECIDE`.) | — |

- Reddit's self-promotion guideline (roughly: no more than 1 in 10 of your submissions should be your own content) applies to the maintainer's account history — `TO_VERIFY` the account's recent mix before posting.
- Do not ask anyone to upvote, do not coordinate votes in any chat, do not post the thread link in Discord/Telegram with "please upvote". Both sites detect it and the penalty lands on the project.
- Do not delete a thread that is going badly. Answer, thank, and move on.
- Track outcomes in §5.2 for the retrospective — the sprint's research notes (`research/ADOPTION-EVIDENCE-METHODOLOGY.md`) are the right home for the raw numbers.

---

## 5. Numbers — every one re-pulled on posting day

### 5.1 Facts the drafts may state (with their source of truth)

| Fact | Value in drafts | Source of truth on the day |
|---|---|---|
| Latest version | `TO_UPDATE` (v0.36.4 at sprint time) | GitHub releases |
| Advisories / reporters | GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r (critical; @mdpsec, @dolhan); GHSA-rwfv-fhhc-5r83 (medium; @blissito) | The advisories themselves |
| MCP tools | 21 | README "Tool surface" |
| Regression tests in v0.36.4 | 16 (10 MCP + 6 SVG) | CHANGELOG |
| Unit tests / files | `TO_UPDATE` (2,027 / 145 at v0.36.4) | CI run |
| Templates / fonts / icons | `TO_UPDATE` (366 / 369 / 562+ at v0.36.4) | README / catalogues |
| Locales | en + ko (`TO_UPDATE` if more landed) | `src/lib/i18n/index.ts` |
| Image tags, SBOM/provenance/cosign | as stated in `docs/DOCKER.md` | `docs/DOCKER.md` + registry |
| Postgres 17, port 3000, 32 MB media cap | as in compose / env examples | repo |
| Licence | MIT | `LICENSE` |
| HyCanvas licence | AGPL-3.0 (the "closest comparable" framing) | `TO_VERIFY` the competitor's current licence and category before posting |

### 5.2 Facts that are `TO_VERIFY` and deliberately absent from the drafts until confirmed

GitHub stars · forks · contributors · release count · Docker pulls · npm downloads · registered users · designs created · API requests · WAU/D7/D30 (gate b — maintainer decides whether any of it is public) · RepoCloud template URL and version · PikaPods request URL · instance resource footprint (RAM/CPU) · "scales by scaling the DB" claim · status of mobile editing · status of workspace backup (gate c) · status of managed hosting / credits / API tiers.

If the maintainer wants a stat line in the HN first comment, add exactly one line of the form
"On posting day: `TO_UPDATE` stars, `TO_UPDATE` contributors, `TO_UPDATE` releases" — read from GitHub that morning.

---

## 6. Approved and forbidden comparative wording

**Approved (factual, checkable):**
- "The closest comparable project, HyCanvas, is AGPL-3.0; Canvix is MIT." (`TO_VERIFY` licence on the day.)
- "Agents act with a user's scoped key, not the operator's."
- "Exports render in the browser; the server never needs to render a design."
- "Coordinated disclosure with the researchers credited on the advisories."

**Forbidden (in every text and every comment):**
- "Free Canva", "Canva killer", "Canva clone", "open-source Canva" — in titles, bodies or replies. (If a commenter calls it that, reply with the differentiators and the independence line; do not repeat the framing.)
- "Better/faster/more features than X" without a number and a method.
- "No telemetry" — `TO_VERIFY` first (no third-party analytics library was found in `src/` at v0.36.4, but confirm the production deployment and any hosting-provider analytics before saying it publicly).
- "Zero dependencies" for anything other than the specific modules the README says have zero new dependencies (WebM muxer, PPTX exporter).
- Any adoption metric that was not read from its source that day.

---

## 7. Rules to re-read on the day (summary only — the live rules win)

- **Hacker News:** Show HN is for things people can try; the submitter should have built it and be present to discuss; no vote solicitation, no marketing-speak titles, no "we're hiring" piggybacking. Titles are edited by moderators — keep the `Show HN: Name – description` shape.
- **r/selfhosted:** flair required; licence and basic deployment info expected; no referral/affiliate links; disclose affiliation; surveys/market research need mod approval (this is not research — do not frame it as a survey).
- **r/opensource:** self-promotion follows Reddit's ~10% guideline; no link shorteners; keep the discussion about the project, not the commercial services.

---

## 8. Comment answer bank (short, factual, reusable)

**"How is this different from HyCanvas?"**
> Licence and focus. HyCanvas is AGPL-3.0 and aims at a suite of modes; Canvix is MIT and is a design editor with an agent surface (MCP, 21 tools), a WebCodecs export pipeline, editable PPTX and RTL text. Both are self-hostable. (`TO_VERIFY` the HyCanvas description before using.)

**"Why not contribute to an existing project instead?"**
> Some of us did weigh it. The MIT licence and the agent-native surface were the two things we wanted from day one and did not want to negotiate into an AGPL codebase. Clean-room, nothing copied.

**"Is it really free? What's the catch?"**
> The editor is MIT and complete. The plan is open-core: managed hosting, usage-based AI credits, API access and enterprise support. No feature is paywalled; AI features default to your own keys.

**"Is it safe after v0.36.4?"**
> The advisories list the affected versions and the fixes. The fix parses the auth scheme in one place, makes an invalid `cvx_` bearer a hard 401, and grants the operator rail only on a timing-safe secret match; ten regression tests cover it. Upgrade if you're behind.

**"Canva clone?"**
> It's an independent project — not affiliated with Canva. What we'd point to instead: MCP for agents, WebCodecs video export, editable PPTX, RTL text, MIT licence.

**"AGPL vs MIT — why should I care?"**
> If you want to build a product on the editor, MIT means no obligation to release your code; AGPL means network use triggers source disclosure. Both are legitimate; it depends on what you're doing.

**"Self-hosting requirements?"**
> Postgres 17 and a container host; multi-arch image on GHCR; port 3000; everything (including media) in the database, so `pg_dump` backs up the instance.

**"Roadmap?"**
> `ROADMAP.md` in the repo. Immediate items we've committed to publicly: the AI failure-rate audit and workspace backup (`TO_UPDATE` to match reality on the day).
