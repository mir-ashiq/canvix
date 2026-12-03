import { test, expect, type Page } from '@playwright/test'

/**
 * v0.32 (issue #129): "Show projects first" — a dashboard preference
 * that moves Recent designs above the creation presets and templates.
 *
 * The reporter's use case: opening Canvix to continue an existing
 * design put Recent designs below the presets and templates, so
 * continuing work meant scrolling (or the Projects shortcut) every
 * time. The account menu now has a checkbox; the order is DOM order
 * (two keyed Fragments swap), so keyboard navigation and screen
 * readers follow the same sequence as the page.
 *
 * Acceptance:
 *   1. default order: templates precede Recent designs in the DOM
 *   2. account menu → "Show projects first" → order flips
 *   3. the preference survives a reload (localStorage)
 *   4. the checkbox reports its state to a11y (aria-checked)
 *   5. toggling off restores the default order
 *   6. the same order holds at a phone viewport (the menu and the
 *      preference apply on mobile too, per the issue)
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

async function createOneDesign(page: Page): Promise<void> {
  const res = await page.request.post(`${BASE}/api/designs`, {
    data: { name: 'projects-first', width: 1080, height: 720, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [] }] },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
}

/** DOM order of the two keyed section groups — the a11y order. */
async function recentsBeforeTemplates(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const recents = document.getElementById('cv-recents')
    const templates = document.getElementById('cv-templates')
    if (!recents || !templates) return false
    // compareDocumentPosition: FOLLOWING means recents is AFTER templates
    return (templates.compareDocumentPosition(recents) & Node.DOCUMENT_POSITION_FOLLOWING) === 0
  })
}

test('Show projects first moves Recent designs above templates and persists (issue #129)', async ({ page }) => {
  // 180s: this spec is runnable standalone, and the first dashboard
  // open pays the dev server's cold compile of the dashboard chunk
  // (the landing → dashboard switch is a client view swap, not a route).
  test.setTimeout(180_000)
  await createOneDesign(page)

  // '/' is the landing page — "Start designing" opens the dashboard
  await page.goto(`${BASE}/`)
  await page.getByRole('button', { name: /start designing/i }).first().click()
  await expect(page.getByLabel('Create a design')).toBeVisible({ timeout: 120_000 })

  // 1. default order: presets/templates first, Recent designs below
  await expect(recentsBeforeTemplates(page)).resolves.toBe(false)

  // 2. toggle the preference in the account menu
  await page.getByRole('button', { name: 'Account menu' }).click()
  const toggle = page.getByRole('menuitemcheckbox', { name: 'Show projects first' })
  await expect(toggle).toBeVisible()
  await toggle.click()
  await expect(recentsBeforeTemplates(page), 'Recent designs is now above the templates').resolves.toBe(true)

  // 3. survives a reload — a reload lands back on the landing page
  //    (the dashboard is client state, not a route), so "Start
  //    designing" re-opens it and the preference must re-apply
  await page.reload()
  await page.getByRole('button', { name: /start designing/i }).first().click()
  await expect(page.getByLabel('Create a design')).toBeVisible({ timeout: 60_000 })
  await expect(recentsBeforeTemplates(page), 'the order persisted across reload').resolves.toBe(true)
  expect(await page.evaluate(() => localStorage.getItem('canvix-dashboard-projects-first'))).toBe('true')

  // 4. the checkbox reports its state to assistive tech
  await page.getByRole('button', { name: 'Account menu' }).click()
  await expect(page.getByRole('menuitemcheckbox', { name: 'Show projects first', checked: true })).toBeVisible()
  await page.keyboard.press('Escape') // close before the next open (the trigger toggles)

  // 6. same order at a phone viewport (menu reachable, order holds)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(recentsBeforeTemplates(page)).resolves.toBe(true)

  // 5. toggling off restores the default order
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Show projects first' }).click()
  await expect(recentsBeforeTemplates(page), 'default order restored').resolves.toBe(false)
  expect(await page.evaluate(() => localStorage.getItem('canvix-dashboard-projects-first'))).toBe('false')

  // leave the browser clean for any test that follows
  await page.evaluate(() => localStorage.removeItem('canvix-dashboard-projects-first'))
})
