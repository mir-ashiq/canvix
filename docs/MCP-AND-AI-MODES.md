# Canvix — MCP tools and AI modes: what works without an AI key

**Baseline:** v0.36.4 (`eb11123`). Every claim cites `file:line`. This document describes the current
behaviour and **proposes** UI labels; it changes no UI.

Canvix has three ways an AI-backed capability can be powered, resolved per capability *slot*
(`text`, `vision`, `image`, `imageEdit`, `video`) in this order (`src/lib/ai/provider.ts:177-190`,
`pickSlot` `:197-246`):

| Mode | What it means | Where the key lives |
|---|---|---|
| **Local (no AI key)** | deterministic or on-device code; nothing to configure | none |
| **BYOK** — bring your own key | a signed-in user's saved provider answers the slot first | `UserAIProvider` table, write-only (`src/lib/ai/byok.ts:20-27`) |
| **Configured provider** | the instance-wide chain: multi-provider table → legacy override → `ZAI_BASE_URL`/`ZAI_API_KEY` → `.z-ai-config` | admin console / env / file (`provider.ts:249-263`) |

"Requires an AI provider" in the UI always means **BYOK *or* configured provider** — the probe is
user-aware (`hasProviderForSlotForUser`, `provider.ts:296-298`). "Not configured" means neither
answered for the current user (`NO_PROVIDER_RESPONSE`, `provider.ts:671-674`).

---

## 1. MCP tools (`src/lib/mcp/tools.ts`, registered in `src/lib/mcp/server.ts`)

Transport: `POST /api/mcp`, Streamable HTTP, stateless. **Every** MCP call needs a bearer token first —
the operator's `CANVIX_MCP_TOKEN` or a user `cvx_…` API key with the `mcp` scope (`server.ts:106-139`,
`:173-211`). That auth requirement is independent of AI keys: a keyless instance still serves every
tool below except the two AI ones. Tools are listed by `tools/list` (`server.ts:382-383`) and dispatched
by `tools/call` (`:385-386`, `toolsCall` `:277-293`); the array order is `tools.ts:1380-1404`.

| # | Tool | AI key needed? | Other dependencies | When no provider answers the slot |
|---|---|---|---|---|
| 1 | `get_capabilities` | no (probes only) | — | reports `aiProvider: "not configured …"` (`tools.ts:1369-1373`) — text slot only, see §4 |
| 2 | `list_templates` | no | DB (`Template`) | works |
| 3 | `search_designs` | no | DB (`Design`), owner scoping | works |
| 4 | `get_design` | no | DB | works |
| 5 | `get_design_content` | no | DB | works |
| 6 | `create_design` | no | DB (blank or from template) | works |
| 7 | **`generate_design`** | **yes — `text` slot** (BYOK first for user tokens, `tools.ts:510-513`) | DB write | `isError` with the BYOK/operator hint (`:516-522`); logged as a *failure* (`:515`, see `AI-RELIABILITY-AUDIT.md` §3.3) |
| 8 | **`vision_ground`** | **yes — `vision` slot** (BYOK first, `tools.ts:1276`) | — | `isError` with the hint (`:1277-1285`); not logged |
| 9 | `add_text` | no | DB | works |
| 10 | `add_shape` | no | DB | works |
| 11 | `add_image` | no | DB; **outbound HTTP** for remote `src` URLs through the SSRF guard (`safeFetch`, `tools.ts:9`, handler `:705-748`) | works for data URLs; remote URLs need egress |
| 12 | `add_table` | no | DB | works |
| 13 | `add_chart` | no | DB | works |
| 14 | `add_embed` | no | DB; URL validated only (`:886-921`) | works |
| 15 | `set_background` | no | DB | works |
| 16 | `update_element` | no | DB | works |
| 17 | `delete_element` | no | DB | works |
| 18 | `delete_design` | no | DB (trash / permanent) | works |
| 19 | `animate_page` | no | DB (`magicAnimatePage`, `tools.ts:14`) | works |
| 20 | `export_design` | no | `svg`/`json` pure (`exportPageToSVG`); **`png` needs `sharp`** — Node only, fails on workerd (`:1090-1158`, `loadSharp` `:51-63`) | works |
| 21 | `comment_on_design` | no | DB | works |
| 22 | `list_comments` | no | DB | works |
| 23 | `list_fonts` | no | bundled `FONTS` + operator site fonts (`:1332-1355`) | works |

