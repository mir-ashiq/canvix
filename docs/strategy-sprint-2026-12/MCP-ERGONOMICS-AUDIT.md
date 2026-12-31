# MCP Ergonomics Audit — Canvix v0.36.4

**Scope:** every tool in `src/lib/mcp/tools.ts` (1,663 lines) and its registration/transport in
`src/lib/mcp/server.ts` (461 lines), read end-to-end at `eb11123` (branch `sprint/strategy-2026-12`).
**Method:** static read of the tool definitions, handlers, clamps and error strings; every claim
below cites `file:line`. No MCP code was changed by this audit — this document is the deliverable.
**Companion change (this sprint):** `collectReferencedFontFamilies()` in `src/lib/svg-export.ts`
(see §7 — it is the missing link for the `export_design` font-fallback caveat).

Severity scale used below: **High** = wrong/lossy behaviour an agent cannot detect from the
response; **Medium** = silent coercion or a mismatch that costs a retry; **Low** = polish/docs.

---

## 1. Inventory — 23 tools, one table

`buildTools()` returns 23 tools (`src/lib/mcp/tools.ts:1380-1404`). Units are as **implemented**,
not as documented — the two disagree in several places (§3).

| # | Tool | Purpose | Params (as declared) | Units / defaults (as implemented) | AI key? |
|---|------|---------|----------------------|-----------------------------------|---------|
| 1 | `get_capabilities` | Server version, AI availability, auth mode | — | — (`tools.ts:1357-1378`) | No |
| 2 | `list_templates` | Browse starter templates | `category` (enum), `query` | category **not validated** (`333-336`); `take: 60` (`340`) | No |
| 3 | `search_designs` | Find designs by name | `query` | `take: 40` (`373`); `count` = filtered length (`378`) | No |
| 4 | `get_design` | Metadata + per-page element summaries | `design_id` | x/y/w/h rounded **px** (`205-208`); `textContent` first 30 lines (`420`) | No |
| 5 | `get_design_content` | Copy only | `design_id` | — | No |
| 6 | `create_design` | Blank or template design | `name`, `width`, `height`, `template_id` | px, **40–8000**, default 1080 (`455-456`, `481-482`); name ≤80 (`461`) | No |
| 7 | `generate_design` | AI-generated editable design | `query`, `width`, `height`, `name` | px, **200–8000**, default 1080 (`498-499`, `527-528`); query ≤2000, ≥4 chars (`505-506`) | **Yes** (text slot) |
| 8 | `vision_ground` | Grounded element inventory from a screenshot | `image`, `width`, `height`, `question` | px, **1–8000**, default 1080 (`1262-1263`, `1288-1289`); question ≤200 (`1290`) | **Yes** (vision slot) |
| 9 | `add_text` | Add a text box | `design_id`, `page`, `text`, `x`, `y`, `width`, `fontSize`, `fontFamily`, `color`, `bold`, `align`, `curve` | px; text ≤400 (`612`); fontSize 6–400 def 48 (`625`); width 40–1.5×page (`624`); curve **deg −180..180** (`630`) | No |
| 10 | `add_shape` | rect/ellipse/triangle/star/line | `design_id`, `page`, `shape`, `x`, `y`, `width`, `height`, `fill`, `stroke`, `strokeWidth`, `cornerRadius` | px; strokeWidth 0–60 (`653`); cornerRadius 0–400 rect-only (`654`) | No |
| 11 | `add_image` | Fetch + embed image | `design_id`, `page`, `url`, `x`, `y`, `width`, `height` | px; width default 60 % of page (`734`); height derived from aspect (`735`); ≤8 MB (`272-274`) | No |
| 12 | `add_table` | Native table | `design_id`, `page`, `x`, `y`, `width`, `header`, `rows` | px; width 120–page def min(560, 70 %) (`773`); rows 1–20 def 4 (`760`, `772`); header ≤8 (`766`); **rowHeight fixed 44** (`780`) | No |
| 13 | `add_chart` | bar/line/donut/scatter | `design_id`, `page`, `kind`, `x`, `y`, `width`, `height`, `labels`, `series`, `bar_mode`, `hole`, `smooth`, `show_grid`, `show_values`, `show_legend` | px; width/height ≥120, def 560/360 (380 donut) (`847-848`); **`hole` is a 0–0.85 ratio** (`817`, `chart-geometry.ts:54-57`); series ≤6 (`814`) | No |
| 14 | `add_embed` | Link card | `design_id`, `page`, `url`, `title`, `x`, `y` | **fixed 340×214 px** (`909-912`); title ≤80 (`913`) | No |
| 15 | `set_background` | Solid / gradient page background | `design_id`, `page`, `kind`, `color`, `from`, `to`, `angle` | hex; angle **deg 0–360** def 135 (`933`, `950`) | No |
| 16 | `update_element` | Whitelisted patch by id | `design_id`, `element_id`, `page`, `patch` | see §3 rows 9, 11, 13, 29 (`1418-1528`) | No |
| 17 | `delete_element` | Remove one element | `design_id`, `element_id`, `page` | — | No |
| 18 | `delete_design` | Trash or permanent delete | `design_id`, `permanent` | `permanent` default false (`1030`, `1037`) | No |
| 19 | `animate_page` | Magic-animate or clear | `design_id`, `page`, `style`, `speed` | style def `magic` (`1073`); speed def `medium` (`1078`); **algorithmic, no AI** (`1079`) | No |
| 20 | `export_design` | svg / png / json | `design_id`, `format`, `page` | format def `svg` (`1104`); `page` = 0-based index **or** `"all"` (`1098`, `1110-1113`); png capped at 3 pages (`1134`), density 96 (`1136`) | No |
| 21 | `comment_on_design` | Add a comment | `design_id`, `body`, `page`, `x`, `y`, `author` | body ≤500 (`1175`); **x/y are 0–1 fractions** (`1167-1168`, `1187-1188`); author ≤40 (`1182`) | No |
| 22 | `list_comments` | Threads + replies | `design_id` | `take: 100` (`1224`); `page` in the response is a **page id string** (`1235`) | No |
| 23 | `list_fonts` | Font catalogue | — | 369 catalog families + operator site fonts (`1341-1352`) | No |

