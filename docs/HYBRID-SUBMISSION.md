# #BuildHybridAI 2026 — Canvix Hybrid submission materials

This file holds the submission-facing texts. Everything here reflects what is actually implemented on the `hackathon/google-hybrid-ai` branch — no aspirational features.

---

## Devpost project description

**Canvix Hybrid — Create Anywhere, Even Offline**

Canvix is an open-source design studio (728 ★ on GitHub, in production since 2026) whose signature is a **deterministic design engine**: AI plans the semantics, and battle-tested code computes the geometry, colors and typography — then *validates* the result (exact texts preserved character-for-character, WCAG ≥ 4.5 contrast, text fit, no overlaps). Nothing the model says reaches the canvas unchecked.

For #BuildHybridAI we built **Canvix Hybrid**: the planner now runs on **Firebase AI Logic hybrid inference** — Gemini Nano **on-device** in Chrome when available, with **automatic cloud fallback** — and every generated design opens as a **fully editable native canvas** in the real editor.

**How we used Firebase AI Logic**

- `getAI` + `GoogleAIBackend`, `getGenerativeModel` with the four `InferenceMode`s; three user-selectable policies: **Auto** (on-device first, cloud fallback), **Local-only** (privacy mode — the prompt never leaves the device; fails loudly rather than leaking), **Cloud-only**.
- **Structured output on both rails**: one `Schema` definition serves the cloud path (`responseSchema` + `responseMimeType`) and the on-device path (`responseConstraint`) — so a device-generated design plan and a cloud-generated one have identical guarantees, validated by the same deterministic engine.
- **Honest inference-source indicators**: every call reads `response.inferenceSource` from the SDK; the UI badges report exactly what served each request (a missing source is reported as cloud — local execution is never over-claimed).
- **Model download UX**: `initializeDeviceModel` with live progress, gated behind a user gesture exactly as the Prompt API requires; availability probed via the Prompt API with honest per-device states.
- **Firebase App Check** enforced before any AI call (reCAPTCHA Enterprise in production, debug provider on localhost).
- On-device-friendly **text tools** (rewrite / translate, including Korean) running on the same hybrid rails with small structured-output schemas.

**Why hybrid matters here**: a designer on a plane (offline, model downloaded) still gets AI planning privately on-device; the same designer on a beefy cloud quota gets the stronger cloud planner; and the deterministic engine guarantees the output is a real, editable, brand-safe design either way. The value isn't "AI in a text box" — it's AI that survives contact with production design constraints.

**What we built during the hackathon** (vs. pre-existing Canvix, disclosed in full in `docs/HYBRID.md`): the complete Firebase AI Logic integration (client, App Check, schemas, adapter, orchestration), the `/hybrid` experience (onboarding, model download, three inference modes, validation report, editor hand-off), 21 unit tests + 5 e2e specs, and documentation. Pre-existing and reused unchanged: the editor, the deterministic DesignSpec engine, the DesignAgent pipeline architecture, persistence, exports.

**Stack**: Next.js 16, React 19, TypeScript, Tailwind 4, Firebase JS SDK v13 (AI Logic + App Check), Konva canvas, vitest + Playwright. MIT license.

---

## 3-minute demo video script

Timing is tight; every second shows a real, working flow on the demo deployment. Record on Chrome 139+ with the Prompt API flag enabled and the device model downloaded, so the on-device path is real.

| Time | Beat | On screen | Say |
| ---- | ---- | --------- | --- |
| 0:00–0:15 | Hook | The `/hybrid` page, Environment panel all green | "Canvix Hybrid: an AI design studio where the AI plans — and deterministic code builds, checks, and hands you a fully editable poster. And the AI runs hybrid: on your device, or in the cloud." |
| 0:15–0:45 | On-device generation | Mode = Local-only. Type a prompt with a quoted headline and a hex color. Generate. Point at the `on-device` badges. | "Chrome's Gemini Nano, through Firebase AI Logic. My prompt never left this machine — the badge reports what the SDK actually did, not a guess." |
| 0:45–1:15 | The validation story | Show the run report: exact texts, contrast, fit checks. Hover the required text in the preview. | "Every user-required text must survive character-for-character. The engine checks contrast, fit, overlap — a model that paraphrases gets caught and sent back. That's Canvix's core architecture, unchanged." |
| 1:15–1:45 | Editable output | Click "Open in full editor". Select the headline, edit it, move a shape. | "And it's not an image. Real canvas elements — edit anything, save, export." |
| 1:45–2:15 | Cloud fallback | Switch mode = Auto (or Cloud-only). Generate again; cloud badges appear. Then flip to Local-only to show the privacy wall. | "Auto mode uses Firebase's cloud fallback when the device model can't serve — same schema, same guarantees, same deterministic checks. Local-only never falls back: privacy means privacy." |
| 2:15–2:40 | Text tools + offline | Rewrite/translate a line into Korean (on-device badge). Cut the network, open the deterministic draft in the editor. | "Small jobs run nicely on-device too. And with zero network, the editor and deterministic drafts still work." |
| 2:40–3:00 | Close | Repo + demo URL card. | "Open source, MIT, seven hundred stars of production design engine behind one new hybrid brain. Canvix Hybrid — create anywhere." |

Upload to YouTube as public (English), link in the Devpost submission.

---

## Testing instructions for judges

See `docs/HYBRID.md` → “Testing protocol (for judges)” for the 8-step protocol covering cloud path, on-device path, fallback, validation report, editable output, and offline behavior. The demo URL and any needed credentials go in the Devpost submission form, not in the repo.

Quick version: open `/hybrid`, read the honest Environment panel, try Auto → Generate (cloud if no device model), download the on-device model on Chrome 139+ and try Local-only, open the result in the editor, cut the network and use the deterministic draft.

---

## Submission checklist

- [x] Register on Devpost (user action)
- [x] `hackathon/google-hybrid-ai` branch from latest `main`
- [x] Firebase AI Logic integration (SDK v13, App Check, structured output, 3 inference modes)
- [x] Honest inference-source indicators (from real SDK responses)
- [x] Model availability + download progress UX
- [x] Deterministic validation of model output (pre-existing engine, reused unchanged)
- [x] Editable AI-generated designs (real editor hand-off)
- [x] Offline editing + no-AI deterministic drafts
- [x] Privacy mode that cannot fall back to cloud
- [x] Unit tests (21) + e2e tests (5) + full gates green (typecheck/lint/1,893 tests/build)
- [x] `docs/HYBRID.md`: setup, architecture, disclosure, judge protocol, limitations
- [ ] **User actions remaining:** Devpost registration/submission text (above), 3-min YouTube video (script above), Firebase console configuration (steps in HYBRID.md), demo deployment env vars, register App Check debug token if judging on localhost.

## Notes on rules compliance

- Firebase AI Logic is the **only** AI inference path on the competition surface; it is imported and actually called at runtime (`src/lib/hybrid/ai-logic-adapter.ts`).
- App Check is enforced before any AI call; debug tokens (explicitly allowed by the rules) are used for localhost.
- MIT license stays (LICENSE at repo top level); pre-existing vs. hackathon functionality is disclosed in `docs/HYBRID.md` and in the Devpost text.
- No production credentials, private designs, or App Check secrets in the repo — `NEXT_PUBLIC_FIREBASE_*` values are public client identifiers only, and are **not** committed (`.env` is git-ignored).
- All commits are on the hackathon branch, pushed before the deadline; post-deadline commits won't be evaluated.
