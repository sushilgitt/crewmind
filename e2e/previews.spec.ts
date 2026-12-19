import { readFileSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, login, openProject, pickType } from './helpers.js'

/**
 * A CSV, a Markdown file, a workbook and a Word file open over the page,
 * drawn whole; a presentation stays a file to save; and opening a picture
 * fetches none of the parsers.
 */
const SHOTS = process.env.SHOTS_408 ?? ''
if (SHOTS) test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' })

const fixture = (name: string) => readFileSync(new URL(`./fixtures/preview/${name}`, import.meta.url))
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/* The parsers' own chunks, by the names Vite gives them. */
const PARSERS = /\/assets\/later\/(sheet|word)-[\w-]+\.js$/

async function openFiles(page: Page) {
  await login(page)
  await openProject(page, 'Website')
  await page.getByTestId('tool-files').click()
  await expect(page.getByTestId('docs-add')).toBeVisible({ timeout: 15_000 })
}

async function upload(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.getByTestId('upload').setInputFiles(files)
  for (const f of files) await expect(page.locator('[data-file]').filter({ hasText: f.name }).first()).toBeVisible({ timeout: 20_000 })
}

const press = (page: Page, name: string) =>
  page.locator('[data-file]').filter({ hasText: name }).first().locator('[data-open-file]').first().click()

test('a workbook opens over the page with its sheets as tabs, cut to its first rows, drawn whole', async ({ page }) => {
  test.setTimeout(60_000)
  await openFiles(page)
  const name = `budget-${Date.now()}.xlsx`
  await upload(page, [{ name, mimeType: XLSX, buffer: fixture('budget.xlsx') }])
  const fetched: string[] = []
  page.on('request', (r) => fetched.push(r.url()))

  const heights = await drawnWhole(page, '[data-file-page]', () => press(page, name))
  expect(heights).toHaveLength(1)
  const view = page.locator('[data-file-view="sheet"]')
  await expect(view).toBeVisible()
  /* Fetched now, and only now. */
  expect(fetched.some((u) => /\/later\/sheet-/.test(u))).toBe(true)
  await expect(view.locator('[data-sheet-tab]')).toHaveText(['Budget', 'Notes'])
  await expect(view.locator('[data-sheet-tab="Budget"]')).toHaveAttribute('aria-selected', 'true')
  await expect(view.locator('thead th')).toHaveText(['', 'A', 'B', 'C'])
  await expect(view.locator('tbody tr').first().locator('td')).toHaveText(['Item', 'Owner', 'Cost'])
  await expect(view.locator('tbody tr')).toHaveCount(500)
  await expect(view.locator('[data-preview-rows]')).toHaveText('First 500 of 620 rows')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/408-xlsx.png` })

  await view.locator('[data-sheet-tab="Notes"]').click()
  await expect(view.locator('tbody tr').nth(1).locator('td')).toHaveText(['Paid, late', 'March'])
  await expect(view.locator('[data-preview-rows]')).toHaveText('2 rows')
  /* The save goes to the file itself, as a download. */
  await expect(page.getByTestId('file-view-save')).toHaveAttribute('href', /download=1/)
  await page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
})

test('a CSV and a Markdown file open over the page; the Markdown is drawn, never run', async ({ page }) => {
  await openFiles(page)
  const stamp = Date.now()
  const csv = `people-${stamp}.csv`
  const md = `notes-${stamp}.md`
  await upload(page, [
    { name: csv, mimeType: 'text/csv', buffer: Buffer.from('Name,Role\nAda,"Design, research"\nBen,Build\n') },
    {
      name: md,
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '# Release notes\n\n- **Faster** search\n- [Site](javascript:alert(1))\n\n<img src=x onerror="window.pwned=1">\n',
      ),
    },
  ])
  await press(page, csv)
  const table = page.locator('[data-file-view="csv"]')
  await expect(table).toBeVisible()
  await expect(table.locator('thead th')).toHaveText(['Name', 'Role'])
  await expect(table.locator('tbody tr').first().locator('td')).toHaveText(['Ada', 'Design, research'])
  await expect(table.locator('[data-preview-rows]')).toHaveText('3 rows')
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(table).toHaveCount(0)

  const heights = await drawnWhole(page, '[data-file-page]', () => press(page, md))
  expect(heights).toHaveLength(1)
  const doc = page.locator('[data-file-view="markdown"] [data-preview-markdown]')
  /* As every body draws a heading — `Doc.tsx`. */
  await expect(doc.locator('p').first()).toHaveText('Release notes')
  await expect(doc.locator('li strong')).toHaveText('Faster')
  /* The HTML is its words, and the script link is not a link. */
  await expect(doc).toContainText('<img src=x onerror="window.pwned=1">')
  await expect(doc.locator('img')).toHaveCount(0)
  await expect(doc.locator('a[href^="javascript"]')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined()
})

test('a Word file opens as its words, its picture and its safe links; a presentation is saved, not shown', async ({ page }) => {
  test.setTimeout(60_000)
  await openFiles(page)
  const stamp = Date.now()
  const docx = `brief-${stamp}.docx`
  const pptx = `deck-${stamp}.pptx`
  await upload(page, [
    { name: docx, mimeType: DOCX, buffer: fixture('brief.docx') },
    { name: pptx, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: fixture('deck.pptx') },
  ])
  const heights = await drawnWhole(page, '[data-file-page]', () => press(page, docx))
  expect(heights).toHaveLength(1)
  const word = page.locator('[data-file-view="word"] [data-preview-word]')
  await expect(word.locator('h1')).toHaveText('Launch plan')
  await expect(word).toContainText('We ship on Monday, after the review.')
  await expect(word.locator('td')).toHaveText(['Step', 'Who', 'Review', 'Ada'])
  /* A javascript: link is its words; a web link opens in a tab. */
  await expect(word.getByText('Press here')).toBeVisible()
  await expect(word.locator('a')).toHaveCount(1)
  await expect(word.locator('a')).toHaveAttribute('href', 'https://example.com/')
  await expect(word.locator('a')).toHaveAttribute('rel', 'noreferrer noopener')
  const img = word.locator('img')
  await expect(img).toHaveAttribute('src', /^data:image\/png;base64,/)
  await expect(img).toHaveAttribute('alt', 'A blue square')
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/408-docx.png` })
  await page.keyboard.press('Escape')

  /* A presentation goes to its file's screen, with its way to save it. */
  await press(page, pptx)
  await expect(page.getByTestId('download')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-file-view]')).toHaveCount(0)
})

test('opening a picture fetches none of the parsers', async ({ page }) => {
  await openFiles(page)
  const fetched: string[] = []
  page.on('request', (r) => fetched.push(r.url()))
  const name = `pic-${Date.now()}.png`
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  await page.getByTestId('upload').setInputFiles({ name, mimeType: 'image/png', buffer: png })
  /* The pictures, large. */
  await pickType(page, 'images')
  const tile = page.locator('[data-picture-grid] [data-file]').filter({ hasText: name })
  await expect(tile).toHaveCount(1, { timeout: 20_000 })
  await tile.locator('[data-open-file]').click()
  await expect(page.locator('[data-lightbox]')).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)
  expect(fetched.filter((u) => PARSERS.test(u))).toEqual([])
  await expect(page.locator('[data-file-view]')).toHaveCount(0)
})
