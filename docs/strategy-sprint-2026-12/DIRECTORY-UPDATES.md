# Directory updates — copy, actions and the Exa OSS follow-up (DRAFTS, NOT POSTED)

**Sprint:** strategy-2026-12 · **Baseline:** v0.36.4 (`eb11123`) · **Status:** DRAFT — a human maintainer posts/edits every listing. Agents never post, comment, vote or "claim" anything.
**Scope:** PikaPods (request posts/1310) · AlternativeTo · opensource.builders · RepoCloud · LibHunt / SaaSHub · Exa OSS follow-up (11–12 Jan 2027).

**Placeholder legend:** `TO_FILL` = value to supply · `TO_VERIFY` = fact to confirm before using · `TO_UPDATE` = re-read the live value on the day of the edit.

**Positioning rule (same as the launch kit):** every description leads with the engineering differentiators — MIT vs AGPL-3.0, agent-native MCP server with scoped `cvx_` keys, WebCodecs video export, editable PPTX, working RTL text, v0.36.4 coordinated-disclosure transparency — and never with "free Canva". Directories *file* projects under "alternatives to X"; that is their taxonomy, not our copy.

---

## 0. Directory state (as handed to this sprint) and what each needs

| Directory | State (verified context) | What is wrong or missing | Action in this doc |
|---|---|---|---|
| RepoCloud | One-click VPS template **added 31 Dec 2026** | Template description `TO_VERIFY`; version pinned `TO_VERIFY`; nothing announces the security release | §4 — description copy + verification list |
| PikaPods | Feature request **posts/1310**: 1 vote, 0 comments | No maintainer comment with the deployment contract; too few votes to be picked up | §1 — maintainer comment draft + vote-ethics note |
| AlternativeTo | Listed; **2 likes** | Description `TO_VERIFY` (likely pre-v0.36.4); no "what's new" note | §2 — short/long description + update comment |
| opensource.builders | Snapshot **stale** | Crawled data (stars, release, description) out of date | §3 — refresh request + the data to confirm |
| LibHunt / SaaSHub | Compare pages primarily **vs HyCanvas** | Comparison rows `TO_VERIFY`; our description may be outdated | §5 — listing copy + factual comparison table |
| Exa OSS (not a directory) | Follow-up due **11–12 Jan 2027** | Contacts, pool terms, and the "if accepted" rules need a written checklist | §6 |

**Deployment contract every hosting directory needs (verified in repo at v0.36.4):**

| Item | Value |
|---|---|
| Image | `ghcr.io/mir-ashiq/canvix:latest` or pinned `:v0.x.y` — multi-arch amd64/arm64, SBOM + provenance attestations, cosign signatures (`docs/DOCKER.md`) |
| Port | Container listens on `PORT` (default **3000**), binds `0.0.0.0`; `EXPOSE 3000` (`Dockerfile`, `docker-entrypoint.sh`) |
| Health | `GET /api/health` → `{"ok":true,…}` — used by the image's own `HEALTHCHECK`; `/api/health` is the documented liveness check |
| Database | **PostgreSQL 17** (bundled in compose) or any external Postgres via `DATABASE_URL` (Supabase / Neon / RDS URLs work; TLS/pooler flags auto-applied) — migrations run on boot |
| Required env | `DATABASE_URL` **or** `POSTGRES_PASSWORD` (when the bundled `db` service is used) |
| Optional env | `CANVIX_MCP_TOKEN` (operator rail for agents), `CANVIX_PORT` (host port mapping in compose), provider keys for stock media/AI (`PEXELS_API_KEY`, `PIXABAY_API_KEY`, `FREESOUND_API_KEY`, `ZAI_*`), `CANVIX_RATE_LIMITS`, `CANVIX_SSE_MAX_PER_IP`, `CANVIX_ADMIN_USERS`, `CANVIX_LOG`, `CANVIX_ERROR_WEBHOOK_URL`, `CANVIX_TEMPLATE_SYNC`, `CANVIX_PLUGINS` — full list in `.env.example` |
| Storage | **No app volume** — all state (designs, accounts, media as `bytea`, templates) is in Postgres; the only volume is the DB data directory. Media cap 32 MB/file by default (`CANVIX_MAX_MEDIA_MB`) |
| Backup | `pg_dump` of the single database = the whole instance (`docs/BACKUP-AND-RESTORE.md`) |
| Resource footprint | `TO_VERIFY` — minimum RAM/CPU on a small VPS has not been measured in this sprint; do not state a number until it has been |

