import { test, expect, type Page, devices } from '@playwright/test'

/**
 * v0.35 (M1+M2) — touch-first editing on phones.
 *
 * The displaced v0.16 mobile block's first two epics, locked in with
 * REAL browser touch (Pixel 7 context: hasTouch, isMobile, coarse
 * primary pointer):
 *
 *   M1 — 24px selection chrome is a unit-pinned decision
 *        (lib/touch-gestures.test.ts); here the gestures themselves are
 *        proven: double-tap zoom toggle, long-press context menus, and
 *        the widened hit area of thin lines.
 *   M2 — the bottom-sheet properties: wrap layout, typed title, 40px
 *        targets, close.
 *
 * Locators are scoped to the MAIN canvas stage — the PageBar renders
 * page thumbnails as their own Konva stages, so bare `.konvajs-content`
 * matches several. Long-press dispatches TouchEvents on the content
 * element (touchscreen.tap can't hold); everything else is
 * page.touchscreen.tap, the real input pipeline.
 */

const ZOOM_BTN = { name: 'Zoom options' }

/** the main canvas stage's Konva content element (first in the main
 *  area's DOM — PageBar thumbnails come after) */
function mainStage(page: Page) {
  return page.locator('main[aria-label="Design canvas"] .konvajs-content').first()
}

async function openEditor(page: Page) {
  await page.goto('/')
  // hide the dev tools indicator (see panels-responsive.spec.ts)
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' })
  await page.getByRole('button', { name: /start designing/i }).first().click()
  await page
    .locator('section:has(h2:text("Start a new design")) [aria-label^="Create "]')
    .first()
    .click()
  await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 30_000 })
}

/** open a rail panel, tap a tile, close the panel — addElement
 *  auto-selects, so the properties sheet is live afterwards */
async function addViaRail(page: Page, rail: string, tile: string, tab?: string) {
  await page.getByRole('button', { name: rail }).tap()
  if (tab) await page.getByRole('tab', { name: tab }).tap()
  await page.getByRole('button', { name: tile }).tap()
  await page.getByLabel('Close panel').tap()
}

/** viewport centre of the main canvas — fit-to-screen centres the page
 *  in it, so this is the page centre (and where added elements land) */
async function canvasCenter(page: Page) {
  const box = (await mainStage(page).boundingBox())!
  return { cx: box.x + box.width / 2, cy: box.y + box.height / 2 }
}

/** a point ON the page but clear of the centre (added elements), the
 *  selection chrome, and the bottom sheet (which rises to ~46vh). On
 *  the page rather than off it — Konva fires dbltap only on shapes
 *  (page-bg), never on the empty stage */
async function emptyPagePoint(page: Page) {
  const { cx, cy } = await canvasCenter(page)
  return { x: cx, y: cy - 130 }
}

/** hold a touch for 700ms (LONG_PRESS_MS is 480) on the main stage,
 *  then lift */
async function longPressAt(page: Page, x: number, y: number) {
  const press = (phase: 'touchstart' | 'touchend') =>
    page.evaluate(
      ({ x, y, phase }) => {
        const el = document.querySelector('main[aria-label="Design canvas"] .konvajs-content') as HTMLElement
        const t = new Touch({ identifier: 7, target: el, clientX: x, clientY: y })
        el.dispatchEvent(
          new TouchEvent(phase, {
            touches: phase === 'touchstart' ? [t] : [],
            changedTouches: [t],
            bubbles: true,
            cancelable: true,
          }),
        )
      },
      { x, y, phase },
    )
  await press('touchstart')
  await page.waitForTimeout(700)
  await press('touchend')
}

async function touchPage(browser: import('@playwright/test').Browser) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'] })
  const page = await ctx.newPage()
  await openEditor(page)
  return { ctx, page }
}

