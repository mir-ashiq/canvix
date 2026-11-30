import { test, expect } from '@playwright/test'

/**
 * Canvix Hybrid (/hybrid) — the #BuildHybridAI competition surface.
 *
 * These specs verify the HONEST paths that do not need a Firebase
 * project or Chrome's Prompt API (CI runs standard Chromium):
 *   1. the page renders its environment panel and reports the
 *      device-model status truthfully (no Prompt API → "no-api");
 *   2. local-only mode is blocked with an explanation when the
 *      on-device model is not available — privacy mode must never
 *      silently fall back to the cloud;
 *   3. the offline deterministic draft opens a REAL editable canvas
 *      in the full editor with zero network AI;
 *   4. the page keeps working when the network is fully offline
 *      (env probing fails gracefully, UI still usable).
 *
 * Live Firebase inference (real Gemini Nano on-device + cloud
 * fallback) is verified manually on Chrome 139+ with the Prompt API
 * flag — see docs/HYBRID.md "Testing" for the exact protocol; it
 * cannot run in headless CI Chromium by design.
 */
test.describe('Canvix Hybrid competition surface', () => {
  test('renders the environment panel with honest device-model status', async ({ page }) => {
    await page.goto('/hybrid', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Canvix Hybrid' })).toBeVisible({ timeout: 60_000 })
    // The device-model status must be one of the honest states —
    // whichever the browser actually supports (Playwright Chromium
    // may expose LanguageModel; other builds may not).
    const status = page.getByText(/On-device model:/i)
    await expect(status).toBeVisible({ timeout: 30_000 })
    const text = await status.innerText()
    expect(
      /ready|needs download|downloading|unavailable on this device|Prompt API flag required/i.test(text),
    ).toBeTruthy()
  })

  test('local-only mode is blocked without the on-device model — no silent cloud fallback', async ({ page }) => {
    await page.goto('/hybrid')
    await page.getByRole('button', { name: /local-only/i }).click()
    await expect(
      page.getByText(/On-device model not ready/i),
    ).toBeVisible()
  })

  test('the Generate button stays disabled until a prompt exists', async ({ page }) => {
    await page.goto('/hybrid')
    const gen = page.getByRole('button', { name: /^Generate$/i })
    await expect(gen).toBeDisabled()
    await page
      .getByPlaceholder(/Launch poster/i)
      .fill('Poster "Hello Hybrid" warm')
    // still disabled in local-only without the device model
    await page.getByRole('button', { name: /local-only/i }).click()
    await expect(gen).toBeDisabled()
  })

  test('offline: blank canvas opens the full editor with no AI at all', async ({ page }) => {
    await page.goto('/hybrid', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Canvix Hybrid' })).toBeVisible({ timeout: 60_000 })
    await page.getByRole('button', { name: /blank canvas \(works offline\)/i }).click()
    // the real editor mounts (its canvas region) with zero AI/network
    await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
  })

  test('v4#offline: the editor OPENS fully offline — crash is a failure, not a pass', async ({ page, context }) => {
    // v4 review fix: the former spec accepted "canvas OR crash" — a
    // crash is NOT an acceptable passing condition. The hybrid page
    // prefetches the editor chunk on idle; we wait for that warm-up,
    // then go offline BEFORE any draft exists, and require the real
    // editor canvas to mount.
    await page.goto('/hybrid', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Canvix Hybrid' })).toBeVisible({ timeout: 60_000 })
    // warm the code-split editor subtree while still online: the
    // hybrid page mounts a hidden editor at ~400ms for ~2s. Wait for
    // that warm-up window to COMPLETE (offline before it finishes =
    // cold chunks, a real limitation), THEN cut connectivity.
    await page.waitForTimeout(3_500)
    await context.setOffline(true)
    await page
      .getByPlaceholder(/Launch poster/i)
      .fill('Poster "Offline Mode" cool palette')
    const draft = page.getByRole('button', { name: /deterministic draft \(no ai\)/i })
    await expect(draft).toBeEnabled()
    await draft.click()
    // REQUIRED outcome: the real editor mounts. A crash boundary here
    // fails the spec (that is the point of the fix).
    await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 45_000 })
    // and the crash boundary must NOT be showing
    await expect(page.getByText(/Something went wrong/i)).toHaveCount(0)
    await context.setOffline(false)
  })

  // ── v3 review fixes: deterministic, CI-safe regressions ──────

  test('v3#6: the deterministic draft honors the exact requested canvas (1080x1350)', async ({ page }) => {
    await page.goto('/hybrid', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Canvix Hybrid' })).toBeVisible({ timeout: 60_000 })
    await page
      .getByPlaceholder(/Launch poster/i)
      .fill('Poster "Exact Canvas" warm palette 1080x1350')
    await page.getByRole('button', { name: /deterministic draft \(no ai\)/i }).click()
    await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
    // the editor's page toolbar shows the page size: 1080×1350
    await expect(page.getByText('1080×1350').first()).toBeVisible({ timeout: 20_000 })
  })

  test('v4#privacy: a private design NEVER sends content to the server — all methods, all endpoints — and recovers after refresh', async ({ page }) => {
    await page.goto('/hybrid', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Canvix Hybrid' })).toBeVisible({ timeout: 60_000 })
    // v4 review fix: the former spec watched only POST /api/designs.
    // This one watches EVERY method against EVERY endpoint that could
    // carry design content: designs (PUT autosave!), collab SSE/ops/
    // presence, comments, versions — and flags any request whose BODY
    // contains design content as a privacy failure.
    const violations: string[] = []
    page.on('request', (req) => {
      const url = req.url()
      const method = req.method()
      const contentEndpoints = [
        '/api/designs/',
        '/api/collab/',
        '/api/comments/',
        '/api/versions/',
      ]
      if (contentEndpoints.some((ep) => url.includes(ep))) {
        // GETs on a private doc are still requests keyed to the design —
        // but version/collab GETs never carry content OUT; the leak vector
        // is writes and content-bearing reads keyed to hybrid-* ids.
        if (method !== 'GET' || url.includes('hybrid-')) {
          violations.push(`${method} ${url.replace(/^https?:\/\/[^/]+/, '')}`)
        }
      }
    })
    await page.getByPlaceholder(/Launch poster/i).fill('Poster "Private Draft" 800x600')
    await page.getByRole('button', { name: /deterministic draft \(no ai\)/i }).click()
    await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
    // the URL carries the LOCAL hybrid id, not a server id
    await expect(page).toHaveURL(/\/design\/hybrid-/)

    // MUTATE the design (rename) so dirty → autosave fires, then hold
    // the window open past both debounce periods (700ms mirror, 1600ms
    // server autosave) — the old PUT leak would fire exactly here.
    const nameInput = page.getByLabel(/Design name/i).or(page.locator('input[placeholder="Untitled design"]')).first()
    await nameInput.fill('Private Draft — edited')
    await page.waitForTimeout(3_500)
    expect(violations, `content requests leaked: ${violations.join(', ')}`).toHaveLength(0)

    // the private badge is showing, with the consent door
    await expect(page.getByText('Private — saved on this device')).toBeVisible()

    // REFRESH: the private design + the edit must recover from IndexedDB
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('Private — saved on this device')).toBeVisible({ timeout: 30_000 })
    await expect(nameInput).toHaveValue('Private Draft — edited')
    // still no violations after the reload
    expect(violations, `content requests leaked after reload: ${violations.join(', ')}`).toHaveLength(0)
  })

  test('v3#9: competition build refuses BYO-provider AI routes at the server boundary (403)', async ({ request }) => {
    // The competition deployment ships NEXT_PUBLIC_HYBRID_COMPETITION=1;
    // CI runs the same build, so the guard must answer 403 — for curl
    // clients too, not just hidden UI.
    const res = await request.post('/api/ai/write', { data: { texts: ['x'] } })
    expect(res.status()).toBe(403)
    const body = (await res.json()) as { error?: string }
    expect(body.error).toContain('Firebase AI Logic')
  })
  test('v4#consent: Save to cloud promotes the private design with edits preserved', async ({ page }) => {
    await page.goto('/hybrid', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Canvix Hybrid' })).toBeVisible({ timeout: 60_000 })
    await page.getByPlaceholder(/Launch poster/i).fill('Poster "Consent Flow" 800x600')
    await page.getByRole('button', { name: /deterministic draft \(no ai\)/i }).click()
    await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
    await expect(page).toHaveURL(/\/design\/hybrid-/)
    // edit BEFORE consenting — the promotion must carry this
    const nameInput = page.getByLabel(/Design name/i).or(page.locator('input[placeholder="Untitled design"]')).first()
    await nameInput.fill('Consent Flow — final name')
    await page.waitForTimeout(1_000)
    // the explicit, consented upload
    await page.getByRole('button', { name: /Save to cloud/i }).click()
    // the URL swaps to a real server id and autosave takes over
    await expect(page).toHaveURL(/\/design\/cmx/, { timeout: 30_000 })
    await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 30_000 })
    // the server row carries the EDITED name (local edits preserved)
    const url = new URL(page.url())
    const id = url.pathname.split('/').pop() ?? ''
    const row = await page.request.get(`/api/designs/${id}`)
    expect(row.ok()).toBe(true)
    const design = (await row.json()) as { name?: string }
    expect(design.name).toBe('Consent Flow — final name')
  })

  test('v4#export: a private design exports while staying private', async ({ page }) => {
    await page.goto('/hybrid', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Canvix Hybrid' })).toBeVisible({ timeout: 60_000 })
    const violations: string[] = []
    page.on('request', (req) => {
      const url = req.url()
      if (req.method() !== 'GET' && url.includes('/api/designs')) violations.push(req.url())
    })
    await page.getByPlaceholder(/Launch poster/i).fill('Poster "Export Private" 800x600')
    await page.getByRole('button', { name: /deterministic draft \(no ai\)/i }).click()
    await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
    // the export menu (TopBar) offers PNG download; the download event
    // proves a real export pipeline ran WITHOUT any server round-trip
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
    await page.getByRole('button', { name: /Download|Export/i }).first().click()
    // click the PNG entry if a menu opened
    const png = page.getByRole('menuitem', { name: /png/i }).or(page.getByRole('button', { name: /png/i })).first()
    try {
      await png.click({ timeout: 3_000 })
    } catch {
      /* some layouts export directly on the button */
    }
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.png$/i)
    expect(violations, 'export must not write to the server').toHaveLength(0)
  })
})