---

## 1. PikaPods — feature request posts/1310

**State:** 1 vote, 0 comments (`TO_UPDATE` on the day). **Owner of the action:** maintainer (account `TO_FILL`).

### 1.1 Maintainer comment (post once; do not bump)

> Hi — I'm the maintainer of Canvix. Thanks for requesting it. Here is the deployment contract in case it helps the PikaPods team evaluate it; happy to test a template on a private pod before it goes public.
>
> - **Image:** `ghcr.io/mir-ashiq/canvix:latest` (multi-arch amd64/arm64; release tags are immutable, `latest` tracks the newest non-prerelease). SBOM + provenance attestations and cosign signatures are published for every release.
> - **Port:** the container listens on `PORT` (default `3000`) on `0.0.0.0`. **Health:** `GET /api/health` returns `{"ok":true, …}` once migrations have applied and the template sync has finished — the image's own healthcheck uses it.
> - **Database:** needs PostgreSQL (17 is what we ship in compose; any managed Postgres works). Two ways to do it: (a) a bundled Postgres container with `POSTGRES_PASSWORD` and a data volume — the compose files in the repo (`docker-compose.prebuilt.yml`) are exactly this; or (b) no bundled DB and a user-supplied `DATABASE_URL` (Neon / Supabase free tiers work; TLS and pooler flags are handled automatically). Migrations run on boot, idempotently.
> - **Storage:** none for the app — every bit of state, including uploaded media, lives in Postgres, so the only persistent volume is the database's. A `pg_dump` is a full backup.
> - **Optional env:** `CANVIX_MCP_TOKEN` (enables the operator rail for AI agents — users can also mint their own scoped `cvx_` keys without it), stock/AI provider keys, rate-limit knobs. Full list: `.env.example` in the repo.
> - **Boot time:** first boot applies migrations and syncs the bundled template library (`TO_VERIFY` typical duration on a small instance before stating it).
> - **Security note:** please start from v0.36.4 or later — it is a coordinated-disclosure security release (advisories GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r, GHSA-rwfv-fhhc-5r83). Repo: github.com/mir-ashiq/canvix · Site: canvix.app · Licence: MIT.

### 1.2 Vote ethics

- Share the request link **once** in the project's own channels (README/Discussions — `TO_DECIDE`), framed as "if you would use this on PikaPods, a vote helps them gauge demand".
- Do not ask people to create accounts to vote, do not offer anything for votes, do not post the link in unrelated threads. Both are the fastest way to get the request (and the project) flagged.
- One comment is enough. If PikaPods asks a follow-up, answer it; do not "any update?" bump.

### 1.3 If PikaPods builds a template

Verify before it is announced: version pinned (`:v0.36.4` or later at the time — `TO_UPDATE`), health check wired to `/api/health`, DB volume persisted, `POSTGRES_PASSWORD` generated not defaulted, upgrade path = pull + restart (migrations on boot). Then add it to `docs/DOCKER.md`'s hosting section (`TO_DECIDE` — README/DOCKER edits are outside this sprint's ownership).

---

## 2. AlternativeTo

**State:** listed, 2 likes (`TO_UPDATE`). **Owner:** maintainer edits the listing (account `TO_FILL`); AlternativeTo's editors review changes (`TO_VERIFY` the current edit flow).

### 2.1 Short description (for the listing header; keep under the field limit — `TO_VERIFY` the limit)

