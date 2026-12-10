import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

/**
 * Issue #145: Canva-style export options — acceptance.
 *
 *   1. the Transparent background toggle exists ONLY for the alpha
 *      raster formats (PNG/WebP); JPG says why not, and the toggle
 *      never appears for the vector/doc formats
 *   2. with the toggle ON, the exported PNG keeps its alpha channel —
 *      the corners (pure page background) are fully transparent, and
 *      the artwork (a solid rect) is still there
 *   3. the File size (quality) preset cards appear for JPG/WebP,
 *      show per-preset size estimates, and a Low export really is
 *      smaller than a High export of the same design
 *   4. the toggle restores the editor afterwards (the bg is drawn
 *      again on the next frame)
 *
 * Register budget: ONE registration per run (the PR #26 discipline).
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

function rectEl(id: string, x: number, y: number): Record<string, unknown> {
  return {
    id,
    type: 'rect',
    name: `rect ${id}`,
    x,
    y,
    width: 300,
    height: 200,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    fill: '#00C4CC',
  }
}

/** a page-full of photo-like content so the JPG/WebP quality lever has
 *  real entropy to chew on (flat art collapses to near-identical files) */
function photoishElements(): Record<string, unknown>[] {
  const els: Record<string, unknown>[] = []
  for (let i = 0; i < 80; i++) {
    els.push({
      id: `grain-${i}`,
      type: 'rect',
      name: `grain ${i}`,
      x: (i * 97) % 1000,
      y: (i * 131) % 600,
      width: 60 + (i % 7) * 23,
      height: 40 + (i % 5) * 31,
      rotation: (i * 17) % 360,
      opacity: 0.2 + ((i % 9) / 9) * 0.8,
      locked: false,
      visible: true,
      fill: `hsl(${(i * 47) % 360}, 70%, ${25 + (i % 4) * 15}%)`,
    })
  }
  return els
}

async function register(page: Page, tag: string): Promise<string> {
  const username = `expopt_${tag}_${Date.now().toString(36)}`
  const password = `W-E2e-${username}-17!q`
  const res = await page.request.post(`${BASE}/api/auth/register`, { data: { username, password } })
  expect(res.status(), `register ${username}`).toBeLessThan(300)
  return username
}

async function createDesign(page: Page, name: string, elements: unknown[]): Promise<string> {
  const res = await page.request.post(`${BASE}/api/designs`, {
    data: { name, width: 1080, height: 720, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements }] },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
  return ((await res.json()) as { id: string }).id
}