Summary: **21 of 23 tools need no AI key**; `generate_design` (text slot) and `vision_ground` (vision
slot) do. The tool descriptions already say so (`tools.ts:493`, `:1256`).

---

## 2. Keyless local tools in the editor (no API key, no provider call)

| Capability | Where | Notes |
|---|---|---|
| Background removal (device engine) | `@imgly/background-removal` ONNX in the browser (`src/components/editor/ImageAI.tsx:285-292`) | ~40 MB model downloaded once; a **provider** engine also exists (`src/app/api/ai/image-edit/route.ts:41-45`, needs `imageEdit`); keyless instances auto-default to the device engine since v0.36.2 (`src/lib/image-tools-engine.ts:44-64`, `:103-105`) |
| Upscale (device engine) | Lanczos-3 in TypeScript (`src/lib/upscale.ts:1-10`, used at `ImageAI.tsx:629-642`, `:752`) | pure math, offline; provider engine = image-edit `upscale` mode (`image-edit/route.ts:52-59`) |
| Brush eraser / inpainting | `src/lib/inpaint.ts:298` (`ImageAI.tsx:963`) | local, works on any image — the universal path for providers that only edit their own generations (`image-edit/route.ts:121-137`) |
| Colour palette generator | `generatePalette()` in `src/components/editor/apps/PaletteApp.tsx:15` | deterministic colour theory (analogous / complementary / triad / monochrome) |
| Balance layout / Magic layout | `balanceLayout()` `src/lib/design-actions.ts:1173`, dispatched `:612-616` | deterministic spacing/alignment; also reachable as an assistant action (`assistant/route.ts:210`) |
| Fix overlaps & off-canvas | `fixOverlaps()` `design-actions.ts:618-620` | deterministic |
| Magic Animate | `magicAnimateCurrentPage()` (`design-actions.ts:610`, `src/lib/animations.ts`) | deterministic animation presets |
| Brand kits | `POST /api/brand-kits` (`src/app/api/brand-kits/route.ts:16-24`) | DB only, no model |
| Save suggested palette | `suggestPalette` action (`design-actions.ts:577-584`) | the *suggestion* may come from the assistant, applying it is local |
| Capabilities probe | `GET /api/ai/capabilities` (`src/app/api/ai/capabilities/route.ts:60-62`, `:73-74`) | advertises `backgroundRemoval`, `colorPalette`, `layoutSuggestions`, `upscale`, `brushEraser` as always `true` |

Stock photo / sound / video search are **not** AI-slot features but **do** need their own keys
(Pexels/Pixabay, Freesound, stock-video provider): they answer `503 NO_PROVIDER` without them
(`src/lib/stock-photo.ts:343`, `src/lib/stock-sound.ts:223`, `src/lib/stock-video.ts:337`).

---

## 3. Editor AI features → slot → current "no key" state