**Registration / transport notes (`src/lib/mcp/server.ts`):** stateless Streamable HTTP, JSON-RPC 2.0
(`server.ts:1-7`); three protocol versions accepted (`15`); `tools/list` returns only
`name`/`description`/`inputSchema` — **no `annotations`, no `outputSchema`** (`263-275`);
`tools/call` wraps handler results as `{content, isError}` (`277-293`); per-IP budget 120 req/min
(`459-461`); `initialize.instructions` tells agents to start at `get_capabilities` (`252-258`).

---

## 2. What an agent can do with **no AI key** (cross-reference only)

21 of 23 tools need no AI provider at all. Only these two do:

| Tool | Slot | Failure text when absent |
|------|------|--------------------------|
| `generate_design` | text | operator: "requires an AI provider configured on the server…" (`tools.ts:520-521`); user rail: "save your own in Settings → AI providers…" (`518-519`) |
| `vision_ground` | vision | operator: "requires a vision-slot provider…" (`1282-1283`); user rail: "needs a vision-capable provider…" (`1280-1281`) |

Both failures are actionable (they name the non-AI alternative), which is good practice. Non-AI
runtime requirements worth knowing: `export_design format:"png"` needs `sharp` on a Node runtime
(`1128-1131`, fails cleanly on Workers); `add_image` needs outbound HTTP + the SSRF guard (`262`);
every design tool needs `DATABASE_URL`. `animate_page` is *not* an AI tool despite the "magic"
name — `magicAnimatePage()` is deterministic (`1079`).