async function openEditor(page: Page, designId: string) {
  await page.goto(`${BASE}/design/${designId}`)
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

let sharedAccount: { username: string; password: string } | null = null

test.beforeEach(async ({ page }) => {
  if (!sharedAccount) {
    const username = await register(page, 'shr')
    sharedAccount = { username, password: `W-E2e-${username}-17!q` }
  }
})

test('transparent background toggle — gated per format, alpha really kept (issue #145)', async ({ page }) => {
  test.setTimeout(180_000)
  const designId = await createDesign(page, 'export options transparency', [rectEl('r1', 390, 260)])
  await openEditor(page, designId)
  await page.waitForTimeout(600)

  await page.getByLabel('Download', { exact: true }).click()
  const dlg = page.getByRole('dialog')
  await expect(dlg.getByText('Download your design')).toBeVisible()

  // PNG (default): the toggle is offered, unchecked
  const toggle = dlg.getByRole('checkbox', { name: /Transparent background/ })
  await expect(toggle).toBeVisible()
  await expect(toggle).not.toBeChecked()
  // PNG is lossless — the quality cards must NOT render
  await expect(dlg.getByRole('radiogroup', { name: 'File size' })).toHaveCount(0)

  // with the toggle ON, the exported PNG keeps alpha at the corners
  await toggle.check()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    dlg.getByRole('button', { name: /Download 1 PNG/ }).click(),
  ])
  const png = readFileSync((await download.path())!).toString('base64')
  const alpha = await page.evaluate(async (dataUrl: string) => {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const corner = (x: number, y: number) => {
      const d = ctx.getImageData(x, y, 1, 1).data
      return d[3]
    }
    const centre = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data
    return {
      topLeft: corner(0, 0),
      topRight: corner(c.width - 1, 0),
      bottomLeft: corner(0, c.height - 1),
      bottomRight: corner(c.width - 1, c.height - 1),
      centreAlpha: centre[3],
      centreColor: [centre[0], centre[1], centre[2]],
    }
  }, `data:image/png;base64,${png}`)

  // pure page-background corners → alpha 0; the artwork centre → opaque
  expect(alpha.topLeft, 'top-left corner alpha').toBe(0)
  expect(alpha.topRight, 'top-right corner alpha').toBe(0)
  expect(alpha.bottomLeft, 'bottom-left corner alpha').toBe(0)
  expect(alpha.bottomRight, 'bottom-right corner alpha').toBe(0)
  expect(alpha.centreAlpha, 'artwork stays opaque').toBe(255)
  // the artwork is our teal rect — not white pixels, i.e. not the bg
  expect(Math.abs(alpha.centreColor[0] - 0)).toBeLessThanOrEqual(60)
  expect(alpha.centreColor[1]).toBeGreaterThan(150)

  // the editor drew the page background again after the capture —
  // reopen the dialog and export WITHOUT the toggle: corners opaque
  await expect(dlg.getByText('Download your design')).toBeHidden()
  await page.getByLabel('Download', { exact: true }).click()
  await expect(dlg.getByText('Download your design')).toBeVisible()
  const toggle2 = dlg.getByRole('checkbox', { name: /Transparent background/ })
  await expect(toggle2).toBeVisible()
  // state persists across dialog sessions within the same page mount,
  // so uncheck explicitly — the default export must be the old bytes
  if (await toggle2.isChecked()) await toggle2.uncheck()
  const [download2] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    dlg.getByRole('button', { name: /Download 1 PNG/ }).click(),
  ])
  const png2 = readFileSync((await download2.path())!).toString('base64')
  const corner2 = await page.evaluate(async (dataUrl: string) => {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    return ctx.getImageData(0, 0, 1, 1).data[3]
  }, `data:image/png;base64,${png2}`)
  expect(corner2, 'the default PNG keeps the page background').toBe(255)

  // per-format gating: JPG explains the flattening, offers quality
  // cards, and the toggle disappears; SVG shows neither control
  await page.getByLabel('Download', { exact: true }).click()
  await expect(dlg.getByText('Download your design')).toBeVisible()
  await dlg.getByRole('button', { name: /^JPG/ }).click()
  await expect(dlg.getByText('JPEG has no transparency — the page background is always flattened in.')).toBeVisible()
  await expect(dlg.getByRole('checkbox', { name: /Transparent background/ })).toHaveCount(0)
  await expect(dlg.getByRole('radiogroup', { name: 'File size' })).toBeVisible()

  await dlg.getByRole('button', { name: /^SVG/ }).click()
  await expect(dlg.getByRole('checkbox', { name: /Transparent background/ })).toHaveCount(0)
  await expect(dlg.getByRole('radiogroup', { name: 'File size' })).toHaveCount(0)
})

test('JPG quality presets — Low exports fewer bytes than High (issue #145)', async ({ page }) => {
  test.setTimeout(180_000)
  const designId = await createDesign(page, 'export options quality', photoishElements())
  await openEditor(page, designId)
  await page.waitForTimeout(600)

  await page.getByLabel('Download', { exact: true }).click()
  const dlg = page.getByRole('dialog')
  await expect(dlg.getByText('Download your design')).toBeVisible()
  await dlg.getByRole('button', { name: /^JPG/ }).click()

  const group = dlg.getByRole('radiogroup', { name: 'File size' })
  await expect(group).toBeVisible()
  // three presets with the size hint rendered
  await expect(group.getByRole('radio')).toHaveCount(3)
  await expect(group.getByText(/≈/)).toHaveCount(3)
  // High is preselected (today's behaviour — the pure opt-in)
  await expect(group.getByRole('radio', { name: /Best quality/ })).toHaveAttribute('aria-checked', 'true')

  // export at High, then at Low — the Low file must be smaller
  await group.getByRole('radio', { name: /Best quality/ }).click()
  const [highDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    dlg.getByRole('button', { name: /Download 1 JPG/ }).click(),
  ])
  const highBytes = readFileSync((await highDl.path())!).length

  await page.getByLabel('Download', { exact: true }).click()
  await expect(dlg.getByText('Download your design')).toBeVisible()
  await dlg.getByRole('button', { name: /^JPG/ }).click()
  await group.getByRole('radio', { name: /Small file/ }).click()
  const [lowDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    dlg.getByRole('button', { name: /Download 1 JPG/ }).click(),
  ])
  const lowBytes = readFileSync((await lowDl.path())!).length

  expect(lowBytes, `Low (${lowBytes} B) must be smaller than High (${highBytes} B)`).toBeLessThan(highBytes)
  // and the encoder really used the lever: Low is dramatically smaller
  expect(lowBytes).toBeLessThan(highBytes * 0.85)
})