| Feature | Route | Slot | Kill switch | What the user sees with no key today |
|---|---|---|---|---|
| Assistant (chat + actions) | `/api/ai/agent` (SSE), `/api/ai/assistant` | text | `assistant` | "No AI provider configured yet — add a key in Admin → AI & models (or your profile)…" (`src/components/editor/apps/AssistantApp.tsx:783`) |
| Design Agent | `/api/ai/design-agent` | text (vision optional) | `designAgent` | "The design agent is unavailable (disabled or no AI provider configured)." (`src/lib/design-agent/client.ts:43`) |
| Visual critique | `/api/ai/agent/vision` | vision | — | "Visual critique needs a vision model (admin AI & models page, vision slot)…" (`agent/vision/route.ts:61-68`) — the panel continues geometry-only |
| Magic Write | `/api/ai/write` | text | `magicWrite` | generic 503 "This feature requires an AI provider configured on the server." (`provider.ts:672`) — no client call site found in `src/` (rg) |
| Translate | `/api/ai/translate` | text | `translation` | generic 503 (`TranslateDialog.tsx:85` calls without a capability gate) |
| Speaker notes | `/api/ai/notes` | text | `notesGeneration` | generic 503 (`NotesAIGenerator.tsx:34`, no gate) |
| AI theme | `/api/ai/theme` | text | `themeGeneration` | generic 503 — no client call site found in `src/` (rg) |
| Agentic plan | `/api/ai/plan` | text | `agenticPlanning` | generic 503 |
| Image generation | `/api/ai/image` | image | `imageGeneration` | generic 503 |
| Image edit / enhance / eraser (provider engine) | `/api/ai/image-edit` | imageEdit | `imageEditing` | falls back to the device engine (`ImageAI.tsx:346`, `:729-732`) |
| Magic Layers | `/api/ai/magic-layers` | vision | `vision` | "AI provider not configured" honest state with a local fallback (`MagicLayersDialog.tsx:239-246`) |
| Alt text | `/api/ai/alt-text` | vision | `altText` | generic 503 (`ImageAI.tsx:1115`, no gate) |
| AI video | `/api/ai/video` | video | `videoGeneration` | panel hidden / NO_PROVIDER handled (`VideosPanel.tsx:86`, `AIVideoCard.tsx:80`) |

Note: the admin kill switch (`FEATURE_DISABLED`, `provider.ts:715-718`) answers with the same 503 as
"no key" — the UI cannot tell "disabled by the admin" from "not configured" today.

---

## 4. Proposed UI state labels (proposal only — no UI edits)

| Label | Meaning | When to show | Suggested copy |
|---|---|---|---|
| **Works locally (no API key)** | deterministic / on-device; nothing to configure | local tools in §2 and the 21 keyless MCP tools | "Runs on this device — no AI key needed." (device engine: add "first use downloads a ~40 MB model") |
| **Requires BYOK / configured AI provider** | the capability needs a slot that *is* answered for this user (own key or instance key) | `generate_design`, `vision_ground`, every §3 feature whose slot resolves | "Uses your AI provider (Settings → AI keys) or the instance provider." |
| **Not configured** | neither BYOK nor the instance answers the slot — nothing was attempted | same features when `hasProviderForSlotForUser` is false; replaces the generic 503 text | "Not configured — add your own key in Settings → AI keys, or ask the operator to configure the {slot} provider. Local tools still work." |
| *Recommended fourth:* **Disabled by admin** | `FEATURE_DISABLED` | kill switch on | "Disabled by the administrator." — requires surfacing the `FEATURE_DISABLED` code the API already returns (`provider.ts:717`) |

Rules the labels should follow:

1. Derive the state per **slot** from `/api/ai/capabilities` (`capabilities/route.ts:49-76`), which is
   already BYOK-aware; gate every §3 entry point on it (today only `ImageAI`, `MagicLayersDialog`,
   `AssistantApp` and `AIVideoCard` consult it — `AI-RELIABILITY-AUDIT.md` §3.4).
2. Never show "Not configured" as an error toast after the click; show it in place of the action.
3. Do not count "Not configured" / "Disabled by admin" as AI failures in the admin console
   (`failure-classifier.ts` → `countsAsFailure`).

---

## 5. Gaps noticed while compiling this table

- `get_capabilities` decides `aiProvider` from the **text** slot only (`tools.ts:1365`), so a
  vision-less instance reports AI "available" and `vision_ground` fails later; its "not configured …
  all other tools work" text (`:1373`) omits that `vision_ground` also needs a provider.
- The MCP "no provider" exits are accounted inconsistently: `generate_design` logs a failure with
  `provider="local"` and no reason (`tools.ts:515`); `vision_ground` logs nothing (`:1277-1285`).
- README's "Tool surface (23 tools)" table (`README.md` §AI agents (MCP)) marks `generate_design`
  and `vision_ground` as AI — consistent with this document.
- `POST /api/ai/video` resolves the instance chain for the actual call even when a BYOK video
  provider answered the gate (`video/route.ts:151-152`) — "Requires BYOK / configured provider" is
  therefore only half-true for video today (see the audit §5.1).