> Self-hostable, MIT-licensed browser design editor (Next.js 16 / React 19) with an MCP server for AI agents, WebCodecs video export, editable PPTX export, RTL text and bring-your-own-key AI. Docker image or managed cloud.

### 2.2 Long description

> Canvix is an open-source graphic design platform that runs in the browser and on your own server. It is built with Next.js 16, React 19, Konva, Prisma and PostgreSQL, and is MIT-licensed — you can self-host it, fork it, or build a product on it.
>
> What sets it apart technically:
> - **Agent-native MCP server** — 21 tools that let AI agents create, edit and export designs through scoped `cvx_` API keys; edits stream live into an open editor session. Agents act with a user's permissions, never the operator's.
> - **WebCodecs video export** — a second export engine (`VideoEncoder`, VP9/VP8) with a dependency-free WebM muxer and deterministic frame pacing: slow rendering makes an export take longer, never drop a frame. MediaRecorder remains the fallback and the path for designs with page audio.
> - **Editable PPTX export** — native slides (text, shapes, images, lines, stickers, speaker notes), no libraries; verified through LibreOffice.
> - **RTL and complex-script text** in the editor and across the export paths.
> - **Bring-your-own-key AI** — per-user provider keys, write-only at rest, never sent to the browser; the editor only shows the AI features you can actually run.
> - **Exports in the browser** — PNG, JPG, WebP, SVG, vector PDF, PPTX, GIF, video.
>
> Self-hosting: one multi-arch Docker image (`ghcr.io/mir-ashiq/canvix`) plus PostgreSQL 17, or bring your own database. All state lives in Postgres, so a `pg_dump` is a full backup. A managed cloud is available at canvix.app.
>
> Security is handled in the open: v0.36.4 is a coordinated-disclosure release with the three researchers credited on the advisories (GHSA-mv4r-x877-x57f, GHSA-2265-3m6c-5p2r, GHSA-rwfv-fhhc-5r83).
>
> Canvix is an independent project, not affiliated with Canva.

### 2.3 Listing fields to check / update

| Field | Value | Status |
|---|---|---|
| Name | Canvix | — |
| Website | `https://canvix.app` | `TO_VERIFY` on the listing |
| Repository | `https://github.com/mir-ashiq/canvix` | `TO_VERIFY` on the listing (AlternativeTo links "Open Source" entries to the repo) |
| License | Open Source (MIT) | `TO_VERIFY` |
| Pricing | Free | `TO_VERIFY` (the editor is free; paid services are optional) |
| Platforms | Web; also Self-hosted / Docker if the taxonomy allows | `TO_VERIFY` the allowed platform tags |
| Tags | Graphic Design, design editor, presentations, self-hosted, MCP, AI agents, open source | `TO_DECIDE` |
| "Alternative to" | whatever the directory filed it under — leave as filed | — |

### 2.4 "What's new" comment on the listing (optional, once)

> Maintainer note: the listing text has been refreshed for v0.36.4 (security release — see the advisories on GitHub) and now describes the MCP server, the WebCodecs export pipeline, editable PPTX and RTL text. If you use Canvix, a review here helps other people find it — only if you have genuinely used it.

**Ethics:** no incentives for reviews or likes, no coordinated "like this" campaigns, no reviews from accounts that do not use the product. AlternativeTo moderates for this and a removal costs more than two likes.

---

## 3. opensource.builders

**State:** snapshot stale (`TO_VERIFY` which fields: stars, latest release, description, last-commit date). **Mechanism:** `TO_VERIFY` how the site refreshes — re-crawl request form, GitHub issue, or email (`TO_FILL` the exact route before acting).

### 3.1 Refresh request message

