import { test, expect, type Page } from '@playwright/test'

/**
 * v0.31.4 (issue #125): dragging an image resize handle must persist
 * the new dimensions.
 *
 * The inner Konva bitmap used to register under the same element id as
 * the outer Group; after any re-render the Transformer attached to the
 * BITMAP, whose transform-end fired with local (x=0, scale=±flip)
 * geometry — the resize looked right on screen but the store patch
 * carried the old box, so the saved document kept the old dimensions.
 *
 * Acceptance (the reporter's repro): move the image (forces the
 * re-render that flips the registration), drag the bottom-right
 * resize handle, save, and the document carries the grown box.
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

// an 8×8 solid-red PNG (75 bytes) — same fixture the filters spec uses
const RED_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC'

const IMG = {
  id: 'img1',
  type: 'image',
  name: 'resize target',
  x: 360,
  y: 220,
  width: 240,
  height: 180,
  rotation: 0,
  opacity: 1,
  locked: false,
  visible: true,
  src: `data:image/png;base64,${RED_PNG_B64}`,
  radius: 0,
  naturalWidth: 8,
  naturalHeight: 8,
  brightness: 0,
  contrast: 0,
  saturation: 0,
}

async function createDesign(page: Page): Promise<string> {
  const res = await page.request.post(`${BASE}/api/designs`, {
    data: { name: 'image-resize-persist', width: 1080, height: 720, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [IMG] }] },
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

/** map a design-space rect to viewport coordinates (fit-to-screen centres the page) */
function designRectToViewport(
  box: { x: number; y: number; width: number; height: number },
  designW: number,
  designH: number,
  rect: { x: number; y: number; width: number; height: number },
) {
  const s = Math.min(box.width / designW, box.height / designH)
  const ox = box.x + (box.width - designW * s) / 2
  const oy = box.y + (box.height - designH * s) / 2
  return { s, x: ox + rect.x * s, y: oy + rect.y * s, width: rect.width * s, height: rect.height * s }
}

async function fetchImg(page: Page, designId: string): Promise<{ width: number; height: number; x: number; y: number }> {
  const doc = await (await page.request.get(`${BASE}/api/designs/${designId}`)).json() as { pages: { elements: Record<string, unknown>[] }[] }
  const img = doc.pages[0].elements.find((e) => e.id === 'img1')!
  return { width: img.width as number, height: img.height as number, x: img.x as number, y: img.y as number }
}

test('dragging an image resize handle persists the new dimensions (issue #125)', async ({ page }) => {
  test.setTimeout(150_000)
  const designId = await createDesign(page)
  await openEditor(page, designId)
  await page.waitForTimeout(1_000)

  const canvas = (await page.getByLabel('Design canvas').boundingBox())!

  // 1. select the image by its centre
  const v = designRectToViewport(canvas, 1080, 720, { x: IMG.x, y: IMG.y, width: IMG.width, height: IMG.height })
  await page.mouse.click(v.x + v.width / 2, v.y + v.height / 2)
  await expect(page.getByLabel('Selected element common controls')).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(400)

  // 2. MOVE the image (the reporter's step 1 — the re-render that used
  //    to flip the node registration onto the bitmap)
  await page.mouse.move(v.x + v.width / 2, v.y + v.height / 2)
  await page.mouse.down()
  await page.mouse.move(v.x + v.width / 2 + 30, v.y + v.height / 2 + 20, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(600)

  // 3. re-measure (it moved) and drag the bottom-right resize handle
  //    outward — the Transformer anchor sits at the element corner
  //    (plus ~4px padding); grab just inside the corner
  const v2 = designRectToViewport(canvas, 1080, 720, { x: IMG.x + 30, y: IMG.y + 20, width: IMG.width, height: IMG.height })
  const hx = v2.x + v2.width - 2
  const hy = v2.y + v2.height - 2
  await page.mouse.move(hx, hy)
  await page.mouse.down()
  await page.mouse.move(hx + 55, hy + 40, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(600)

  // 4. save and read the DOCUMENT (the reporter: the saved doc kept
  //    the old 240×180 while the editor showed the resize)
  await page.keyboard.press('Control+S')
  await expect(page.getByText('Design saved', { exact: true })).toBeVisible({ timeout: 15_000 })
  const after = await fetchImg(page, designId)
  expect(after.width, `width must grow past ${IMG.width} (got ${after.width})`).toBeGreaterThan(IMG.width + 30)
  expect(after.height, `height must grow past ${IMG.height} (got ${after.height})`).toBeGreaterThan(IMG.height + 20)

  // 5. reopen — the reloaded editor renders the saved box (the doc is
  //    the source of truth; this is the reporter's "reopen it" step)
  await page.goto(`/design/${designId}`)
  await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
  const reopened = await fetchImg(page, designId)
  expect(reopened.width).toBe(after.width)
  expect(reopened.height).toBe(after.height)
})