> Cross-reference only: the authoritative AI/non-AI mode matrix is owned by another agent in
> `docs/MCP-AND-AI-MODES.md`. This audit records per-tool dependency, nothing more.

---

## 3. Concrete inconsistencies (the audit table)

### 3.1 High — an agent cannot detect these from the response

| # | Field | Inconsistency (evidence) | Recommended fix |
|---|-------|--------------------------|-----------------|
| H1 | `x`, `y` | **px** in every `add_*` tool (`622-623`, `688-689`, `737-738`, `775-776`, `850-851`, `909-910`) but **0–1 page fractions** in `comment_on_design` (`1167-1168`, `1187-1188`) — the exact "same name, different unit" trap. | Rename the comment anchors to `anchor_x` / `anchor_y` (keep `x`/`y` as deprecated aliases for one release) and repeat "fraction of page width/height" in the description. |
| H2 | `page` (out of range) | Silently **clamped**, never rejected: `617`, `662`, `731`, `768`, `844`, `905`, `941`, `979`, `1011`, `1075`, `1180`. Asking for page 5 of a 2-page design edits page 1 and answers `ok: true`. | Fail with `page 5 is out of range — this design has 2 pages (0..1)`, or at minimum echo `page: <resolved index>` in every summary (some already do, e.g. `633`). |
| H3 | `fontFamily` validation vs `list_fonts` | `list_fonts` advertises 369 catalog families **plus operator site fonts** (`1341-1352`), but `add_text` only accepts `FONTS` members and silently substitutes **`Poppins`** (`615`); `update_element` substitutes **`Inter`** (`1515`). A site font is accepted by the catalogue and rejected by both writers. | Validate against `FONTS ∪ await getSiteFonts()` in both places; on mismatch, fail with the closest valid family instead of substituting. |
| H4 | AI font list | `generate_design` offers the model only `FONTS.slice(0, 24)` (`529-531`) while `list_fonts` offers 369+; `normalizeGeneratedDesign` then coerces any other family to `Poppins` (`1608`). | Include the site fonts and the full catalogue (or a curated 60) in the generation prompt, and report `coercedFonts` in the result. |
| H5 | Missing element / wrong page | `update_element` and `delete_element` both surface the generic `Nothing to change — check your arguments (page index, element id…)` (`584`) — the agent cannot tell "no such element" from "right element, wrong page". | Distinct errors: `element "e1" not found on page 0` + `it exists on page 2` (a cheap index scan makes the second clause possible). |
| H6 | `export_design` response shape | One page → **raw SVG text** (`1121`); several pages → JSON `{pages:[{index,svg}]}` (`1122`); `format:"png"` + `page:"all"` silently exports only the **first 3** pages (`1134`) and the text block does not say so (`1146`). | Always return the JSON envelope for svg, or document the two shapes in the description; state the 3-page png cap in both the description and the returned text. |
| H7 | `SERVER_VERSION` | `get_capabilities` reports `version: "0.6.1"` (`tools.ts:34`, `1368`) while `package.json` is `0.36.4` — the capability report is the first thing agents read, and it is 30 minor versions stale. | Derive the version from `package.json` (build-time constant) so the report cannot drift. |
| H8 | Destructive op has no hint | `delete_design permanent:true` is irreversible (`1030`, `1046-1049`) yet no tool carries MCP `annotations` (`server.ts:263-275`) — no `destructiveHint`, no `readOnlyHint`, no `outputSchema` anywhere. | Add `annotations: {readOnlyHint, destructiveHint, idempotentHint}` per tool (7 tools are pure reads, plus `export_design`) and `outputSchema` where the shape is stable. |

### 3.2 Medium — silent coercion, unit drift, naming drift