test('M2: selection opens the bottom-sheet properties — wrap layout, typed title, 40px targets, close', async ({ browser }) => {
  const { ctx, page } = await touchPage(browser)
  try {
    // the TEXT toolbar is the control-dense case: font + size + B/I/U/S +
    // case + align + spacing + colour + effects — the wrap must be visible
    await addViaRail(page, 'Text', 'Add a heading')
    const sheet = page.getByTestId('mobile-props-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('heading', { name: 'Text' })).toBeVisible()

    // the sheet toolbar wraps: the dense toolbar paints in MULTIPLE rows
    const rows = await page.locator('.cv-sheet-tools .cv-tbtn').evaluateAll((els) => [
      ...new Set(els.map((el) => Math.round(el.getBoundingClientRect().y))),
    ])
    expect(rows.length).toBeGreaterThanOrEqual(2)

    // the layout mode is wrap for ANY selection (not just dense ones)…
    const layout = await page.locator('.cv-sheet-tools').evaluate((el) => ({
      wrap: getComputedStyle(el).flexWrap,
      sw: el.scrollWidth,
      cw: el.clientWidth,
    }))
    expect(layout.wrap).toBe('wrap')
    // …and it never scrolls horizontally (the old one-row bar did)
    expect(layout.sw).toBeLessThanOrEqual(layout.cw)

    // thumb-sized targets (WCAG 2.5.8 comfortable)
    const box = (await page.locator('.cv-sheet-tools .cv-tbtn').first().boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(40)

    // the contextual controls are the same surface desktop knows —
    // scoped to the sheet: the topbar renders its own (CSS-hidden)
    // copy in the banner, which would trip strict mode
    const sheetTools = sheet.getByTestId('ctx-toolbar')
    await expect(sheetTools).toBeVisible()
    await expect(sheetTools).toHaveAttribute('aria-label', 'Selected element common controls')

    // close deselects (canva behaviour) and the sheet follows the
    // selection away
    await page.getByLabel('Close properties').tap()
    await expect(sheet).toBeHidden()
    await expect(sheetTools).toBeHidden()
  } finally {
    await ctx.close()
  }
})

test('M2: tap-select reopens the sheet after tapping empty canvas', async ({ browser }) => {
  const { ctx, page } = await touchPage(browser)
  try {
    await addViaRail(page, 'Elements', 'Add Square')
    const sheet = page.getByTestId('mobile-props-sheet')
    await expect(sheet.getByRole('heading', { name: 'Rectangle' })).toBeVisible()
    const { cx, cy } = await canvasCenter(page)
    const empty = await emptyPagePoint(page)

    // tap empty canvas → deselect → sheet hides
    await page.touchscreen.tap(empty.x, empty.y)
    await expect(sheet).toBeHidden()

    // tap the element (page centre) → selection → sheet back
    await page.touchscreen.tap(cx, cy)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('heading', { name: 'Rectangle' })).toBeVisible()
  } finally {
    await ctx.close()
  }
})

test('M1: double-tap empty canvas toggles zoom — in to 100%, back to fit', async ({ browser }) => {
  const { ctx, page } = await touchPage(browser)
  try {
    const zoomBtn = page.getByRole('button', ZOOM_BTN)
    await expect(zoomBtn).toBeVisible()
    // a blank 1080×1080 page fits at well below 100% on a phone
    await expect(zoomBtn).not.toContainText('100', { timeout: 10_000 })

    const { x, y } = await emptyPagePoint(page)
    // two real taps inside Konva's 400ms dbl window → dbltap
    await page.touchscreen.tap(x, y)
    await page.touchscreen.tap(x, y)
    await expect(zoomBtn).toContainText('100')

    // the same double-tap at 100% returns to the fit view
    await page.touchscreen.tap(x, y)
    await page.touchscreen.tap(x, y)
    await expect(zoomBtn).not.toContainText('100')
  } finally {
    await ctx.close()
  }
})

test('M1: long-press an element opens its context menu and selects it; tapping outside closes', async ({ browser }) => {
  const { ctx, page } = await touchPage(browser)
  try {
    await addViaRail(page, 'Elements', 'Add Square')
    const { cx, cy } = await canvasCenter(page)

    await longPressAt(page, cx, cy)
    const menu = page.getByRole('menu', { name: 'Context menu' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Copy' })).toBeVisible()

    // right-click parity: the long-press also selected the element
    await expect(page.getByTestId('mobile-props-sheet')).toBeVisible()

    // a tap outside (empty canvas, away from the menu box) dismisses it
    await page.touchscreen.tap(30, 300)
    await expect(menu).toBeHidden()
  } finally {
    await ctx.close()
  }
})

test('M1: long-press empty canvas opens the page menu', async ({ browser }) => {
  const { ctx, page } = await touchPage(browser)
  try {
    const { x, y } = await emptyPagePoint(page)
    await longPressAt(page, x, y)
    const menu = page.getByRole('menu', { name: 'Context menu' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Select all' })).toBeVisible()
    await page.touchscreen.tap(30, 300)
    await expect(menu).toBeHidden()
  } finally {
    await ctx.close()
  }
})

test('M1: a thin line is tappable just off its stroke (widened hit area)', async ({ browser }) => {
  const { ctx, page } = await touchPage(browser)
  try {
    await addViaRail(page, 'Elements', 'Add Line', 'Lines')
    const sheet = page.getByTestId('mobile-props-sheet')
    await expect(sheet.getByRole('heading', { name: 'Line' })).toBeVisible()

    const { cx, cy } = await canvasCenter(page)
    // deselect first (the sheet's 46vh covers the line while selected)
    const empty = await emptyPagePoint(page)
    await page.touchscreen.tap(empty.x, empty.y)
    await expect(sheet).toBeHidden()

    // the line runs through the page centre; +5px below it is OUTSIDE
    // the mouse-era ±2px hit band but INSIDE the coarse ±6px band
    // (hitStrokeFloor 44 page-px at fit zoom ≈ 0.29)
    await page.touchscreen.tap(cx, cy + 5)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('heading', { name: 'Line' })).toBeVisible()
  } finally {
    await ctx.close()
  }
})
