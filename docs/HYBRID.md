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
   # competition deployment ONLY (rules allow debug tokens):
   NEXT_PUBLIC_HYBRID_COMPETITION=1
   NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN=…
   ```

   These are public client identifiers (standard Firebase practice), not secrets.

2. **Enable AI Logic**: Firebase console → **AI Logic** (or "AI" in the left rail) → follow the prompts to enable the Gemini API for the project (Gemini Developer API free tier suffices). The guided flow also **enables App Check enforcement for AI Logic** — verify under **Security → App Check → APIs** that the AI Logic row shows "Enforced".

3. **App Check (required by the hackathon rules)**:
   - console → **App Check** → **Apps** → your web app → register **reCAPTCHA Enterprise** with your site key (create one at <https://www.google.com/recaptcha/admin> — choose reCAPTCHA Enterprise, add your domain) and set `NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY=…`; or
   - use the **debug provider**: set `NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN` and register the token under App Check → Apps → *Manage debug tokens*. (The rules explicitly allow debug tokens in submissions.)
   - for localhost runs without either, the app auto-uses the debug provider and Chrome prints a token to register the same way.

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

| Item | Status | Evidence |
| --- | --- | --- |
| Unit suite (29 hybrid + 1901 total) | ✅ verified | CI run on this branch |
| Typecheck / lint / build / lockfile-drift | ✅ verified | CI run on this branch |
| Equal system instructions both paths | ✅ verified | `hybrid.test.ts` parity assertions |
| 3-state inference-source reporting | ✅ verified | `hybrid.test.ts` (missing → unknown) |
| App Check explicit token handling | ✅ verified (code paths) | `firebase-client.ts` + states; live token exchange needs a real Firebase project |
| Live cloud inference | ⏳ **pending** | requires the Firebase project's env values (see below) |
| Live on-device inference (Gemini Nano) | ⏳ **pending** | requires Chrome 139+ with the Prompt API flag and the model download |
| Live automatic fallback | ⏳ **pending** | follows from the two above |

**Until the pending items are demonstrated on the deployed app, no claim of live inference is made anywhere in this repository or the submission text.** The self-test button exists precisely so this table can be filled with one-click evidence the moment the Firebase config lands.

## Known limitations (disclosed, not hidden)

- On-device inference requires Chrome desktop 139+ with the Prompt API flag and sufficient disk; on other browsers the UI says so and uses the cloud.
- On-device structured output is bound by the Prompt API's ~9K token context; the DesignSpec schema stays well within it, but very long prompts are better served by the cloud planner.
- The first on-device request after download can take a few seconds while the session warms.
- On-device image input (critique) depends on the multimodal Prompt API build; where unsupported, visual verification is disclosed as unavailable and all deterministic checks still run.
- Server-side design persistence needs the network; offline generations live in the in-memory session (+ local history) and sync only when you choose to open/persist them online.
