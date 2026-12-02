import { test, expect, type Page } from '@playwright/test'

/**
 * v0.31.4 (issue #124): the Projects nav link must reach Recent
 * designs even while template previews are still mounting.
 *
 * The lazy template cards used to reserve a 180 px stub; the real card
 * is much taller for tall templates (a 1080×1920 story card is ~2×
 * taller in the 6-col grid), so previews mounting during the smooth
 * scroll grew the template grid by ~1 000 px and moved the scroll
 * target. The placeholder is now the card's final aspect-ratio box and
 * the card text renders outside the lazy boundary — a card's height is
 * identical before and after mount.
 *
 * Acceptance, made deterministic (no scroll-during-load race needed):
 *   1. a card far below the fold (outside the 600 px rootMargin) is
 *      still a placeholder — measure the CARD height
 *   2. scroll it into view so it mounts, measure again
 *   3. the two heights must match to the pixel
 *   4. Projects click → Recent designs lands in the viewport
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

async function createOneDesign(page: Page): Promise<void> {
  const res = await page.request.post(`${BASE}/api/designs`, {
    data: { name: 'projects-scroll', width: 1080, height: 720, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [] }] },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
}

test('Projects reaches Recent designs; card height never shifts when previews mount (issue #124)', async ({ page }) => {
  test.setTimeout(120_000)
  await createOneDesign(page)

  // '/' is the landing page — "Start designing" opens the dashboard
  await page.goto(`${BASE}/`)
  await page.getByRole('button', { name: /start designing/i }).first().click()
  await expect(page.getByLabel('Create a design')).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('#cv-templates .grid button').first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(300)

  // 1. a card far below the fold — still a placeholder (the observer
  //    rootMargin is 600 px, the fold is ~900 px, so index 60+ is safe)
  const card = page.locator('#cv-templates .grid button').nth(70)
  const h0 = await card.evaluate((el) => (el as HTMLElement).getBoundingClientRect().height)
  expect(h0).toBeGreaterThan(60) // a real card, not a collapsed node

  // 2. mount it (scroll into view flips the IntersectionObserver)
  await card.scrollIntoViewIfNeeded()
  await expect(card.locator('canvas').first(), 'the Konva preview mounted').toBeVisible({ timeout: 20_000 })
  const h1 = await card.evaluate((el) => (el as HTMLElement).getBoundingClientRect().height)

  // 3. THE invariant: the card's height is the placeholder's height
  expect(Math.abs(h1 - h0), `card height moved ${h0.toFixed(1)} → ${h1.toFixed(1)} px when its preview mounted`).toBeLessThanOrEqual(1)

  // 4. the Projects nav link lands Recent designs in the viewport
  //    (after the grid has settled — with the 180 px stubs, mounting
  //    previews pushed the target ~1 000 px further down)
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.waitForTimeout(1_500) // smooth scroll settles
  const inView = await page.evaluate(() => {
    const el = document.getElementById('cv-recents')
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.top >= 0 && r.top < window.innerHeight
  })
  expect(inView, 'Recent designs is in the viewport after one Projects click').toBe(true)
})
