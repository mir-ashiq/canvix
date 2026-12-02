import { test, expect, type Page } from '@playwright/test'

/**
 * v0.31.2 (issue #121): context-toolbar popovers must actually appear.
 *
 * The bug: ToolbarPopover anchored its `.cv-pop` panel with viewport
 * coordinates but positioned it `absolute` inside the toolbar row —
 * TopBar's `overflow-hidden` 56px strip clipped the panel away entirely
 * (and the wrapper's own offset shifted it far right of its trigger),
 * so clicking "Text alignment" highlighted the button while the menu
 * stayed invisible, hidden behind the toolbar. The fix made `.cv-pop`
 * fixed at z 80 (the `.cv-menu` layer) over a z-[70] backdrop —
 * globals.css and toolbar/popover-kit.tsx.
 *
 * The assertion that actually guards this: toBeVisible() passes for
 * overflow-clipped elements, and locator.click() can even succeed —
 * Playwright's scrollIntoViewIfNeeded scrolls the overflow:hidden
 * toolbar itself, bringing the clipped button into its 56px strip
 * (observed: the click landed and the doc saved while the panel was
 * invisible). So the spec hit-tests the panel with
 * document.elementFromPoint at its own center — a clipped or covered
 * panel is not the topmost element there and the check fails. Geometry
 * (panel inside the viewport) and the user journey from the issue
 * (select a text box, open the menu, see Left/Center/Right/Justify,
 * pick one, land it in the saved doc) complete the coverage. The
 * spacing popover rides the same ToolbarPopover and gets the same
 * hit-test treatment.
 *
 * Register budget: ZERO — anonymous anon-commons designs, same as
 * rich-text.spec.ts.
 */

interface TextDoc {
  align?: string
}

function textElement(id: string) {
  return {
    id,
    type: 'text',
    name: id,
    x: 90,
    y: 300,
    width: 900,
    height: 120,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    text: 'Alignment acceptance',
    fontSize: 64,
    fontFamily: 'Poppins',
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    uppercase: false,
    fill: '#1F2226',
    align: 'center',
    lineHeight: 1.4,
    letterSpacing: 0,
  }
}

async function createDesign(page: Page, elements: unknown[]): Promise<string> {
  const res = await page.request.post('/api/designs', {
    data: { name: 'toolbar-popovers', width: 1080, height: 720, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements }] },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
  return ((await res.json()) as { id: string }).id
}

async function openEditor(page: Page, designId: string) {
  await page.goto(`/design/${designId}`)
  // canvas first: the first cold visit triggers a burst of same-URL
  // dev reloads (Turbopack recompiles), each destroying the execution
  // context — adding the style tag before the app settles throws
  // "context destroyed" flakes
  await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
  for (let i = 0; i < 3; i++) {
    try {
      await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' })
      break
    } catch {
      await page.waitForTimeout(1_000)
    }
  }
}

/** single click at the canvas centre — selects the (full-width) text element */
async function clickText(page: Page) {
  const box = (await page.getByLabel('Design canvas').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

/** poll the saved doc — element updates persist asynchronously */
async function waitForAlign(page: Page, designId: string, id: string, want: string) {
  const deadline = Date.now() + 15_000
  for (;;) {
    const res = await page.request.get(`/api/designs/${designId}`)
    expect(res.status()).toBe(200)
    const doc = (await res.json()) as { pages: { elements: TextDoc[] }[] }
    const align = doc.pages[0].elements.find((e) => (e as { id?: string }).id === id)?.align
    if (align === want) return
    if (Date.now() > deadline) throw new Error(`align never became ${want} (last: ${align})`)
    await page.waitForTimeout(300)
  }
}

/**
 * THE clipping regression guard: the panel must be the topmost element
 * at its own centre. A panel clipped away by an ancestor's
 * overflow:hidden (issue #121) is not painted there — elementFromPoint
 * returns whatever covers the spot (its own backdrop, the canvas…).
 */
async function expectPanelHitTestable(page: Page) {
  const hit = await page.evaluate(() => {
    const pop = document.querySelector('.cv-pop')
    if (!pop) return { exists: false as const }
    const r = pop.getBoundingClientRect()
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return {
      exists: true as const,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      isTopmost: el === pop || (el ? pop.contains(el) : false),
      coveredBy: el && !pop.contains(el) ? `${el.tagName}.${(el.className || '').toString().slice(0, 50)}` : null,
    }
  })
  if (!hit.exists) throw new Error('popover panel (.cv-pop) not found')
  expect(hit.isTopmost, `panel is hit-testable at its centre (covered by: ${hit.coveredBy})`).toBe(true)

  // geometry: the whole panel sits inside the viewport
  const { rect } = hit
  expect(rect.y).toBeGreaterThanOrEqual(0)
  expect(rect.x).toBeGreaterThanOrEqual(0)
  expect(rect.x + rect.w).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(rect.y + rect.h).toBeLessThanOrEqual(page.viewportSize()!.height)
  return rect
}

test('text alignment menu opens clear of the toolbar and applies (issue #121)', async ({ page }) => {
  const designId = await createDesign(page, [textElement('t1')])
  await openEditor(page, designId)
  await clickText(page)

  const trigger = page.locator('[aria-label="Toggle text alignment"]')
  await expect(trigger).toBeVisible({ timeout: 10_000 })
  await trigger.click()

  // the four options from the issue report, in an actually-visible panel
  const panel = page.locator('.cv-pop')
  await expect(panel).toBeVisible()
  for (const name of ['left', 'center', 'right', 'justify']) {
    await expect(panel.getByRole('button', { name, exact: true })).toBeVisible()
  }
  const rect = await expectPanelHitTestable(page)

  // anchored to the trigger: opens below the toolbar, beside the button
  const triggerBox = (await trigger.boundingBox())!
  expect(rect.y).toBeGreaterThan(triggerBox.y)
  expect(Math.abs(rect.x - triggerBox.x)).toBeLessThan(120)

  // pick Justify — the choice lands in the SAVED doc (the full journey
  // from the issue report)
  await panel.getByRole('button', { name: 'justify', exact: true }).click()
  await waitForAlign(page, designId, 't1', 'justify')
})

test('the spacing popover (same ToolbarPopover) opens too', async ({ page }) => {
  const designId = await createDesign(page, [textElement('t1')])
  await openEditor(page, designId)
  await clickText(page)

  const trigger = page.locator('[aria-label="Advanced settings"]')
  await expect(trigger).toBeVisible({ timeout: 10_000 })
  await trigger.click()

  const panel = page.locator('.cv-pop')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('spinbutton', { name: 'Letter spacing' })).toBeVisible()
  await expectPanelHitTestable(page)
})