> Hi — requesting a refresh of the Canvix entry (`https://opensource.builders/…` — `TO_FILL` the exact entry URL). The snapshot is out of date. Current data, all from the repository at v0.36.4:
>
> - Name: Canvix · Website: https://canvix.app · Repo: https://github.com/mir-ashiq/canvix · License: MIT
> - Latest release: `TO_UPDATE` (v0.36.4 at the time of writing — 2026-12 security release)
> - Description (one line): Self-hostable, MIT-licensed browser design editor with an MCP server for AI agents, WebCodecs video export, editable PPTX export and RTL text.
> - Category: `TO_VERIFY` the site's category list (design tools / graphic design / image editor — pick the one it already uses)
> - Tech: Next.js 16, React 19, Konva, Prisma, PostgreSQL; Docker image `ghcr.io/mir-ashiq/canvix`
>
> Thanks!

### 3.2 Data to confirm on the refreshed page

Stars / forks / latest release / last commit (re-crawled) · license parsed as MIT · website not pointing at the repo · description not the old "Canva alternative" one-liner (`TO_VERIFY` what it currently shows).

---

## 4. RepoCloud — one-click VPS template (added 31 Dec 2026)

**State:** template live (`TO_VERIFY` the public template URL). **Owner:** maintainer edits the template metadata in the RepoCloud dashboard (`TO_FILL` account).

### 4.1 Template description (paste-ready)

> **Canvix** — a self-hostable, MIT-licensed browser design editor (social posts, presentations, posters, video) built with Next.js 16, React 19, Konva, Prisma and PostgreSQL.
>
> Why this one: an **agent-native MCP server** (21 tools, scoped `cvx_` API keys — agents act with a user's permissions, never the operator's), a **WebCodecs video export** pipeline with deterministic frame pacing, **editable PPTX export**, working **RTL text**, and **bring-your-own-key AI** (per-user provider keys, stored write-only server-side). Exports render in the browser: PNG, JPG, WebP, SVG, vector PDF, PPTX, GIF, video.
>
> **This template:** deploys the official multi-arch image (`ghcr.io/mir-ashiq/canvix`) with PostgreSQL 17. Migrations apply on boot; the template library syncs automatically. All state — designs, accounts, media — lives in the database, so a database dump is a complete backup. Health check: `/api/health`.
>
> **After deploy:** open `http://<your-vps>:3000`, create an account, start designing. Optional: set `CANVIX_MCP_TOKEN` to enable the operator rail for AI agents, add stock/AI provider keys under Admin. Docs: `docs/DOCKER.md` in the repository.
>
> Ships v0.36.4 or later — a coordinated-disclosure security release with the reporters credited on the advisories. Repo: github.com/mir-ashiq/canvix · Site: canvix.app · Licence: MIT.

### 4.2 Verification list before announcing the template anywhere

- [ ] The template's image tag is **`:v0.36.4` or later** (or `:latest`, with the note that it tracks releases) — `TO_VERIFY`.
- [ ] Health check hits `/api/health`, not TCP 3000 alone (the app is only "up" after migrations).
- [ ] `POSTGRES_PASSWORD` is generated per deployment; DB data volume persists across redeploys.
- [ ] Env passthrough for `CANVIX_MCP_TOKEN`, provider keys, rate-limit knobs — `TO_VERIFY` which the template exposes.
- [ ] Upgrade path documented for users: redeploy with a newer tag / pull + restart.
- [ ] "Last verified" date on the template page matches the version above.
- [ ] The template is listed from the maintainer's own account, so future updates do not depend on a third party.

---

## 5. LibHunt and SaaSHub

**State:** compare pages primarily vs HyCanvas (`TO_VERIFY` the current page content). **Owner:** maintainer (SaaSHub vendor claim `TO_FILL`; LibHunt edits via their suggest-changes route `TO_VERIFY`).

### 5.1 Listing description (both sites; adapt to the field length)

> Canvix is an MIT-licensed, self-hostable browser design editor (Next.js 16, React 19, Konva, Prisma, PostgreSQL) with an agent-native MCP server (21 tools, scoped `cvx_` keys), a WebCodecs video export pipeline, editable PPTX export, RTL text, and bring-your-own-key AI. Multi-arch Docker image; managed cloud at canvix.app. Latest release v0.36.4 is a credited, coordinated-disclosure security release.

