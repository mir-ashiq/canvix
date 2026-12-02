import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

/**
 * v0.31.4 (issue #128): selection chrome and the editor grid must not
 * bake into raster captures.
 *
 * captureStage() used to rasterize the whole Konva stage — including
 * the interaction layer (Transformer handles + purple selection
 * border + snap guides) and the grid lines under the artwork. Both
 * the saved Recent-designs thumbnail and every raster export (PNG/
 * JPG/WebP) share that one capture path.
 *
 * Acceptance: with the grid ON and an element SELECTED, the exported
 * PNG contains zero grid-gray and zero selection-purple pixels, and
 * a thumbnail is still captured. The editor keeps its overlays.
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

function rectElement(id: string): Record<string, unknown> {
  return {
    id,
    type: 'rect',
    name: id,
    // centred in the 1080×720 design so the canvas centre is on it
    x: 440,
    y: 290,
    width: 200,
    height: 140,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    fill: '#1F2226',
  }
}

async function createDesign(page: Page): Promise<string> {
  const res = await page.request.post(`${BASE}/api/designs`, {
    data: { name: 'capture-overlays', width: 1080, height: 720, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [rectElement('r1')] }] },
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

test('PNG export and saved thumbnail exclude selection handles and grid (issue #128)', async ({ page }) => {
  test.setTimeout(150_000)
  const designId = await createDesign(page)
  await openEditor(page, designId)
  await page.waitForTimeout(800)

  // the reporter's setup: grid ON + element selected
  await page.getByLabel('Toggle grid').click()
  const box = (await page.getByLabel('Design canvas').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByLabel('Selected element common controls')).toBeVisible({ timeout: 10_000 })

  // Cmd/Ctrl+S with the selection active and the grid visible — this
  // is the exact thumbnail capture the reporter caught leaking chrome
  await page.keyboard.press('Control+S')
  await expect(page.getByText('Design saved', { exact: true })).toBeVisible({ timeout: 15_000 })

  // PNG export through the shared capture path
  await page.getByLabel('Download').click()
  const dlg = page.getByRole('dialog')
  await expect(dlg.getByText('Download your design')).toBeVisible()
  await dlg.getByRole('button', { name: /^PNG/ }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 90_000 }),
    dlg.getByRole('button', { name: /Download 1 PNG/ }).click(),
  ])
  const path = (await download.path())!
  const png = readFileSync(path).toString('base64')

  // scan every pixel of the lossless PNG for the overlay colours:
  // grid gray #B3B6C4 (±40 covers the antialiased white blend) and
  // selection purple #7630D7 (border + handle strokes)
  const counts = await page.evaluate(async (dataUrl: string) => {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    let grid = 0
    let purple = 0
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]
      const g = d[i + 1]
      const b = d[i + 2]
      if (Math.abs(r - 179) <= 40 && Math.abs(g - 182) <= 40 && Math.abs(b - 196) <= 40) grid++
      if (Math.abs(r - 118) <= 35 && Math.abs(g - 48) <= 45 && Math.abs(b - 215) <= 35) purple++
    }
    return { grid, purple, w: c.width, h: c.height }
  }, `data:image/png;base64,${png}`)

  expect(counts.w, 'the page exported at full resolution').toBeGreaterThan(500)
  expect(counts.purple, `selection chrome leaked into the export (${counts.purple} px)`).toBe(0)
  expect(counts.grid, `grid lines leaked into the export (${counts.grid} px)`).toBe(0)

  // the editor itself keeps its overlays (only the capture is clean)
  await expect(page.getByLabel('Selected element common controls')).toBeVisible()

  // the saved thumbnail went through the same clean capture path
  const doc = await (await page.request.get(`${BASE}/api/designs/${designId}`)).json() as { thumbnail: string | null }
  expect(doc.thumbnail, 'a thumbnail was captured by the save').toBeTruthy()
})
