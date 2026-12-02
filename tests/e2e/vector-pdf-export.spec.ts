import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'

/**
 * v0.15 (R4): vector-text PDF export — acceptance.
 *
 *   1. a text-heavy anonymous design (rich spans, flat text, table,
 *      chart, shapes — two pages) exports through the new engine and
 *      the dialog says what it does BEFORE you click.
 *   2. SELECTABLE + SEARCHABLE (the acceptance): pdftotext extracts
 *      the exact strings from the downloaded file — real text
 *      operators, not a rasterized page. This holds on BOTH font
 *      paths (embedded subsets or the std14 fallback), so the spec
 *      is honest even when the runner cannot reach Google Fonts.
 *   3. structure: PDF 1.4 skeleton, both pages present; when the
 *      font ladder DID reach Google, the embedded machinery must be
 *      consistent (/Type0 + /FontFile2 + /ToUnicode + hex TJ runs).
 *
 * Register budget: ZERO — one anonymous design, fresh context
 * (the PR #26/#30 lesson).
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

interface Base {
  id: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
  opacity: number
  locked: boolean
  visible: boolean
}

function flatText(over: Partial<Record<string, unknown>> & { id: string; text: string }): Record<string, unknown> {
  return {
    type: 'text',
    x: 60,
    y: 80,
    width: 900,
    height: 120,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    fontSize: 56,
    fontFamily: 'Poppins',
    bold: true,
    italic: false,
    underline: false,
    strike: false,
    uppercase: false,
    fill: '#1F2226',
    align: 'left',
    lineHeight: 1.25,
    letterSpacing: 0,
    ...over,
  }
}

async function createTextDesign(request: APIRequestContext): Promise<string> {
  const rect = (id: string, y: number): Record<string, unknown> => ({
    id,
    type: 'rect',
    x: 40,
    y,
    width: 1000,
    height: 60,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    fill: '#E8F7F9',
    stroke: '',
    strokeWidth: 0,
    cornerRadius: 8,
  })
  const table: Record<string, unknown> = {
    id: 'T1',
    type: 'table',
    x: 60,
    y: 560,
    width: 640,
    height: 96,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    rows: 2,
    cols: 2,
    cells: [{ text: 'Feature' }, { text: 'Verdict' }, { text: 'Vector text' }, { text: 'Selectable' }],
    colWidths: [320, 320],
    rowHeight: 48,
    borderColor: '#E0E1E6',
    borderWidth: 1.5,
    headerFill: '#1F142E',
    headerTextColor: '#FFFFFF',
    fill: '#FFFFFF',
    textColor: '#1F2226',
    fontSize: 16,
    fontFamily: 'Inter',
  }
  const chart: Record<string, unknown> = {
    id: 'C1',
    type: 'chart',
    x: 720,
    y: 540,
    width: 320,
    height: 220,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    kind: 'bar',
    labels: ['PDF', 'SVG'],
    series: [{ name: 's', color: '#00C4CC', values: [4, 2] }],
    barMode: 'group',
    hole: 0.62,
    smooth: false,
    showGrid: true,
    showValues: false,
    showLegend: false,
    fill: '#FFFFFF',
    textColor: '#3A3F4B',
    fontFamily: 'Inter',
    fontSize: 13,
  }
  const pages = [
    {
      id: 'p1',
      background: { type: 'solid', color: '#ffffff' },
      elements: [
        flatText({ id: 'H1', text: 'Canvix Vector PDF Acceptance' }),
        {
          ...flatText({ id: 'R1', text: 'The quick brown fox jumps over the lazy dog', y: 240, height: 200, bold: false, fontSize: 36 }),
          spans: [
            { text: 'The quick ' },
            { text: 'brown', bold: true, color: '#D97706' },
            { text: ' fox jumps over the ' },
            { text: 'lazy dog', italic: true, underline: true },
          ],
        },
        table,
        chart,
        rect('BG1', 500),
      ],
    },
    {
      id: 'p2',
      background: { type: 'gradient', from: '#0F172A', to: '#1E293B', angle: 90 },
      elements: [
        flatText({ id: 'H2', text: 'Second page ships too', y: 120, fill: '#F8FAFC' }),
        {
          ...flatText({ id: 'R2', text: 'déjà vu — bold accent', y: 260, fontSize: 34, bold: false, fill: '#CBD5E1' }),
          spans: [{ text: 'déjà vu — ' }, { text: 'bold accent', bold: true }],
        },
      ],
    },
  ]
  const res = await request.post(`${BASE}/api/designs`, {
    data: { name: 'r4 vector pdf acceptance', width: 1080, height: 720, pages },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
  return ((await res.json()) as { id: string }).id
}

async function openEditor(page: Page, designId: string): Promise<void> {
  await page.goto(`/design/${designId}`)
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' })
  await expect(page.getByLabel('Design canvas')).toBeVisible({ timeout: 60_000 })
}

test('text-heavy design exports a vector-text PDF that pdftotext can read back', async ({ page, request }) => {
  test.setTimeout(180_000)

  let pdftotext = true
  try {
    execFileSync('pdftotext', ['-v'])
  } catch {
    pdftotext = false
  }
  test.skip(!pdftotext, 'poppler-utils (pdftotext) not installed on this runner')

  const designId = await createTextDesign(request)
  await openEditor(page, designId)

  await page.getByLabel('Download').click()
  const dlg = page.getByRole('dialog')
  await expect(dlg.getByText('Download your design')).toBeVisible()
  await dlg.getByRole('button', { name: /^PDF/ }).click()

  // the quality note is honest BEFORE the export starts
  await expect(dlg.getByText(/Vector text with embedded fonts/)).toBeVisible()

  // both pages in one file
  await dlg.getByText('Include all pages').click()

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 150_000 }),
    dlg.getByRole('button', { name: /^Download/ }).click(),
  ])
  const path = (await download.path())!
  expect(download.suggestedFilename()).toMatch(/\.pdf$/)

  const bytes = execFileSync('cat', [path])
  const doc = bytes.toString('latin1')

  // ── structure: PDF 1.4 skeleton, both pages, no raster-only file ──
  expect(doc.startsWith('%PDF-1.4')).toBe(true)
  expect(doc.trimEnd().endsWith('%%EOF')).toBe(true)
  const pageCount = (doc.match(/\/Type \/Page[^s]/g) ?? []).length
  expect(pageCount, 'one PDF page per design page').toBe(2)
  // text operators really ran (not a JPEG-in-PDF)
  expect(doc).toMatch(/BT \/F\d+ [\d.]+ Tf/)

  // ── embedded-font path, when the ladder reached Google ──
  if (doc.includes('/Subtype /Type0')) {
    expect(doc).toContain('/FontFile2')
    expect(doc).toContain('/ToUnicode')
    expect(doc).toContain('/Encoding /Identity-H')
    expect(doc).toMatch(/\[<[0-9a-fA-F]{4}>/)
  }

  // ── THE acceptance: pdftotext reads the exact strings back ──
  const text = execFileSync('pdftotext', [path, '-']).toString()
  for (const needle of [
    'Canvix Vector PDF Acceptance',
    'brown', // bold rich span
    'lazy dog', // italic+underline rich span
    'Vector text', // table body cell
    'Selectable', // table body cell
    'Second page ships too', // page 2
    'déjà vu', // accented latin-1 in the text layer
  ]) {
    expect(text, `pdftotext output must contain ${JSON.stringify(needle)}`).toContain(needle)
  }

  // ── file size sane vs the raster era (a 2-page 1080×720 design
  //    exported as JPEG pages was ~1–2 MB; vector text pages are
  //    tiny unless images dominate — this design has none) ──
  expect(bytes.length, `unexpected ${bytes.length} bytes`).toBeLessThan(1_500_000)
})


// ── v0.31.3 (issue #88, rough edge 4): image XObjects must not just
// exist — they must RASTERIZE. The dict double-wrap + progressive
// passthrough era shipped PDFs whose image areas were blank in
// poppler and macOS Quartz while every text-layer check passed; this
// acceptance renders the exported file and looks at the pixels ──

// 240×160 baseline (SOF0, 3-component) JPEG — red-dominant
const RED_JPEG_B64 = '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'
// 240×160 progressive (SOF2) JPEG — green-dominant; DCTDecode-illegal,
// must arrive re-encoded (FlateDecode)
const GREEN_JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wgARCACgAPADASIAAhEBAxEB/8QAGAABAQEBAQAAAAAAAAAAAAAAAAEFBgP/xAAaAQEBAQEBAQEAAAAAAAAAAAAAAQMFAgQG/9oADAMBAAIQAxAAAAHwHP4oFEgFACLLAFCBCygIsoEAniNNQihAKAJFlAKECFlARZQIBPFhu99+4w0blwhusIm8wRvMEb1wBvsAb958dA59J0Dnx0Lnh0N50dE50dE50B3PsAAAAAAAAAAAAAA3B+K5YCyoEUAIssALKgARQiygASeI01AWWQBZQJAKBZUACKEAogE8RpqELKgCygSAUCyoEAUIEUAJ4j3qACUCywACUCyyAALKBJQAnhZfeoAFEiygAJRAFCALLAJQAnhZfeoARQiygAJRAFCBCygJQBH/xAAUEAEAAAAAAAAAAAAAAAAAAACQ/9oACAEBAAEFAhY//8QAGBEAAwEBAAAAAAAAAAAAAAAAABRhQGD/2gAIAQMBAT8B3L0XovRei9FqLUWotRai1FqK0Voreq//xAAaEQACAwEBAAAAAAAAAAAAAAAVYgCh4UBg/9oACAECAQE/Ae4U9bBT1sEvWwS9bBL1sEvWwS9bBL1sEvWwS9bBL1sEvWwQ9bBD1sEPW+q//8QAFBABAAAAAAAAAAAAAAAAAAAAkP/aAAgBAQAGPwIWP//EABQQAQAAAAAAAAAAAAAAAAAAAJD/2gAIAQEAAT8hFj//2gAMAwEAAgADAAAAEAPA/AFavAQqlaAvwFgfAF6lAQqFaAvQEosw0YEIA804AMAAAAAAAAAAAAAAAAFKVgAalqQPg6AFwVK1KA/1KQPgfQlwQq1aA/QKQ1AfwlQwvVagPQKw1KPwFawPF6gFQvgVKvQAaQPg6AFQvAVqlQAv/8QAGREAAwEBAQAAAAAAAAAAAAAAEeHwAEBg/9oACAEDAQE/EO6A9QeoPUHqD0B6A9IekPWHrD1h6Q9IekP1X//EABQRAQAAAAAAAAAAAAAAAAAAAHD/2gAIAQIBAT8QFogAAAiIiAAP/8QAFBABAAAAAAAAAAAAAAAAAAAAkP/aAAgBAQABPxAWP//Z'

function imageEl(id: string, src: string, x: number): Record<string, unknown> {
  return {
    type: 'image',
    id,
    x,
    y: 120,
    width: 240,
    height: 160,
    rotation: 0,
    opacity: 1,
    locked: false,
    visible: true,
    src,
    naturalWidth: 240,
    naturalHeight: 160,
    radius: 0,
    flipH: false,
    flipV: false,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    filter: 'none',
    filterIntensity: 100,
  }
}

async function createImageDesign(request: APIRequestContext): Promise<string> {
  const pages = [
    {
      id: 'p1',
      background: { type: 'solid', color: '#ffffff' },
      elements: [
        imageEl('IMG_RED', `data:image/jpeg;base64,${RED_JPEG_B64}`, 120),
        imageEl('IMG_GREEN', `data:image/jpeg;base64,${GREEN_JPEG_B64}`, 620),
      ],
    },
  ]
  const res = await request.post(`${BASE}/api/designs`, {
    data: { name: 'r4 pdf image acceptance', width: 1080, height: 720, pages },
  })
  expect(res.status(), `create design: ${await res.text()}`).toBeLessThan(300)
  return ((await res.json()) as { id: string }).id
}

test('image-bearing PDF rasterizes baseline AND progressive JPEGs (issue #88 re4)', async ({ page, request }) => {
  test.setTimeout(180_000)

  let pdftoppm = true
  try {
    execFileSync('pdftoppm', ['-v'])
  } catch {
    pdftoppm = false
  }
  test.skip(!pdftoppm, 'poppler-utils (pdftoppm) not installed on this runner')

  const designId = await createImageDesign(request)
  await openEditor(page, designId)

  await page.getByLabel('Download').click()
  const dlg = page.getByRole('dialog')
  await expect(dlg.getByText('Download your design')).toBeVisible()
  await dlg.getByRole('button', { name: /^PDF/ }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 150_000 }),
    dlg.getByRole('button', { name: /^Download/ }).click(),
  ])
  const path = (await download.path())!

  const bytes = execFileSync('cat', [path])
  const doc = bytes.toString('latin1')
  expect(doc.startsWith('%PDF-1.4')).toBe(true)

  // the baseline JPEG passes through untouched (DCTDecode, single
  // page — one /Type /Page, no other JPEG sources)
  expect(doc).toContain('/Filter /DCTDecode')
  // the image dict is single-wrapped — the `<< << … >>` era made
  // poppler/Quartz reject the object and render images blank
  expect(doc).not.toContain('<< <<')
  // the progressive JPEG is NOT passed through verbatim: it must be
  // re-encoded (FlateDecode appears only on the re-encoded image —
  // content streams are uncompressed and fonts are not flated)
  expect(doc).toContain('/Filter /FlateDecode')

  // ── THE acceptance: poppler rasterizes both image areas ──
  const prefix = `/tmp/e2e-pdf-img-${Date.now()}`
  execFileSync('pdftoppm', ['-r', '36', '-png', path, prefix])
  const png = execFileSync('cat', [`${prefix}-1.png`]).toString('base64')

  // decode in the live page (no Node PNG dependency) and sample the
  // two image regions: red at design (120,120) 240×160, green at
  // (620,120) — design px are 1:1 with PDF pt and the renderer's
  // y-flip puts the box back at the same visual top-left, so at
  // 36 dpi (page 540×360) a design (x, y, w, h) box maps to (x/2, y/2, w/2, h/2)
  const stats = await page.evaluate(async (dataUrl: string) => {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const region = (x: number, y: number, w: number, h: number) => {
      const d = ctx.getImageData(x, y, w, h).data
      let r = 0, g = 0, b = 0, n = 0
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++ }
      return { r: r / n, g: g / n, b: b / n, n }
    }
    return {
      red: region(60, 60, 120, 80),
      green: region(310, 60, 120, 80),
      size: { w: img.naturalWidth, h: img.naturalHeight },
    }
  }, `data:image/png;base64,${png}`)

  expect(stats.size.w).toBe(540)
  // red region really is the red image, not a blank page
  expect(stats.red.r, `red image region rendered ${JSON.stringify(stats.red)}`).toBeGreaterThan(120)
  expect(stats.red.g).toBeLessThan(90)
  // green region really is the (re-encoded progressive) green image
  expect(stats.green.g, `green image region rendered ${JSON.stringify(stats.green)}`).toBeGreaterThan(110)
  expect(stats.green.b).toBeLessThan(90)
})