### 5.2 Comparison copy — "Canvix vs HyCanvas" (every HyCanvas cell is `TO_VERIFY` before publishing)

| Dimension | Canvix | HyCanvas | Note |
|---|---|---|---|
| Licence | MIT (`LICENSE`) | AGPL-3.0 (`TO_VERIFY` current licence and whether a CLA applies) | State the licences; let the reader decide |
| AI agent surface | MCP server, 21 tools, scoped user keys, live SSE into editor sessions | `TO_VERIFY` (the Nov 2026 competitive analysis recorded an MCP presence for some competitors; confirm HyCanvas specifically) | No "no/yes" claims without checking |
| Video export engine | WebCodecs (`VideoEncoder` VP9/VP8 + WebM muxer) with MediaRecorder fallback | `TO_VERIFY` | |
| PPTX export | Native editable slides, speaker notes, zero dependencies | `TO_VERIFY` | |
| RTL / complex scripts | Editor + export paths (documented raster approximation for some PDF text) | `TO_VERIFY` | |
| AI keys | Per-user BYOK, user-first resolution, write-only storage | `TO_VERIFY` | |
| Self-hosting | Docker image (multi-arch, signed), compose files, Postgres only | `TO_VERIFY` | |
| Hosting templates | RepoCloud one-click (`TO_VERIFY` link); PikaPods requested | `TO_VERIFY` | |

**Rules for these pages:** facts only, each HyCanvas cell read from HyCanvas's own repository/docs on the day, no adjectives about the competitor, no star-count races in the text (the sites display those themselves and they go stale).

---

## 6. Exa OSS programme — follow-up checklist for 11–12 January 2027

**Context (sprint-verified):** contacts **Halle Hanna** and **Brian Turcotte** (`TO_FILL` roles, emails, who owns the application); pool **$200K cash + $1M API credits** (`TO_VERIFY` against the programme page — amounts, split, deadlines). Current application status: `TO_FILL`.

### 6.1 Before 11 January

- [ ] Re-read the programme page: eligibility (individual vs org), what the cash may fund, credit expiry, reporting obligations. `TO_VERIFY`
- [ ] Application status and the last communication with Halle / Brian (date, channel, what was promised). `TO_FILL`
- [ ] One-page metrics sheet with **only** re-pulled numbers: repo stars/forks/contributors, latest release, live-site `TO_DECIDE` (whether to share user counts), directory presence (RepoCloud, AlternativeTo, PikaPods request), funding state (Manifund, FOSS United application, NLnet pending). Every number dated.
- [ ] The AI failure-rate audit result (gate a) — Exa will reasonably ask about AI reliability if the proposal involves search-augmented agents.
- [ ] A one-paragraph answer to "what would Canvix use Exa for?" that is **true today**: there is **no web-search capability in the product at v0.36.4** (verified: no web-search tool or provider exists in `src/`; the "web-search" strings in the code refer to stock-media search sections). So the honest framing is conditional: *"if we ship agent web research, Exa would be our preferred provider — optional, configurable, never required."* `TO_DECIDE` whether to propose building it.

### 6.2 The conversation (11–12 January)

- [ ] Confirm: pool terms, credit mechanics, whether acceptance requires Exa to be the default provider, whether sponsorship disclosure is expected, and the timeline.
- [ ] State the project's constraints up front: MIT licence, provider-independence is a design principle (BYOK everywhere), self-hosters must never need an Exa account.
- [ ] If they ask for adoption numbers, give the dated sheet — not the Nov-2026 `funding.json` self-reports.

### 6.3 If accepted — the two commitments, and how to honour them without compromising the project

**Commitment 1 — README sponsor mention.**

