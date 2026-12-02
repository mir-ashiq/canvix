import { test, expect, type Page } from '@playwright/test'

/**
 * v0.31.2 (issue #123): Magic Resize in place must persist the new
 * canvas dimensions.
 *
 * The bug: resizeDesign() updates width/height in the editor store and
 * relayouts the pages, but the autosave payload never carried the
 * dimensions and PUT /api/designs/[id] never persisted them — the save
 * that landed the repositioned elements left the row at the old size,
 * so the reopened canvas was 800×800 with elements at 1000×600
 * coordinates. The fix sends width/height with every save (Editor.tsx)
 * and the route persists them in the same design update (finite,
 * positive, rounded — like the creation route).
 *
 * Spec shape — the reporter's exact steps: an 800×800 design with a
 * rectangle, Magic Resize → custom 1000×600 → Resize, wait for the save
 * to succeed (the relaid rect coordinates appear in the saved doc),
 * then reload and assert the reopened canvas is 1000×600 and the
 * element keeps its resized position. The editor-side assertion
 * (canvas renders at the new size after reload) rides the server truth:
 * loadDesign reads width/height straight from the GET.
 *
 * Register budget: ZERO — anonymous anon-commons designs, same as
 * rich-text.spec.ts.
 */

function rectElement(id: string) {
  return {
    id,
    type: 'rect',
    name: id,
    x: 300,
    y: 300,
    width: 200,
    height: 200,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    fill: '#1F2226',
  }
}

async function createDesign(page: Page): Promise<string> {
  const res = await page.request.post('/api/designs', {
    data: { name: 'magic-resize-persist', width: 800, height: 800, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [rectElement('r1')] }] },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
  return ((await res.json()) as { id: string }).id
}

async function openEditor(page: Page, designId: string) {
  await page.goto(`/design/${designId}`)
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

test('Magic Resize in place reopens at the new canvas size (issue #123)', async ({ page }) => {
  const designId = await createDesign(page)
  await openEditor(page, designId)
  await page.waitForTimeout(1_200)

  // Magic Resize → custom 1000×600 → Resize
  await page.getByRole('button', { name: 'Magic Resize' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.locator('[aria-label="Custom width"]').fill('1000')
  await page.locator('[aria-label="Custom height"]').fill('600')
  await page.getByRole('button', { name: 'Resize', exact: true }).click()

  // wait for the save to succeed: the relaid rect coordinates appear in
  // the saved document (the old bug DID save the moved elements — only
  // the dimensions were lost)
  const deadline = Date.now() + 20_000
  let doc: { width: number; height: number; x: number; y: number } | null = null
  for (;;) {
    const res = await page.request.get(`/api/designs/${designId}`)
    expect(res.status()).toBe(200)
    const d = (await res.json()) as { width: number; height: number; pages: { elements: { id: string; x: number; y: number }[] }[] }
    const r1 = d.pages[0].elements.find((e) => e.id === 'r1')!
    doc = { width: d.width, height: d.height, x: r1.x, y: r1.y }
    if (doc.x !== 300 || Date.now() > deadline) break
    await page.waitForTimeout(300)
  }
  expect(doc.x, 'the resized element positions saved').not.toBe(300)

  // the dimensions rode the same save (issue #123's linchpin)
  expect(doc.width).toBe(1000)
  expect(doc.height).toBe(600)

  // reload — the reopened canvas is 1000×600 and keeps the layout
  await openEditor(page, designId)
  await page.waitForTimeout(800)
  const reloaded = await (await page.request.get(`/api/designs/${designId}`)).json() as { width: number; height: number; pages: { elements: { id: string; x: number; y: number }[] }[] }
  expect(reloaded.width).toBe(1000)
  expect(reloaded.height).toBe(600)
  const r1 = reloaded.pages[0].elements.find((e) => e.id === 'r1')!
  expect(r1.x).toBe(doc.x)
  expect(r1.y).toBe(doc.y)
})
