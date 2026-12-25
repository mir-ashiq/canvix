import { test, expect } from '@playwright/test'

/**
 * v0.31.4 (issue #127): operator-registered site fonts, end to end.
 *
 * Runs under playwright.site-fonts.config.ts — a dev server with
 * CANVIX_CUSTOM_FONTS=tests/fixtures/fonts-site (Poppins under OFL,
 * registered as the family "SiteBrand").
 *
 * Acceptance:
 *   1. /api/fonts/site lists the manifest and serves the file
 *      (traversal stays closed on the live route too)
 *   2. /api/fonts/ttf resolves SiteBrand to the LOCAL file — PDF
 *      export embeds it, no Google hop
 *   3. the editor font dropdown shows it under the "site" category
 *   4. a text element using the family renders in the real face
 *      (document.fonts.check, after the document-open registration)
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3200'

test('site fonts: routes, resolver priority, dropdown, canvas face', async ({ page }) => {
  test.setTimeout(120_000)

  // ── 1. the list + file routes ──
  const list = await (await page.request.get(`${BASE}/api/fonts/site`)).json() as { fonts: { family: string; weights: Record<string, string> }[] }
  expect(list.fonts, 'the manifest is served').toEqual([{ family: 'SiteBrand', category: 'serif', weights: { '400': 'site-regular.ttf' } }])
  const file = await page.request.get(`${BASE}/api/fonts/site/site-regular.ttf`)
  expect(file.status()).toBe(200)
  expect(file.headers()['content-type']).toBe('font/ttf')
  expect((await file.body())?.length ?? 0).toBeGreaterThan(10_000)

  // traversal stays closed on the live route too
  const evil = await page.request.get(`${BASE}/api/fonts/site/..%2F..%2F..%2Fpackage.json`)
  expect(evil.status()).toBeGreaterThanOrEqual(400)

  // ── 2. the PDF resolver answers site families locally ──
  const ttf = await (await page.request.get(`${BASE}/api/fonts/ttf?family=SiteBrand&weight=400`)).json() as { url: string; source: string }
  expect(ttf).toMatchObject({ url: '/api/fonts/site/site-regular.ttf', source: 'site' })

  // ── 3+4. the editor: dropdown entry + real face rendering ──
  const res = await page.request.post(`${BASE}/api/designs`, {
    data: {
      name: 'site-font acceptance',
      width: 1080,
      height: 720,
      pages: [
        {
          id: 'p1',
          background: { type: 'solid', color: '#FFFFFF' },
          elements: [
            {
              id: 't1',
              type: 'text',
              name: 'brand line',
              x: 80,
              y: 300,
              width: 900,
              height: 120,
              rotation: 0,
              opacity: 1,
              locked: false,
              visible: true,
              text: 'SiteBrand renders',
              fontSize: 64,
              fontFamily: 'SiteBrand',
              bold: false,
              italic: false,
              underline: false,
              align: 'left',
              fill: '#1F2226',
            },
          ],
        },
      ],
    },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
  const designId = ((await res.json()) as { id: string }).id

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

  // select the text element so the context toolbar (font dropdown)
  // is in the topbar; the element sits centred
  const canvas = (await page.getByLabel('Design canvas').boundingBox())!
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  await expect(page.getByLabel('Selected element common controls')).toBeVisible({ timeout: 10_000 })

  // ensureDocumentFonts saw a non-catalog family → loadSiteFonts ran
  // → the FontFace registered. Poll document.fonts.check generously.
  const loaded = await page.waitForFunction(() => document.fonts.check('16px SiteBrand'), undefined, { timeout: 30_000 })
  expect(loaded).toBeTruthy()

  // the font dropdown lists it under the site category
  await page.getByLabel('Toggle font selector').click()
  await expect(page.getByRole('button', { name: 'site', exact: true }), 'the site category pill appears').toBeVisible({ timeout: 10_000 })
  await page.getByRole('button', { name: 'site', exact: true }).click()
  await expect(page.getByRole('option', { name: /SiteBrand/ }), 'the site family is selectable').toBeVisible()
})

/**
 * Text is laid out when the design opens, before the font file has
 * arrived, so it is first measured with a fallback face. When the real
 * face loads the canvas has to measure it again: otherwise centred text
 * sits off-centre and long lines spill out of their box.
 */
test('text measured before its font arrived is re-measured when it loads', async ({ page }) => {
  test.setTimeout(120_000)
  const text = 'Wishing you a very merry day'
  const res = await page.request.post(`${BASE}/api/designs`, {
    data: {
      name: 'font re-measure',
      width: 1080,
      height: 720,
      pages: [
        {
          id: 'p1',
          background: { type: 'solid', color: '#FFFFFF' },
          elements: [
            {
              id: 't1',
              type: 'text',
              name: 'centred line',
              x: 0,
              y: 300,
              width: 1080,
              height: 80,
              rotation: 0,
              opacity: 1,
              locked: false,
              visible: true,
              text,
              fontSize: 64,
              fontFamily: 'SiteBrand',
              bold: false,
              italic: false,
              underline: false,
              align: 'center',
              fill: '#1F2226',
            },
          ],
        },
      ],
    },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
  const designId = ((await res.json()) as { id: string }).id

  // Hold the font file back until the canvas has laid the line out, so
  // the first measurement is certain to be the fallback face's whatever
  // the network and mounting order.
  let releaseFont = () => {}
  const fontHeld = new Promise<void>((resolve) => {
    releaseFont = resolve
  })
  await page.route('**/api/fonts/site/site-regular.ttf', async (route) => {
    await fontHeld
    await route.continue()
  })

  await page.goto(`/design/${designId}`)
  await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })

  // the widths the canvas has laid the line out with, one per stage
  const laidOutWidths = () =>
    page.evaluate((line) => {
      type TextNode = { text(): string; textWidth: number }
      type Stages = { stages: { find(selector: string): TextNode[] }[] }
      const konva = (window as unknown as { Konva?: Stages }).Konva
      return (konva?.stages ?? [])
        .flatMap((stage) => stage.find('Text'))
        .filter((node) => node.text() === line)
        .map((node) => node.textWidth)
    }, text)

  await expect.poll(async () => (await laidOutWidths()).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const before = await laidOutWidths()
  expect(
    await page.evaluate(() => [...document.fonts].some((f) => f.family === 'SiteBrand')),
    'the face is not registered while its file is held back',
  ).toBe(false)
  releaseFont()

  // the real width of the line once the face has loaded
  const realWidth = () =>
    page.evaluate(async (line) => {
      if (![...document.fonts].some((f) => f.family === 'SiteBrand' && f.status === 'loaded')) return null
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.font = '64px SiteBrand'
      return ctx.measureText(line).width
    }, text)

  await expect.poll(realWidth, { timeout: 30_000 }).not.toBeNull()
  const real = (await realWidth())!
  for (const w of before) {
    expect(Math.abs(w - real), 'the line was first laid out with the fallback face').toBeGreaterThan(10)
  }
  await expect
    .poll(async () => {
      const laidOut = await laidOutWidths()
      return laidOut.length > 0 && laidOut.every((w) => Math.abs(w - real) < 1)
    }, { timeout: 15_000, message: 'every canvas text node was re-measured with the loaded face' })
    .toBe(true)
})