- Follow the existing pattern in the README `### 💜 Sponsors` block: logo asset under `.github/assets/` (`TO_FILL` — use Exa's official brand asset, unmodified, as the Neon comment in the README does), `<img alt="Sponsored by Exa">`, link to the programme page.
- Add one line under the README's **"AI & Development Disclosure"** section: "Exa supports Canvix through its OSS programme (cash and API credits); Exa has no editorial role and no exclusivity."
- Keep the "free forever" paragraph intact — sponsorship never unlocks features.
- *(README and `.github/assets` edits are outside this agent's ownership; this is the maintainer's action.)*

**Commitment 2 — prefer Exa as the default web-search provider, only where applicable, always optional and provider-independent, never hardcoded.**

| Rule | How it is implemented (design notes for whichever milestone adds web search) |
|---|---|
| Only where applicable | Applies **only** if a web-search capability ships (e.g., an MCP `web_search` tool or an agent research loop). Nothing changes for the editor, exports, or any existing AI slot. |
| Provider abstraction | A `WebSearchProvider` interface with `exa` as one implementation and `none` always available; the agent/tools layer depends on the interface, not on Exa (`TO_DECIDE` names). |
| Default, not required | Default is Exa **only when** `EXA_API_KEY` is configured; with no key the capability is hidden exactly like the stock-media pattern ("no stock key set → sections stay hidden"). |
| Configurable | `CANVIX_WEB_SEARCH_PROVIDER=exa\|none\|…` and a base-URL override (`TO_DECIDE` name — mirror the existing `CANVIX_ICONIFY_API_URL` override pattern) so self-hosters can point at a proxy or a compatible endpoint. |
| Never hardcoded | No Exa endpoint or key outside configuration; unit test asserts (a) no network call when provider is `none`, (b) a missing key hides the tool, (c) the base URL override is honoured, (d) the MCP tool catalogue does not advertise search when disabled. |
| Operator and user control | Admin-console kill switch (same as other AI/third-party features) and the BYOK rule: a user's own provider settings win over the instance default wherever a per-user equivalent exists (`TO_DECIDE` whether web search is per-user configurable at all). |
| Honesty in docs | `docs/` page states the default, the reason (sponsorship), how to switch it off, and that the project works fully without it. |
| BYOK privacy rule | Search queries are user content: logged under the same credential-free telemetry rules as other AI calls (`src/lib/agent/loop.ts` pattern), never sent anywhere else. |

**If the programme requires exclusivity or a non-optional default:** decline that clause (or the grant). Provider-independence is one of the project's stated differentiators; a sponsor that forbids it costs more than $200K in trust.

### 6.4 If not accepted, or no reply

- Thank them; ask for the reason in one sentence; keep the door open for the next cycle (`TO_FILL` cycle dates).
- No reply by **13 January 2027** → one polite follow-up to the primary contact; none after that.
- Either way, record the outcome in `research/BUDGET-EVIDENCE-LEDGER.md` (maintainer action; outside this agent's ownership) and in the funding consistency checks (`docs/FUNDING-VALIDATION.md` style: "application, not an award" until something is signed).

---

## 7. Verification log (fill on the day each edit is made)

| Directory | URL | Edited by | Date | Version referenced | Numbers re-pulled (Y/N) |
|---|---|---|---|---|---|
| PikaPods posts/1310 | `TO_FILL` | | | | |
| AlternativeTo | `TO_FILL` | | | | |
| opensource.builders | `TO_FILL` | | | | |
| RepoCloud | `TO_FILL` | | | | |
| LibHunt | `TO_FILL` | | | | |
| SaaSHub | `TO_FILL` | | | | |
| Exa OSS follow-up | — | | | n/a | |

## 8. Do-not list (applies to every section above)

- No posting, commenting, voting, claiming or emailing by an agent. Drafts only.
- No fabricated or undated numbers; no review or vote incentives; no astroturfing; no "Canva clone" wording.
- No HyCanvas claim that was not read from HyCanvas's own repository or docs on the day.
- No announcement of a hosting template before §4.2 is checked.