| # | Field | Inconsistency (evidence) | Recommended fix |
|---|-------|--------------------------|-----------------|
| M1 | `width` | Box width in px for shapes/images/tables/charts (`690`, `739`, `773`, `847`) but **line length** when `shape:"line"` (`673`), where `height` is forced to `0` (`674`); ignored entirely when `create_design` is given a `template_id` (`472-473`); "width of the page the screenshot depicts" in `vision_ground` (`1262`). | Document per-tool semantics in the schema; for `line` accept a `length` alias; warn when `create_design` ignores `width`/`height`. |
| M2 | `color` vs `fill` | `add_text` takes **`color`** (`603`) while `add_shape` (`651`), `set_background` (`930`) and `update_element` patches (`1474`) take **`fill`**; chart series take `color` (`810`). | Accept both spellings everywhere (documented alias), or standardise on `fill` and keep `color` as an alias. |
| M3 | Colour validation | Strict `#RRGGBB` (`100`, `119-121`) everywhere **except** chart series colours, which accept 3–8 hex digits (`859`). | One shared `asHexColor` helper; if short/8-digit forms stay chart-only, say so in the schema. |
| M4 | snake_case vs camelCase | `add_chart` takes `bar_mode`, `show_grid`, `show_values`, `show_legend` (`816-821`) but the `update_element` patch for the same element expects `barMode`, `showGrid`, `showValues`, `showLegend` (`1416`, `1507-1511`). Same tool family, two spellings. | Accept both spellings in `add_chart` (cheap: a 4-key alias map) and document camelCase as canonical. |
| M5 | `page` in output | `list_comments` returns `page: t.pageId` — a **page id string** (`1235`) — while every other tool uses `page` for a 0-based index (`633`, `699`, `743`, …). | Rename to `pageId` and add `pageIndex` (resolve via the pages array). |
| M6 | `kind` | Two unrelated enums share the name: background type in `set_background` (`929`) and chart type in `add_chart` (`798`). | Rename `set_background.kind` → `background` (or `type`), keep `kind` as an alias. |
| M7 | Degrees | `curve` is **−180..180** (`606`, `1453`); `angle` is **0..360** (`933`, `950`); `rotation` in patches is normalised to **0..360** (`1444`), so `rotation: -90` becomes `270` with no notice. | Document each range in its description; keep `rotation` sign-preserving in the stored patch and normalise only for display. |
| M8 | Fraction vs percent | In one `update_element` patch: `opacity` 0–1 (`1447`), `filterIntensity` 0–100 (`1485`), `brightness`/`contrast`/`saturation` **−100..100** (`1482`); `add_chart.hole` is a 0–0.85 ratio (`817`). | State the scale in every description ("0..1", "−100..100", "0..100 %"); consider `*_pct` suffixes for percent fields. |
| M9 | Invalid-value fallbacks | Silent and **different per tool**: fontFamily → `Poppins` (`615`) vs `Inter` (`1515`); `fill` → `#000000` in patches (`1474`) vs `#1F2226` in `add_text` (`628`) vs `#00C4CC` in `add_shape` (`692`). An invalid hex silently recolours an element black. | Reject invalid enum/hex values, or return `applied` + `warnings: ["fontFamily 'X' is not available; used 'Y'"]` (the summary already returns `applied` at `990`). |
| M10 | `align` | `add_text` allows `left|center|right` (`605`) but patches allow `left|center|right|justify` (`1519`) — `justify` cannot be set at creation. | Add `justify` to `add_text` (and to `generate_design`'s prompt at `538`) or drop it from patches. |
| M11 | Text caps | Four different limits for "text": `add_text` 400 (`612`), patch 500 (`1458`), AI generation 300 (`1603`), table cells 60 (`1629`); embed title 80 (`913`). | One documented default (500) plus explicit `maxLength` in each schema. |
| M12 | `design_id` docs | Only 2 of the 17 tools that take `design_id` describe it (`398`, `1029`); the other 15 are bare `{type:'string'}` (e.g. `431`, `595`, `644`). | Add the same one-line description everywhere ("Design id from search_designs / create_design"). |
| M13 | `list_fonts.count` | `count` = `FONTS.length + site.length` (`1341`) but `fonts` holds only the catalog (`1342`) → `count !== fonts.length` whenever site fonts exist. | `count: fonts.length` plus `siteFontCount`. |
| M14 | Truncation is invisible | `list_templates` take 60 (`340`), `search_designs` take 40 (`373`), `get_design` 30 text lines (`420`), `list_comments` take 100 (`1224`) — no `truncated`/`total` in any response. | Add `truncated: boolean` (+ `total` where cheap). |
| M15 | `add_image.url` | Documented as "Public **https** image URL" (`713`) but `isHttpsUrl` accepts `http:` too (`131-139`). | Either enforce https or document http(s). |
| M16 | `vision_ground` size | Message says "max ~6 MB" (`1273`) while the check is 8 MB (`8 * 1024 * 1024`, same line). | Say 8 MB, and add a `maxLength`/content-size note to the schema. |
| M17 | `add_table` / `add_embed` geometry | `add_table` has no `height` (rowHeight fixed at 44, `780`); `add_embed` has no `width`/`height` (fixed 340×214, `909-912`) — every other `add_*` tool takes both. | Add the params (`height` → rowHeight; embed `width`/`height`) or state "fixed" in the description. |
| M18 | `add_image.height` | Supplying only `height` has **no effect**: `dispH` is derived from `dispW` (`734-735`). | Derive `dispW` from `height` when `width` is absent, or document it. |
| M19 | `list_templates.category` | Enum in the schema (`328`) but unvalidated in the handler (`333-336`) → an unknown category yields `{count: 0}` with no error. | `asEnum(...)` + fail with the allowed list (the pattern already used at `660`). |
| M20 | Numeric patch fallthrough | Any whitelisted number not handled explicitly is clamped **0..5000** (`1523`) → `letterSpacing` can never be negative, `lineHeight` can be 5000. | Per-key clamps (`letterSpacing` −20..200, `lineHeight` 0.5..5). |
| M21 | Chart font patch | `CHART_KEYS` omits `fontFamily` (`1416`) although `ChartElement` has one (`src/lib/types.ts:413`) and `TABLE_KEYS` includes it (`1413`) → a chart's font cannot be changed via `update_element`. | Add `fontFamily` (and `fontSize`, already present) to `CHART_KEYS`. |
| M22 | `get_capabilities` honesty | Uses `hasProvider()` = `resolveSlot('text') !== null` (`tools.ts:1365`, `src/lib/ai/provider.ts:320-322`), while `generate_design` additionally needs a constructible client (`getClientForSlot`, `provider.ts:509-519`, returns null on init failure) → "available (generate_design works)" (`1370`) can be wrong. | Probe with `getClientForSlot('text')` or label the field "configured" instead of "works". |

### 3.3 Low — polish

| # | Item | Evidence | Fix |
|---|------|----------|-----|
| L1 | "Design not found" has two spellings | `Design "<id>" was not found.` (`404`, `580`, `1041`, `1048`, `1052`, `1106`, `1178`) vs `Design not found.` (`436`, `1220`) | one `designNotFound(id)` helper |
| L2 | "must not be empty" casing differs by param | `text must not be empty.` (`613`) / `body must not be empty.` (`1176`) / `patch must contain at least one property.` (`977`) / `design_id is required.` (`1036`) | quote the field: `` `text` must not be empty `` |
| L3 | Only `add_text` documents `page` | `0-based page index (default 0)` at `596`; the other 11 `page` params are bare (`645`, `712`, `755`, `797`, `892`, `928`, `968`, `1003`, `1065`, `1166`, `1098`) | copy the description to every `page` property |
| L4 | Default `fontSize` differs when invalid | `add_text` 48 (`625`) vs patch 32 (`1450`) | document both, or align |
| L5 | `strokeWidth` default differs by shape | line 6, min 1 (`681`) vs shapes 0, min 0 (`694`) | document ("line strokes default to 6 px") |
| L6 | `stroke` default is not a hex | `asHex(args.stroke, 'transparent')` (`693`) — the fallback is a CSS keyword, so "Hex border color" (`652`) is only true for user input | document `transparent` as the default |
| L7 | `export_design.page` schema type | `type: ['number','string']` (`1098`) — array-valued `type` is JSON Schema draft-06+; some client zod-bridges reject it | `anyOf:[{type:'number'},{type:'string',enum:['all']}]` or a separate `all_pages` flag |
| L8 | Name defaults differ | `Agent design` (`461`) vs `Generated design` (`550`) | fine, but document both |

---

## 4. Error-message catalogue (verbatim, with line refs)

| Condition | Message | Line |
|-----------|---------|------|
| design missing (most tools) | `Design "<id>" was not found.` | 404, 580, 1041, 1048, 1052, 1106, 1178 |
| design missing (2 tools) | `Design not found.` | 436, 1220 |
| design has no pages | `This design has no pages yet — call it once via the editor (or create_design from a template) so a page exists.` | 582 |
| nothing matched a mutation | `Nothing to change — check your arguments (page index, element id…).` | 584 |
| empty patch | `patch must contain at least one property.` | 977 |
| empty text / comment | `text must not be empty.` / `body must not be empty.` | 613 / 1176 |
| missing design_id | `design_id is required.` (only `delete_design`) | 1036 |
| bad chart kind | `kind must be one of bar | line | donut | scatter.` | 828 |
| bad embed url | `url must be a valid http(s) URL.` | 903 |
| image fetch | `Only http(s) image URLs are allowed.` / `Fetch failed with HTTP <n>.` / `Unsupported content type "<t>" — expected an image.` / `Image exceeds the 8 MB cap.` | 261, 266, 269, 272+274 |
| vision input | ``Provide a PNG/JPEG/WebP dataURL screenshot in `image`.`` / `Screenshot too large — max ~6 MB.` | 1271, 1273 |
| AI provider absent | `generate_design requires an AI provider configured on the server…` / `vision_ground requires a vision-slot provider…` | 520-521, 1282-1283 |
| rate limit (both AI tools) | `Rate limit reached — try again in a minute.` | 525, 1287 |
| unparseable AI/vision reply | `The AI reply was not parseable JSON after one retry. Try rephrasing the brief.` / `The vision reply was not parseable JSON. Try a cleaner screenshot.` | 547, 1320 |
| runtime failure | `Generation failed: …` / `Vision grounding failed: …` / `PNG rasterization failed: …` | 567, 1327, 1151 |
| png unavailable | `PNG export needs a Node server — the sharp rasterizer is unavailable on this runtime…` | 1130 |
| template missing | `Template "<ref>" was not found. Call list_templates for valid ids.` | 467 |
| unknown tool (transport) | `Unknown tool "<name>". Call tools/list for the available tools.` | `server.ts:283` |
| handler throw (transport) | `Tool execution failed: <message>` (200-char cap, no stack traces) | `server.ts:290` |

Positive notes: every AI/vision failure names the non-AI alternative; stack traces never reach the
wire (`server.ts:288-292`); both AI tools share one rate-limit message.

---

## 5. Naming/shape summary (the one-screen view)

| Concept | Spellings in use | Where |
|---------|------------------|-------|
| design identifier (input) | `design_id` | all 17 design tools |
| design identifier (output) | `design_id` | `479`, `486`, `556`, `1049`, `1116`, `1206` |
| element identifier | `element_id` | `633`, `699`, `743`, `784`, `875`, `916`, `990`, `1015` |
| everything else in outputs | camelCase (`pageCount`, `editUrl`, `fromTemplate`, `naturalWidth`) | `353`, `384-386`, `479`, `743` |
| chart flags (input) | snake_case `bar_mode`, `show_grid`, `show_values`, `show_legend` | `816-821` |
| chart flags (patch) | camelCase `barMode`, `showGrid`, `showValues`, `showLegend` | `1416`, `1507-1511` |
| text colour | `color` (add_text) / `fill` (patches, shapes) | `603` / `651`, `1474` |
| page selector | `page` (0-based index) / `"all"` (export) / page-id string (comments output) | `1098`, `1110`, `1235` |

---

## 6. Verification performed

- Read `src/lib/mcp/tools.ts` **in full** (1–1663) and `src/lib/mcp/server.ts` **in full** (1–461);
  every citation above was re-checked against the source at `eb11123`.
- No MCP file was modified. No test, build, or git command touched the MCP surface.
- Targeted test run (the only suite executed): `npx vitest run src/lib/svg-export-fonts.test.ts` →
  **6 passed / 6** (see §7).

---

## 7. Companion change: `collectReferencedFontFamilies()` (export quality)

`export_design` already documents the caveat — *"text uses font-family references — viewers fall
back gracefully"* (`tools.ts:1092`) — but nothing let a caller **name** the families a document
needs. `src/lib/svg-export.ts` now ends with one added pure helper (appended after
`downloadSVG`, lines **923-983**; the function itself is **963-983**):

```ts
export function collectReferencedFontFamilies(doc: { pages: PageData[] }): string[]
```

- Returns the `fontFamily` names a document references by name (text, table, chart, including
  elements nested in groups) — deduped, codepoint-sorted, values verbatim (a CSS stack such as
  `Inter, sans-serif` is one entry). Hidden elements count; only `children`/`elements` containers
  are walked, so stray payload keys cannot pollute the result.
- **Pure:** read-only (no field is rewritten), no DOM/canvas, no I/O, no randomness.
- **No sanitization or escaping behaviour changed.** The first 922 lines of `src/lib/svg-export.ts`
  are byte-identical to the pre-change file (verified by hashing the reconstructed original against
  the current prefix — SHA-1 `c36d21f5d12ae8aca6fc93cc41b7c20c6848c49a` for both); the change is
  61 appended lines. `sanitizeExportDocument`, `stripAttrBreakout`, `esc`, `safeHref`,
  `sanitizePathData` and `exportPageToSVG` are untouched, and the new function is never called by
  the exporter, so SVG output is bit-for-bit what it was.
- Tests: `src/lib/svg-export-fonts.test.ts` — custom families across text/table/chart/group;
  default-only documents (`['Inter','Poppins']`) and a text-free document (`[]`); hidden elements;
  an **RTL** case (joined-letter Arabic + custom family) asserting the family is returned, the
  document is deep-equal and deep-frozen (any write would throw), the string keeps its code points
  with no presentation forms (U+FE70–U+FEFF), and the export still carries the text verbatim with
  `direction="rtl"`; and byte-identical SVG before/after/without the helper.
- **Suggested MCP follow-up (not implemented — outside this audit's ownership):** have
  `export_design` (and `get_design`) return `referencedFonts` from this helper so an agent can warn
  "this SVG needs Playfair Display installed" before the user opens a fallback-rendered file.

---

## 8. Recommended order of work

1. **H2 + H5** (silent page clamp + ambiguous "Nothing to change") — these cause wrong-page edits
   that look successful.
2. **H3 + H4** (font validation vs `list_fonts`, 24-font AI prompt) — directly tied to the
   international "fonts fall back" report.
3. **H1 + M2 + M4** (fraction vs px anchors; `color`/`fill`; snake/camel chart flags) — pure
   schema/alias work, no behaviour risk.
4. **H7 + H8** (stale version, missing annotations) — small, high trust value.
5. Everything else in §3.2/§3.3 as touch-ups.
