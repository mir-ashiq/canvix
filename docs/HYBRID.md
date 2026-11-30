# Canvix Hybrid — #BuildHybridAI 2026 competition edition

**Canvix Hybrid** is the Google [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/) edition of Canvix: a **private, offline-capable AI design studio** whose planner runs on **hybrid inference** — Gemini Nano **on-device** in Chrome when available, with **automatic cloud fallback** through Firebase AI Logic — and turns every AI plan into a **fully editable, deterministically validated** native canvas design.

This document covers setup, architecture, testing and the judge protocol. For the required disclosure of pre-existing vs. newly built functionality, see [the disclosure section](#what-was-built-during-the-hackathon-vs-pre-existing).

---

## Quick start

```bash
npm install
cp .env.example .env           # set DATABASE_URL (any Postgres)
# add the Firebase env vars below
npm run db:setup
npm run dev                    # → http://localhost:3000/hybrid
```

### Firebase configuration (required)

Create/use a Firebase project at <https://console.firebase.google.com>, then:

1. **Add a Web app** (Project settings → General → Your apps → `</>`).
   Copy its config into `.env`:

   ```env
   NEXT_PUBLIC_FIREBASE_API_KEY=…
   NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=YOUR_PROJECT.firebaseapp.com
   NEXT_PUBLIC_FIREBASE_PROJECT_ID=YOUR_PROJECT
   NEXT_PUBLIC_FIREBASE_APP_ID=…
   # competition deployment ONLY:
   NEXT_PUBLIC_HYBRID_COMPETITION=1
   ```

   These are public client identifiers (standard Firebase practice), not secrets.

2. **Enable AI Logic**: Firebase console → **AI Logic** (or "AI" in the left rail) → follow the prompts to enable the Gemini API for the project (Gemini Developer API free tier suffices). The guided flow also **enables App Check enforcement for AI Logic** — verify under **Security → App Check → APIs** that the AI Logic row shows "Enforced".

3. **App Check (required by the hackathon rules)**:
   - console → **App Check** → **Apps** → your web app → register **reCAPTCHA Enterprise** with your site key (create one at <https://www.google.com/recaptcha/admin> — choose reCAPTCHA Enterprise, add your domain) and set `NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY=…` (a public identifier — safe to embed);
   - **local development only**: the app auto-uses the debug provider. To register its token in the console (App Check → Apps → *Manage debug tokens*), either paste yours per browser with
     `localStorage.setItem('FIREBASE_APPCHECK_DEBUG_TOKEN', '<uuid>')`, or leave it unset and let Chrome print a fresh one to register. **The token is never an env var**: `NEXT_PUBLIC_*` values are inlined into the public bundle at build time, so a registered token must never ride the build configuration (v4 review fix).

4. **On-device model (Chrome desktop 139+)**: enable `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, restart Chrome, open `/hybrid`, press **Download on-device model** (a user gesture — required by the Prompt API). The download is several hundred MB and stays on the device. Without it, Auto mode simply uses the cloud path (that *is* the hybrid fallback working).

### Competition build

`NEXT_PUBLIC_HYBRID_COMPETITION=1` (build time) is the competition deployment flag: it **hides every non-Firebase AI entry point** in the app — Magic Layers, the provider-backed image tools (background removal, magic eraser, enhance, upscale, brush eraser, alt-text), AI notes, AI text-to-video, the "Canvix AI" agent app and the BYOK provider panel. Deterministic/local tools (crop, masks, filters, local histogram auto-adjust, stock media) remain. The production Canvix build (flag unset) is completely unchanged.

### Run the tests

```bash
npm test                        # unit (hermetic — no Firebase needed)
npx playwright test tests/e2e/hybrid.spec.ts   # e2e (needs DATABASE_URL)
```

---

## Architecture

```
/hybrid (client view inside the AppShell tree)
   │
   ├─ src/lib/hybrid/firebase-client.ts     Firebase init + App Check (explicit token states) + device-model probe
   ├─ src/lib/hybrid/design-spec-schema.ts  ONE schema → cloud responseSchema AND on-device responseConstraint
   ├─ src/lib/hybrid/ai-logic-adapter.ts    DesignAgentModel seam ←→ Firebase AI Logic (InferenceMode × 3,
   │                                        equal system instructions both paths, 3-state source, latency,
   │                                        critique seam with image input, live self-test)
   └─ src/lib/hybrid/hybrid-service.ts      orchestration: poster / campaign / brand kit / cloud refinement /
                                             local history / server-side persistence / SVG→PNG renderer
              │
              ▼  (pre-existing, reused UNCHANGED)
   src/lib/agent/brief.ts                   extractBrief — deterministic brief from the prompt
   src/lib/design-agent/pipeline.ts         runDesignAgent — bounded revision loop + visual verification
   src/lib/design-spec/parse.ts             parseSpecResponse — tolerant parse + coercion
   src/lib/design-engine/compile.ts         compileSpec — pages + CompileChecks (exact texts, WCAG contrast, fit, overlap)
   src/components/editor/*                  the real Canvix editor (openEditor from the hybrid surface)
```

**The one-sentence idea**: the model chooses *semantics* (what blocks, what copy, what palette mood); deterministic Canvix code computes *geometry, color and typography* and **rejects** anything that fails its checks — on-device or in-cloud alike.

### Hybrid inference wiring

| UI mode        | `InferenceMode`      | Behavior                                                                 |
| -------------- | -------------------- | ------------------------------------------------------------------------ |
| Auto           | `PREFER_ON_DEVICE`   | on-device when available, automatic cloud fallback (what the SDK reports) |
| Local-only     | `ONLY_ON_DEVICE`     | privacy mode — never sends the prompt to the cloud; fails loudly if no device model |
| Cloud-only     | `ONLY_IN_CLOUD`      | always the cloud planner                                                |

**Equal instructions**: the identical `PLANNER_SYSTEM` prompt reaches the cloud path through native `ModelParams.systemInstruction` and the device path through `createOptions.initialPrompts` (role `system`) — byte-for-byte parity, asserted in unit tests. The identical structured-output schema rides `responseSchema` (cloud) and `responseConstraint` (device), so a device-generated spec and a cloud-generated spec have identical shape guarantees and flow through the same deterministic validator.

**Honest source reporting**: every response is read from `response.inferenceSource`. `on_device` and `in_cloud` are the SDK's own words; a **missing** source is reported as **unknown** — never guessed as cloud (which would mislabel real device responses) and never as device (which would over-claim privacy). The UI shows per-call badges with real latency.

**Cancellation**: the caller's `AbortSignal` is forwarded live to the pipeline (checked before every stage and model call) and to the SDK call itself (mid-flight network cancellation); the adapter also pre-checks before any SDK work.

### Visual verification

When the pipeline accepts a design, the hybrid surface rasterizes the **real compiled page** (SVG → canvas → PNG, capped at 768px for the device model's token budget) and sends it through the critique seam — image input works on both paths (cloud `inlineData`; on-device through the Prompt API's multimodal input on Chrome builds that support it; where it doesn't, the critique throws and the pipeline discloses **"visual verification unavailable"**, never fake). Critique findings are advisory: they can trigger one bounded revision round, but a critique-revised spec is only accepted if it also passes every deterministic check and the issue count actually drops. Checks outrank critique, always.

## What was built during the hackathon vs. pre-existing

**Built for #BuildHybridAI (Nov 30, 2026, this branch `hackathon/google-hybrid-ai`):**

- `src/lib/hybrid/**` — Firebase AI Logic client (App Check with explicit token states, device-model probing/download UX), the structured-output DesignSpec/critique/text-tool schemas, the `DesignAgentModel` adapter (three inference modes, equal system instructions on both paths, honest 3-state source reporting, latency, cancellation, image-input critique), the orchestration service (poster, multi-format campaign, brand kit, progressive cloud refinement with consent, local history, server-side persistence, SVG→PNG visual-verification renderer, live self-test), and the competition gating flag.
- `src/components/hybrid/HybridPage.tsx` + the `/hybrid` route + the `hybrid` app-store view (AppShell integration) — the complete workspace UI.
- Competition gating edits in the editor chrome (TopBar, PropertiesBar, PageBar, apps registry, VideosPanel, ProfilePanel) — all no-ops unless `NEXT_PUBLIC_HYBRID_COMPETITION=1`.
- 29 unit tests (`src/lib/hybrid/hybrid.test.ts`) and Playwright e2e specs (`tests/e2e/hybrid.spec.ts`).
- This documentation.

**Pre-existing Canvix functionality, reused unchanged (MIT, © 2026 Ashiq Hussain Mir, in production since 2026):** the entire editor/canvas engine, the DesignSpec deterministic engine (`src/lib/design-spec`, `src/lib/design-engine`), the DesignAgent pipeline and its brief/validator architecture (`src/lib/design-agent`, `src/lib/agent/brief.ts`), design persistence, MCP API, exports, i18n, and all other app features. Canvix had 728 GitHub stars and 139 forks at submission time; its core value to the hybrid experience is exactly this battle-tested deterministic design engine — the hackathon work routes a *new* inference rail into it.

**Competition edition note:** all AI inference exposed on `/hybrid` runs through Firebase AI Logic; in the competition build (`NEXT_PUBLIC_HYBRID_COMPETITION=1`) every non-Firebase AI entry point in the app is hidden. The production app's other AI integrations (BYO-provider layer) are not part of this surface.

## Testing protocol (for judges)

1. Open the demo URL → `/hybrid`. The Environment panel shows the true state: Firebase config, App Check (explicit token result), on-device model.
2. **One-click self-test**: press *Live inference self-test* — a real tiny request through the current mode; the badge shows the SDK-reported source (device / cloud / unknown) and real latency.
3. **Cloud path**: leave the device model undownloaded, mode = Auto → Generate. The inference badge shows `cloud`.
4. **On-device path**: Chrome 139+ with the Prompt API flag → Download on-device model → mode = Local-only → Generate. The badge shows `on-device`, and the poster never left the machine.
5. **Automatic fallback**: with the device model present, mode = Auto — whichever path the SDK reports is displayed per call.
6. **Deterministic validation**: the run report lists compile checks (exact user-required texts preserved character-for-character, WCAG ≥ 4.5 contrast, text fit, no unintended overlap). A model output that drops a required text fails visibly and triggers a revision round.
7. **Editable output**: "Open in full editor" mounts the real Canvix editor — every text, shape and color is a native editable element (and the design is persisted server-side, so refresh keeps it).
8. **Campaign + brand**: set a brand kit (stays in localStorage), switch to Campaign → three brand-consistent formats, each openable in the editor.
9. **Cloud refinement**: after a local generation, opt in and press *Refine with cloud* — original and refined shown side by side.
10. **Offline**: the editor code-chunk is pre-warmed on idle; cut the network and the deterministic draft and blank canvas still open the editor.
11. Malformed model output, quota failures and unsupported devices surface as honest errors — never simulated success.

## Verification status (evidence, not claims)

**Live verification was performed on 30 Nov 2026** against the real Firebase project `canvix-hybrid-7bfc4` (Gemini Developer API free tier, App Check enforced, debug provider on localhost). Two real integration defects were found and fixed during this session (documented below the table) — exactly what live verification is for.

| Item | Status | Evidence |
| --- | --- | --- |
| Unit suite (29 hybrid + 1901 total) | ✅ verified | CI run on this branch |
| Typecheck / lint / build / lockfile-drift | ✅ verified | CI run on this branch |
| Equal system instructions both paths | ✅ verified | `hybrid.test.ts` parity assertions |
| 3-state inference-source reporting | ✅ verified | `hybrid.test.ts` (missing → unknown) |
| App Check explicit token handling | ✅ **live-verified** | console: "Basic – Enforced" for AI Logic; browser: `token obtained (debug)`; real token exchange against the project |
| **Live cloud inference** | ✅ **live-verified** | Self-test: "The cloud model (Gemini via Firebase AI Logic) answered in 2069 ms" (real backend, model `gemini-3.5-flash-lite`) |
| **Full pipeline on live cloud** | ✅ **live-verified** | Poster generated from prompt → `Outcome: passed` — exact texts, WCAG contrast, fit, overlap all machine-checked; 11 native editable elements |
| **Editable hand-off** | ✅ **live-verified** | "Open in full editor" mounted the real editor (`/design/hybrid-*`) with the poster's texts/colors as native elements |
| **Privacy mode (local-only) negative test** | ✅ **live-verified** | Without a device model, Local-only is blocked with an explicit message — no cloud fallback, no leak |
| **Text tools (live cloud)** | ✅ **live-verified** | Rewrite returned real cloud copy; translation returned correct Korean, both with honest `ran cloud` badges |
| **Campaign (multi-format)** | ✅ **live-verified** | IG post 1080×1080, IG story 1080×1920, web banner 1200×628 — all three generated, each with per-format `cloud` badge + Open button |
| **Brand kit consistency** | ✅ **live-verified** | Brand browns (`#5C3A21`) appear in the generated campaign and in both the original and cloud-refined poster |
| **Progressive cloud refinement** | ✅ **live-verified** | Consent checkbox gates the button; side-by-side Original / Cloud-refined; refined run `passed` all checks |
| **v3: refinement revises the original spec** | ✅ **live-verified** | Run report: `visual-revision (pass 1): revised spec accepted` — the original DesignSpec is revised (revision seam with priorSpec), not regenerated |
| **v3: exact canvas contract** | ✅ **live-verified** | The live `1080x1350` request compiles to exactly **1080×1350** (`Canvas: 1080×1350 px` in the UI; server row `1080x1350`) — the 30 Nov morning defect (1080×1080) is fixed at brief→parse→compile layers, with unit + e2e regressions |
| **v3: editor persistence (real server ID)** | ✅ **live-verified** | Open-in-editor created the server row first: URL `/design/cmx…`, rename → autosave → refresh → reopened with the rename intact (real Postgres round-trip) |
| **v3: privacy — no silent upload** | ✅ **live-verified** | Local-only blocked without device model (no fallback); deterministic draft opened with **zero** `/api/designs` requests (fetch-instrumented) and a local `hybrid-*` URL |
| **v3: campaign consistency** | ✅ **live-verified** | All formats earned the `consistent` badge (deterministic audit vs the master spec: palette seeds, typography, required texts) at exact per-format canvases |
| **v3: server-boundary 403 guard** | ✅ **live-verified** | Competition build: `POST /api/ai/write` → 403 (curl + e2e spec); BYO-provider AI routes are refused at the boundary, not just hidden |
| **v3: visual composition benchmark** | ✅ **reviewed** | Generated 1080×1350 poster audited numerically: symmetric 60px margins, aligned 2-card grid, centered CTA (pill center = 540px), type scale 102/46/31/24/16, 80% vertical coverage |
| Competition e2e suite | ✅ verified | `tests/e2e-hybrid` (8 specs) on a flag-on dev server — green locally + in CI on every push |
| Live on-device inference (Gemini Nano) | ⏳ **pending** | requires a real Chrome 139+ desktop with the Prompt API flag and the model download (headless Chromium has no Prompt API) |
| Live automatic fallback | ⏳ **partial** | The SDK's fallback wiring is verified by unit tests; the *live* device→cloud transition still needs the on-device run above |

**Defects found and fixed by live verification (30 Nov 2026):**

1. **`AI/no-model`**: hybrid `getGenerativeModel` params carry no default model — the first live call threw `Must provide a model name`. Fixed: explicit `DEFAULT_CLOUD_MODEL` (env-overridable via `NEXT_PUBLIC_HYBRID_CLOUD_MODEL`), with a unit test pinning the requirement.
2. **Retired model**: `gemini-2.5-flash-lite` (the docs' documented default at writing time) returns `404 … no longer available to new users` — the API's own error directed to `gemini-3.5-flash-lite`, which now serves as the default.

**v3 review fixes (same day, evening session — each with a unit or e2e regression):**

3. **Cached rejected init** — a failed App Check exchange used to brick the session until reload; now only success is memoized (`firebase-client.ts`, unit-tested retry).
4. **Debug token exposure** — `NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN` was honored on any host; now localhost-only, and public deployments require the reCAPTCHA Enterprise site key or fail visibly.
5. **Network-gated model download** — the Gemini Nano download used to require Firebase cloud init + App Check first; it now runs on device rails with no network prerequisite.
6. **Canvas contract** — dimensions now flow brief → parse fallback → compile page stamp → conformance check, and nothing overwrites pages after validation (the campaign used to patch dims post-checks — the exact anti-pattern the review flagged).
7. **Temp-ID autosave** — the editor used to mount on the `hybrid-*` temp ID while persistence happened after (autosave 500s); the server row is now created first and the editor adopts the real ID.
8. **Refinement ≠ regeneration** — `refineWithCloud` used to re-run the pipeline from the bare prompt; `refineSpecWithCloud` now embeds the original DesignSpec in a revision-framed request.
9. **Campaign consistency** — campaigns used to be 3 independent generations; now a master style spec is derived once and every format is audited against it deterministically (`style drift` is surfaced, never hidden).
10. **Hidden ≠ enforced** — the competition build now refuses BYO-provider AI routes at the server boundary (`src/middleware.ts`), and CI runs the competition e2e suite on every push (formerly branch-push e2e runs were skipped).

**What remains honestly unverified:** real on-device Gemini Nano inference and the live device→cloud automatic fallback. Both require Chrome desktop 139+ with the Prompt API flag on real hardware (headless CI Chromium cannot run them). The one-click self-test exists to produce that evidence the moment such a browser opens the deployed app.

## Known limitations (disclosed, not hidden)

- On-device inference requires Chrome desktop 139+ with the Prompt API flag and sufficient disk; on other browsers the UI says so and uses the cloud.
- On-device structured output is bound by the Prompt API's ~9K token context; the DesignSpec schema stays well within it, but very long prompts are better served by the cloud planner.
- The first on-device request after download can take a few seconds while the session warms.
- On-device image input (critique) depends on the multimodal Prompt API build; where unsupported, visual verification is disclosed as unavailable and all deterministic checks still run.
- Server-side design persistence needs the network; offline generations live in the in-memory session (+ local history) and sync only when you choose to open/persist them online.
