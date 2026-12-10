# Export options — transparent background & file-size control (issue #145)

**Date:** 10 Dec 2026 · **Requested by:** @joanscure (#145) · **Status:** shipped on `main`

## The request

The export dialog offered a resolution scale (1×/2×/3×) and nothing else. Two
Canva-parity options were missing:

1. **Transparent background** for PNG/WebP exports — logos, stickers and
   overlays without the white box the page background paints around them.
2. **File size / quality control** for raster exports — smaller files for the
   web, email and social, without re-sizing the design.
3. Each control should appear **only where it applies** (transparency for
   PNG/WebP, quality for JPG/WebP, neither for SVG/PDF).

## What shipped

### 1. `captureStage({ transparentBackground: true })`

`src/components/editor/canvas/canvas-bridge.ts` — the shared capture path (the
one every raster export and the thumbnail already use) can now skip the page
background rect (`name="page-bg"`) for the duration of the capture and restore
it right after, in the same `finally` that already restores the clip and grid
(the issue-#128 discipline: overlays never bake into captures, and the editor
itself is untouched).

Because the capture is a PNG/WebP encode of the elements layer, the alpha
channel survives: the corners where only the page background existed export at
alpha 0, the artwork stays fully opaque.

### 2. The per-format option table — `src/lib/export-options.ts`

A pure, DOM-free module (the `webp-plan`/`gif-plan` precedent — node-testable,
no Konva import):

- `formatSupports(format)` — `{ alpha, quality }` for every format in ONE
  place. The dialog renders its controls from this table; `run()` reads the
  same table. PNG/WebP have alpha; JPG/WebP have the quality lever; everything
  else (PDF, SVG, PPTX, MP4, GIF) offers neither control, and unknown formats
  fail closed.
- `QUALITY_PRESETS` — Low ("Small file", 0.6) / Medium ("Balanced", 0.8) /
  High ("Best quality", 0.94). **High is today's exact behaviour** (JPG 0.94,
  WebP `WEBP_QUALITY` 0.92) so the control is a pure opt-in — nobody's bytes
  silently change.
- `estimateRasterBytes()` + `formatEstimate()` — the honest size hint on
  every preset card: a model of the *encoder* (PNG ≈ raw RGBA × 0.45 DEFLATE;
  JPG/WebP a quality-shaped bits-per-pixel curve, WebP at 0.75× the JPG curve),
  rounded, never a promise.
- `backgroundIsOpaqueSolid()` — the helper the UI can use to notice when the
  page background is already transparent.

### 3. The dialog (`ExportDialog.tsx`)

- **PNG/WebP:** a "Transparent background" checkbox (unchecked by default)
  with a plain-language explanation. Checked → `captureStage` skips the page
  background.
- **JPG:** the quality cards render plus one line saying why there is no
  transparency toggle ("JPEG has no transparency — the page background is
  always flattened in.").
- **SVG/PDF/PPTX/GIF/MP4:** neither control renders (their existing option
  sets are untouched).
- The default preset is High for both lossy formats; a stale toggle can never
  leak into a JPG capture (`supports.alpha && transparentBg` gates it).

## Acceptance evidence

- **Unit:** `src/lib/export-options.test.ts` — 18 tests: per-format gating
  (including fail-closed on unknown formats), preset monotonicity, High =
  legacy bytes, estimate monotonicity and clamping, the human size strings.
- **Browser e2e:** `tests/e2e/export-options.spec.ts` — 2 tests:
  1. With the toggle on, a PNG of a white page + teal rect exports with
     alpha-0 corners and an opaque teal centre (pixel-scanned, the
     capture-overlays precedent); without the toggle the default export keeps
     the white background (corners opaque 255); the JPG card explains the
     flattening and the toggle disappears; SVG shows neither control.
  2. On an entropy-heavy design (80 rotated overlapping rects), JPG High
     exports strictly larger than JPG Low (`lowBytes < highBytes × 0.85`).
- **Regressions:** `webp-export` (one locator fixed — its "Download all
  pages" checkbox was matched positionally and the new toggle now comes first
  in the DOM; matched by accessible name now), `capture-overlays`,
  `gif-export`, `pptx-export`, `vector-pdf-export`, `qa-followups`,
  `v0110-smoke` (except the known local-sandbox audio capture flake —
  `mean_volume -91 dB`; that test does not touch any dialog control and its
  last three CI runs on `main` are green), `sound-gated` — all green.

## Decisions & disclosed limitations

- **Estimates, not measurements.** The dialog models the encoder from the
  pixel count and quality knob — it cannot run the artwork through the
  compressor before the user clicks. PNG estimates are deliberately
  conservative (over-estimate direction); real PNGs of flat art come out far
  smaller.
- **Transparency is all-or-nothing on the page background.** Per-element
  visibility is already the editor's own capability; the export option only
  decides whether the page's background rect paints.
- **The old JPG/WebP fixed qualities are the High presets.** No shipped
  export changes behaviour unless the user picks a smaller one.
- **GIF transparency is untouched** — the single-color transparency path is
  a separate, existing capability with its own option set.
