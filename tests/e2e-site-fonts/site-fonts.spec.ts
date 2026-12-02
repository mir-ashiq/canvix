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
