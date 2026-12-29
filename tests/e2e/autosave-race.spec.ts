import { test, expect, type Page, type Route } from '@playwright/test'

/**
 * v0.31.2 (issue #122): edits made while an autosave is in flight must
 * still be saved.
 *
 * The bug: the debounced save fires into the in-flight guard while save
 * #1 is pending (a silent no-op), and save #1's response then called
 * markSaved() unconditionally — clearing `dirty` for a NEWER state the
 * request never carried. The follow-up save was both unnecessary
 * (dirty false) and impossible (its attempt had already been eaten),
 * so the second move only ever reached the offline mirror: reload
 * showed the FIRST position. The fix acknowledges the editor `version`
 * the request was built from (markSaved(ackVersion)), keeps newer
 * edits dirty, and re-arms the debounce via the savedVersion dep.
 *
 * Spec shape — the reporter's exact steps, verbatim: intercept the
 * first PUT, let the server handle it, HOLD the response from the
 * browser; move the element again past the 1.6s debounce; release the
 * response; then a second PUT must happen and a reload must show the
 * second position. The Ctrl+S test pins the other half of the fix:
 * the "Design saved" toast is acknowledgment-gated (it used to fire
 * optimistically, lying when the guard skipped the save).
 *
 * Register budget: ZERO — anonymous anon-commons designs, same as
 * rich-text.spec.ts.
 */

