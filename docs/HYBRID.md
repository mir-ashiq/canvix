# Canvix Hybrid — #BuildHybridAI 2026 competition edition

**Canvix Hybrid** is the Google [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/) edition of Canvix: an AI design studio that runs its **planner on hybrid inference** — Gemini Nano **on-device** in Chrome when available, with **automatic cloud fallback** through Firebase AI Logic — and turns every AI plan into a **fully editable, deterministically validated** native canvas design.

This document covers setup, architecture, and testing. For the required disclosure of pre-existing vs. newly built functionality, see [the disclosure section](#what-was-built-during-the-hackathon-vs-pre-existing).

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
   ```

   These are public client identifiers (standard Firebase practice), not secrets.

2. **Enable AI Logic**: Firebase console → **AI Logic** (or “AI” in the left rail) → follow the prompts to enable the Gemini API for the project. Cloud inference uses the Gemini Developer API quota; the free tier suffices.

3. **App Check (required by the hackathon rules)**:
   - console → **App Check** → **Apps** → your web app → register **reCAPTCHA Enterprise** with your site key (create one at <https://www.google.com/recaptcha/admin> — choose reCAPTCHA Enterprise, add your domain).
   - set it: `NEXT_PUBLIC_FIREBASE_APPCHECK_SITE_KEY=…`
   - for localhost runs, the app auto-uses the App Check **debug provider**: open the console while on `/hybrid`, copy the printed debug token, and register it under App Check → Apps → *Manage debug tokens*. (The rules explicitly allow debug tokens in submissions.)

4. **On-device model (Chrome desktop 139+)**: enable `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, restart Chrome, open `/hybrid`, press **Download on-device model**. The download is several hundred MB and stays on the device. Without it, Auto mode simply uses the cloud path (that *is* the hybrid fallback working).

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
   ├─ src/lib/hybrid/firebase-client.ts     Firebase init + App Check + device-model probe
   ├─ src/lib/hybrid/design-spec-schema.ts  ONE schema → cloud responseSchema AND on-device responseConstraint
   ├─ src/lib/hybrid/ai-logic-adapter.ts    DesignAgentModel seam ←→ Firebase AI Logic (InferenceMode × 3)
   └─ src/lib/hybrid/hybrid-service.ts      orchestration: generatePoster / text tools / offline drafts
              │
              ▼  (pre-existing, reused UNCHANGED)
   src/lib/agent/brief.ts                   extractBrief — deterministic brief from the prompt
   src/lib/design-agent/pipeline.ts         runDesignAgent — bounded revision loop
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

Every response is read from `response.inferenceSource` (`on_device` / `in_cloud`) and surfaced in the UI as per-call badges — the indicator reports **what the SDK actually did**, never a guess. A missing source is reported as cloud, so local execution is never over-claimed.

### Why the same schema twice

Firebase AI Logic takes structured output differently per path: the cloud backend reads `generationConfig.responseSchema` (+ `responseMimeType`), the on-device backend reads `promptOptions.responseConstraint`. Canvix builds **one** `Schema` (from `@firebase/ai`'s `Schema.object` helpers) and passes it to both — so a device-generated spec and a cloud-generated spec have identical shape guarantees, and the same deterministic validator handles both.

## What was built during the hackathon vs. pre-existing

**Built for #BuildHybridAI (Nov 30, 2026, this branch `hackathon/google-hybrid-ai`):**

- `src/lib/hybrid/**` — Firebase AI Logic client (App Check, device-model probing/download UX), the structured-output DesignSpec/text-tool schemas, the `DesignAgentModel` adapter (three inference modes, honest source reporting), and the orchestration service.
- `src/components/hybrid/HybridPage.tsx` + the `/hybrid` route + the `hybrid` app-store view (AppShell integration).
- 21 unit tests (`src/lib/hybrid/hybrid.test.ts`) and 5 Playwright e2e specs (`tests/e2e/hybrid.spec.ts`).
- This documentation.

**Pre-existing Canvix functionality, reused unchanged (MIT, © 2026 Ashiq Hussain Mir, in production since 2026):** the entire editor/canvas engine, the DesignSpec deterministic engine (`src/lib/design-spec`, `src/lib/design-engine`), the DesignAgent pipeline and its brief/validator architecture (`src/lib/design-agent`, `src/lib/agent/brief.ts`), design persistence, MCP API, exports, i18n, and all other app features. Canvix had 728 GitHub stars and 139 forks at submission time; its core value to the hybrid experience is exactly this battle-tested deterministic design engine — the hackathon work routes a *new* inference rail into it.

**Competition edition note:** all AI inference exposed on `/hybrid` runs through Firebase AI Logic. The production app's other AI integrations (BYO-provider layer) are not part of this surface and are not enabled on the competition deployment.

## Testing protocol (for judges)

1. Open the demo URL → `/hybrid`. The Environment panel shows the true state: Firebase config, App Check, on-device model.
2. **Cloud path**: leave the device model undownloaded, mode = Auto → Generate. The inference badge shows `cloud`.
3. **On-device path**: Chrome 139+ with the Prompt API flag → Download on-device model → mode = Local-only → Generate. The badge shows `on-device`, and the poster never left the machine.
4. **Automatic fallback**: with the device model present, mode = Auto — whichever path the SDK reports is displayed per call.
5. **Deterministic validation**: the run report lists compile checks (exact user-required texts preserved character-for-character, WCAG ≥ 4.5 contrast, text fit, no unintended overlap). A model output that drops a required text fails visibly and triggers a revision round.
6. **Editable output**: “Open in full editor” mounts the real Canvix editor — every text, shape and color is a native editable element.
7. **Offline**: cut the network; the deterministic draft and blank canvas still open the editor. (First editor open needs one online load to fetch its code-split chunk — documented limitation.)
8. Malformed model output, quota failures and unsupported devices surface as honest errors — never simulated success.

## Known limitations (disclosed, not hidden)

- On-device inference requires Chrome desktop 139+ with the Prompt API flag and sufficient disk; on other browsers the UI says so and uses the cloud.
- On-device structured output is bound by the Prompt API's ~9K token context; the DesignSpec schema stays well within it, but very long prompts are better served by the cloud planner.
- The first on-device request after download can take a few seconds while the session warms.
- Visual critique (rendered-image review) is not wired in the hybrid edition — the pipeline discloses "visual verification unavailable" rather than faking it; all deterministic checks run.
