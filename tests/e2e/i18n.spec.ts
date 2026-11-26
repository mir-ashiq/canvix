import { test, expect, type Page } from '@playwright/test'

/**
 * App-shell i18n — foundation proof on one editor surface (Text panel).
 *
 *  · English is the default and renders exactly the pre-i18n strings
 *  · a saved locale translates the surface after hydration, with no
 *    hydration error and without touching the URL or the document
 *  · a string with no translation falls back to English
 */

async function openEditor(page: Page): Promise<string> {
  await page.goto('/')
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' })
  await page.getByRole('button', { name: /start designing/i }).first().click()
  await expect(page.getByLabel('Create a design')).toBeVisible()
  await page
    .locator('section:has(h2:text("Start a new design")) [aria-label^="Create "]')
    .first()
    .click()
  await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 30_000 })
  return page.url()
}

function trackHydrationErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' && /hydrat/i.test(m.text())) errors.push(m.text())
  })
  return errors
}

test.describe('App-shell i18n', () => {
  test('English stays the default, unchanged', async ({ page }) => {
    const errors = trackHydrationErrors(page)
    await openEditor(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await page.getByRole('button', { name: 'Text', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Add a text box', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add a heading', exact: true })).toBeVisible()
    await expect(page.getByText('Font combinations')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('a saved locale translates the surface; URL and document are untouched', async ({ browser }) => {
    const ctx = await browser.newContext()
    await ctx.addInitScript(() => window.localStorage.setItem('canvix:locale', 'ko'))
    const page = await ctx.newPage()
    const errors = trackHydrationErrors(page)
    const url = await openEditor(page)
    expect(url).toMatch(/\/design\/[^/?#]+$/) // no locale segment or query

    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
    // the rail is not translated yet → it falls back to English
    await page.getByRole('button', { name: 'Text', exact: true }).click()
    await expect(page.getByRole('button', { name: '텍스트 상자 추가', exact: true })).toBeVisible()
    await expect(page.getByText('글꼴 조합')).toBeVisible()

    // UI language does not leak into design content: the heading placed
    // on the canvas is the same document text as in English
    await page.getByRole('button', { name: '제목 추가', exact: true }).click()
    const id = url.split('/').pop()!
    await expect
      .poll(async () => {
        const res = await page.request.get(`/api/designs/${id}`)
        const doc = (await res.json()) as { pages?: { elements?: { type: string; text?: string }[] }[] }
        return (doc.pages?.[0]?.elements ?? []).filter((e) => e.type === 'text').map((e) => e.text)
      }, { timeout: 20_000 })
      .toEqual(['Add a heading'])
    expect(errors).toEqual([])
    await ctx.close()
  })

  test('an unknown saved locale is ignored', async ({ browser }) => {
    const ctx = await browser.newContext()
    await ctx.addInitScript(() => window.localStorage.setItem('canvix:locale', 'xx'))
    const page = await ctx.newPage()
    await openEditor(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await page.getByRole('button', { name: 'Text', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Add a text box', exact: true })).toBeVisible()
    await ctx.close()
  })
})