function rectElement(id: string) {
  return {
    id,
    type: 'rect',
    name: id,
    // centred in the 1080×720 design so the canvas-box centre in the
    // viewport is always on the element (drag targeting, see drag())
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
  const res = await page.request.post('/api/designs', {
    data: { name: 'autosave-race', width: 1080, height: 720, pages: [{ id: 'p1', background: { type: 'solid', color: '#FFFFFF' }, elements: [rectElement('r1')] }] },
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

/** drag the centred rect by (dx, dy) viewport px — a real pointer move */
async function dragRect(page: Page, dx: number, dy: number) {
  const box = (await page.getByLabel('Design canvas').boundingBox())!
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await page.mouse.click(cx, cy) // select
  await page.waitForTimeout(150)
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + dx, cy + dy, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(150)
}

interface HeldSave {
  puts: { x: number; y: number }[]
  release: () => void
}

/**
 * Route-intercept PUT /api/designs/<id>: each request is forwarded to
 * the server (it really saves), the response body is captured, and the
 * FIRST response is withheld from the browser until release() — the
 * reporter's "hold the response before delivering it" step.
 */
async function holdFirstSaveResponse(page: Page, designId: string): Promise<HeldSave> {
  const puts: { x: number; y: number }[] = []
  let release!: () => void
  const released = new Promise<void>((r) => (release = r))
  await page.route(`**/api/designs/${designId}`, async (route: Route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    const body = route.request().postDataJSON() as { pages?: { elements?: { id: string; x: number; y: number }[] }[] }
    const r1 = body.pages?.[0]?.elements?.find((e) => e.id === 'r1')
    puts.push({ x: r1?.x ?? -1, y: r1?.y ?? -1 })
    const response = await route.fetch() // the server has handled it…
    if (puts.length === 1) await released // …but the browser must not see it yet
    await route.fulfill({ response })
  })
  return { puts, release }
}

test('a move made while the previous save is in flight is still saved (issue #122)', async ({ page }) => {
  const designId = await createDesign(page)
  const held = await holdFirstSaveResponse(page, designId)

  await openEditor(page, designId)
  await page.waitForTimeout(1_200)

  // move #1 and let autosave start (PUT #1 goes out and is held)
  await dragRect(page, 60, 40)
  await page.waitForTimeout(2_200) // > the 1.6s debounce
  expect(held.puts.length, 'first save left the browser').toBe(1)
  const first = held.puts[0]

  // while save #1 is pending: move #2, then sit past the debounce so the
  // save attempt fires into the in-flight guard (the old silent no-op)
  await dragRect(page, 80, 60)
  await page.waitForTimeout(2_400)

  // release save #1's response — a follow-up save must now happen
  held.release()
  const deadline = Date.now() + 15_000
  while (held.puts.length < 2 && Date.now() < deadline) await page.waitForTimeout(300)
  expect(held.puts.length, 'the second move produced a follow-up PUT').toBe(2)
  const second = held.puts[1]
  expect(second.x, 'the follow-up PUT carries the second position').not.toBe(first.x)

  // reload — the server kept the SECOND move (the invariant: the
  // reloaded position is what the last PUT carried; screen-px drags
  // scale into design coordinates, so compare against the PUT body —
  // toBeCloseTo, the server's JSON round-trip re-serializes doubles)
  await page.goto(`/design/${designId}`)
  await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
  const doc = await (await page.request.get(`/api/designs/${designId}`)).json() as { pages: { elements: { id: string; x: number; y: number }[] }[] }
  const r1 = doc.pages[0].elements.find((e) => e.id === 'r1')!
  expect(r1.x).toBeCloseTo(second.x, 9)
  expect(r1.y).toBeCloseTo(second.y, 9)
})

test('Ctrl+S acknowledges before claiming "Design saved"', async ({ page }) => {
  const designId = await createDesign(page)
  const held = await holdFirstSaveResponse(page, designId)

  await openEditor(page, designId)
  await page.waitForTimeout(1_200)

  // an edit, then Ctrl+S — the save goes out and its response is held
  await dragRect(page, 50, 30)
  await page.keyboard.press('Control+S')

  const deadline = Date.now() + 15_000
  while (held.puts.length < 1 && Date.now() < deadline) await page.waitForTimeout(300)
  expect(held.puts.length, 'the save left the browser').toBe(1)

  // the toast is acknowledgment-gated: nothing claims success while
  // the server's response is still in flight
  await page.waitForTimeout(800)
  await expect(page.getByText('Design saved', { exact: true })).toHaveCount(0)

  // acknowledge — now the toast may tell the truth. Exact text, always:
  // the Radix toast root's own text is "Notification Design saved"
  // (its visually-hidden screen-reader prefix), so a substring
  // getByText resolves to BOTH the root span and the title div — a
  // strict-mode violation the moment the toast opens (seen in the wild
  // on 251488f's CI run)
  held.release()
  await expect(page.getByText('Design saved', { exact: true })).toBeVisible({ timeout: 10_000 })
})

// ── v0.31.4 (issue #126): the save indicator is a STATUS REGION in
// the shared topbar — selecting a layer used to swap in the context
// toolbar and hide Unsaved/Saving…/All changes saved for the whole
// time the layer stayed selected
test('save status stays visible while a layer is selected (issue #126)', async ({ page }) => {
  const designId = await createDesign(page)
  await openEditor(page, designId)
  await page.waitForTimeout(1_200)

  const status = page.getByTestId('save-status')

  // move the rect and LEAVE it selected — the context toolbar now
  // occupies the topbar middle
  await dragRect(page, 60, 40)
  await expect(page.getByLabel('Selected element common controls')).toBeVisible({ timeout: 10_000 })
  await expect(status, 'the status region renders while a layer is selected').toBeVisible()

  // autosave runs with the selection still active: the region must
  // progress to All changes saved with NO deselect in between (the
  // reporter had to deselect to see the state at all)
  await expect(status).toContainText('All changes saved', { timeout: 20_000 })
  await expect(page.getByLabel('Selected element common controls'), 'still selected — never deselected').toBeVisible()

  // and the move persisted (the region move regressed nothing)
  const doc = await (await page.request.get(`/api/designs/${designId}`)).json() as { pages: { elements: { id: string; x: number }[] }[] }
  const r1 = doc.pages[0].elements.find((e) => e.id === 'r1')!
  expect(r1.x, 'the move really saved').not.toBe(440)
})
