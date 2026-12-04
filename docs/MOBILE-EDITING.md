# Mobile editing M1+M2 — touch-first editing and bottom-sheet properties (v0.35.0)

> **Status:** shipped 4 December 2026, on the project's own cadence (unfunded).
> **Scope:** ROADMAP §4.1, the displaced v0.16 block's first two epics —
> the last unchecked README promise.
> **Funding boundary:** the pending NLnet application's WP3 lists
> "M1 + M2 + M3". With M1/M2 shipped unfunded, the funded remainder is
> **M3 (gesture polish) plus the responsive-layout verification audit** —
> no deliverable is funded twice. If NLnet is awarded, WP3 executes that
> remainder; the application layer's WP3 text should be reconciled at
> submission time.

## What shipped

### M1 — touch-first editing

- **Touch-sized selection chrome.** Transformer anchors grow from the
  canva-measured 10px to 24×24 screen px whenever the device's primary
  pointer is coarse (`matchMedia('(pointer: coarse)')` through a
  `useSyncExternalStore` hook, `use-touch.ts` — the same pattern as
  `use-mobile`). 24px meets WCAG 2.5.8 (Target Size, Minimum, AA);
  rotation-handle offset and selection padding scale with it. The
  signal is viewport-agnostic: a narrow desktop window keeps mouse
  chrome, a tablet in landscape gets touch chrome.
- **Transformer chrome is absolute, not zoom-scaled (bug fixed).**
  Konva's Transformer overrides `getAbsoluteTransform` to ignore its
  ancestors — it renders anchors, border and padding in absolute stage
  px whatever the surrounding zoom group does. The pre-v0.35 props
  divided every chrome value by zoom, double-compensating: at fit zoom
  0.29 the "10px" anchors were actually 34.6 screen px, and Konva's
  corner rotate zones (`anchorSize × 2`) were 69 screen px squares —
  invisible surfaces that swallowed taps far outside a selected
  element, so tapping near a selection could never deselect. v0.35
  passes plain screen px, which also finally gives mice the true
  10px handles at every zoom.
- **Double-tap zoom (canva-mobile toggle).** Double-tapping empty
  canvas below 100% zooms to exactly 100% anchored at the tap point
  (the same anchor math as the pinch handler, factored into
  `anchoredPan`); at/above 100% it returns to the fit view.
  Double-tap on an element remains text editing (unchanged).
- **Long-press context menus.** A 480ms press with under 12px movement
  fires the existing right-click menu — element presses select the
  element first (right-click parity), empty presses get the page menu.
  The element under the press resolves by climbing to the outermost
  node named `cv-element` (nested group children resolve to their
  top-level group; Transformer anchors resolve to nothing — pressing a
  handle is not pressing the element, matching desktop right-click).
  Movement beyond the slop, finger lift, or a second finger cancels the
  press. A gesture lock freezes pan/pinch while the menu is open, and a
  timestamp guard absorbs Android's synthesized `contextmenu` event so
  no double menu appears.
- **Context-menu touch dismissal.** The menu now listens for outside
  `touchstart` — taps on the Konva canvas never synthesize `mousedown`
  (touchstart is preventDefaulted), so before this the menu could not
  be dismissed by tapping outside on a phone.
- **Widened line hit areas.** Line and freehand-stroke elements raise
  their hit-stroke floor from 14 to 44 page-px on coarse pointers —
  roughly 3× the tappable band at phone fit zoom. Deliberately not
  zoom-scaled: a zoom-exact value would need a zoom prop on every
  memoized `ElementNode` and the whole canvas would re-render each
  pinch frame. The zoom-exact 24-screen-px target is M3 polish.

### M2 — bottom-sheet properties

Selecting an element on phones now shows the full contextual toolbar
as a bottom sheet: grab handle, typed element title (Rectangle, Line,
3 selected…), close button, and the toolbar content in a wrap layout
with 40px targets — replacing the v0.1-era single-row horizontal
scroll, which put ~40 icon controls in one 56px off-screen scroll row.
The sheet caps at 46vh and scrolls internally; popovers keep opening
upward (the `ToolbarPopover` space logic already flips above the
trigger when near the viewport bottom). The canvas stays interactive —
no backdrop: tapping empty canvas deselects (existing touch behaviour)
and the sheet follows the selection away; the X button does the same
explicitly.

## Decisions and disclosed limitations

- **Pointer, not viewport.** Chrome sizing keys off the primary
  pointer's coarseness, not screen width — a mouse user on a narrow
  window keeps precise 10px handles; a tablet gets touch handles in
  any orientation.
- **Handle size is unit-pinned, not pixel-asserted in e2e.** The e2e
  suite proves the gestures (real taps, a real held press, the wrap
  layout); the 24px size is pinned by unit tests against
  `selectionChrome()`, since Transformer anchors are canvas pixels with
  no DOM presence to measure.
- **Hit widening is a fixed floor, not zoom-exact** (the memoization
  trade-off above). At deep zoom-out the effective band shrinks below
  24 screen px; zoom-exact widening rides M3.
- **Long-press works on iOS and Android; Android's native long-press
  `contextmenu` event is deduped, not relied on.** Konva never sees
  iOS long-press as anything but our timer.
- **The `mobile` toolbar variant remains** (API-compatible) but the
  editor renders `sheet` on phones; `topbar` is untouched for desktop.
- **Tested on Chromium's Pixel 7 emulation** (hasTouch, coarse pointer,
  412×915). No physical-device lab yet — the M3 pass should include
  one if the grant lands.

## Acceptance evidence

- **Unit (vitest):** `src/lib/touch-gestures.test.ts` — 6 tests pin the
  long-press window/slop, the WCAG chrome sizes, the hit-floor ratio,
  the double-tap toggle thresholds, the anchor math and the slop circle.
- **E2E (Playwright, Pixel 7 touch context):**
  `tests/e2e/mobile-touch.spec.ts` — the sheet (wrap rows ≥ 2, 40px
  targets, typed title, close), tap-select round-trip, double-tap zoom
  toggle (fit → 100% → fit via the zoom control's label), long-press
  element menu (selects + Copy present + outside-tap dismissal),
  long-press page menu (Select all), and the thin-line widened hit
  band (a tap 5px off the stroke selects where the mouse-era ±2px band
  could not).
- **Gates:** typecheck, lint, vitest, production build — all green
  locally before push; CI runs the same four plus docker and the full
  e2e wall on the PR/merge.
