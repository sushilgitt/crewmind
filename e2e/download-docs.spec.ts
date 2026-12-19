import { readFileSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { add, docKept, drawnWhole, login, openProject } from './helpers.js'

/**
 * A row's buttons in one column, and a written document downloaded as
 * Markdown, a PDF or a page.
 */
const SHOTS = process.env.SHOTS_DIR ?? ''
const shot = async (page: Page, name: string, target?: ReturnType<Page['locator']>) => {
  if (!SHOTS) return
  const path = `${SHOTS}/${name}.png`
  await (target ? target.screenshot({ path }) : page.screenshot({ path }))
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

async function openFiles(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page)
  await openProject(page, 'Website')
  await page.getByTestId('tool-files').click()
  await expect(page.getByTestId('docs-add')).toBeVisible({ timeout: 15_000 })
}

/** Where a row's buttons stand across the page: the left edge of each of its three slots. */
const slotsOf = (row: ReturnType<Page['locator']>) =>
  row.locator(':scope > [data-slot]').evaluateAll((slots) => slots.map((s) => Math.round(s.getBoundingClientRect().left)))

for (const scheme of ['light', 'dark'] as const) {
  test(`every row's pin, download and menu stand in one column (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await openFiles(page)
    const stamp = Date.now()
    const doc = `Aligned brief ${stamp}`
    const link = `Aligned link ${stamp}`
    const upload = `aligned-${stamp}.png`
    const folder = `Aligned folder ${stamp}`
    await add(page, 'new-document', doc)
    await page.getByTestId('docs-add').click()
    await page.getByTestId('create-add-link').click()
    await page.getByTestId('draft-add-link').fill(`https://example.com/aligned/${stamp}`)
    await page.getByTestId('draft-link-name').fill(link)
    await page.getByTestId('make-link').click()
    await page.getByTestId('upload').setInputFiles({ name: upload, mimeType: 'image/png', buffer: png })
    await page.getByTestId('docs-add').click()
    await page.getByTestId('create-new-folder').click()
    await page.getByTestId('folder-name-field').fill(folder)
    await page.getByTestId('folder-name-done').click()

    const rows = {
      doc: page.locator('[data-file][data-row]').filter({ hasText: doc }),
      link: page.locator('[data-file][data-row]').filter({ hasText: link }),
      upload: page.locator('[data-file][data-row]').filter({ hasText: upload }),
      folder: page.locator('[data-folder]').filter({ hasText: folder }),
    }
    /* Each under its real id, with every button it will have. */
    for (const row of Object.values(rows)) await expect(row).toBeVisible({ timeout: 20_000 })
    await expect(rows.folder).not.toHaveAttribute('data-folder-id', /^pending:/, { timeout: 15_000 })
    for (const row of [rows.doc, rows.link, rows.upload]) await expect(row.getByTestId('file-row-menu')).toBeVisible({ timeout: 15_000 })
    await expect(rows.doc.getByTestId('file-download')).toBeVisible()
    await expect(rows.upload.getByTestId('file-save')).toBeAttached()
    await expect(rows.link.getByTestId('file-save')).toHaveCount(0)

    /* Three slots on every row, at the same places. */
    const at = await slotsOf(rows.upload)
    expect(at).toHaveLength(3)
    for (const row of [rows.doc, rows.link, rows.folder]) expect(await slotsOf(row)).toEqual(at)
    /* And the pin itself, measured: one x whatever the row. */
    const pinX = async (row: ReturnType<Page['locator']>, id: string) => {
      await row.hover()
      return Math.round((await row.getByTestId(id).boundingBox())!.x)
    }
    const x = await pinX(rows.upload, 'file-pin')
    expect(await pinX(rows.doc, 'file-pin')).toBe(x)
    expect(await pinX(rows.link, 'file-pin')).toBe(x)
    expect(await pinX(rows.folder, 'folder-pin')).toBe(x)

    await rows.doc.hover()
    await shot(page, `rows-aligned-${scheme}`, page.locator('main'))
  })
}

test('a document row downloads as Markdown from a menu drawn whole', async ({ page }) => {
  await openFiles(page)
  const doc = `Download me ${Date.now()}`
  await add(page, 'new-document', doc)
  const row = page.locator('[data-file][data-row]').filter({ hasText: doc })
  await expect(row.getByTestId('file-download')).toBeVisible({ timeout: 15_000 })

  /* Under the pointer on a computer, as an upload's download is. */
  await page.mouse.move(0, 0)
  await expect(row.getByTestId('file-download').locator('span').first()).toHaveCSS('opacity', '0')
  await row.hover()
  await expect(row.getByTestId('file-download').locator('span').first()).toHaveCSS('opacity', '1')

  const heights = await drawnWhole(page, '[data-testid="download-choices"]', () => row.getByTestId('file-download').click())
  expect(heights).toHaveLength(1)
  await expect(page.getByTestId('download-choices').getByRole('menuitem')).toHaveText(['Markdown (.md)', 'PDF (.pdf)', 'HTML (.html)'])
  await shot(page, 'row-download-menu', page.locator('main'))

  const [saved] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-md').click()])
  expect(saved.suggestedFilename()).toBe(`${doc}.md`)
  const text = readFileSync((await saved.path())!, 'utf8')
  expect(text.startsWith(`# ${doc}\n`)).toBe(true)
  await expect(page.getByTestId('download-choices')).toHaveCount(0)
})

test('a document downloads from its own page, as Markdown, HTML or a printed page', async ({ page }) => {
  await openFiles(page)
  const doc = `Page download ${Date.now()}`
  await add(page, 'new-document', doc)
  await page.locator('[data-file]').filter({ hasText: doc }).first().locator('[data-open-file]').click()
  await expect(page.getByTestId('file-name')).toHaveValue(doc, { timeout: 15_000 })
  await page.getByTestId('file-body').click()
  await page.keyboard.type('Words that go home <script>alert(1)</script>')
  await page.getByTestId('file-name').click()
  /* Written together, the body is kept through the shared state, not a PATCH. */
  await docKept(page, 'Words that go home <script>alert(1)</script>')

  /* Download, then the three in the menu's place. */
  await page.getByTestId('file-menu').click()
  await page.getByTestId('download-file').click()
  await expect(page.getByTestId('download-choices')).toBeVisible()
  await shot(page, 'page-download-menu')
  const [md] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-md').click()])
  expect(md.suggestedFilename()).toBe(`${doc}.md`)
  expect(readFileSync((await md.path())!, 'utf8')).toContain('Words that go home <script>alert(1)</script>')

  await page.getByTestId('file-menu').click()
  /* Opened again, it is the menu, not the three. */
  await expect(page.getByTestId('download-file')).toBeVisible()
  await page.getByTestId('download-file').click()
  const [html] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-html').click()])
  expect(html.suggestedFilename()).toBe(`${doc}.html`)
  const pageText = readFileSync((await html.path())!, 'utf8')
  expect(pageText).toContain('Words that go home &lt;script&gt;alert(1)&lt;/script&gt;')
  expect(pageText).not.toContain('<script>')

  /* The PDF is the printed page, as it always was. */
  await page.context().addInitScript(() => {
    window.print = () => {}
  })
  await page.getByTestId('file-menu').click()
  await page.getByTestId('download-file').click()
  const [printed] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('download-pdf').click()])
  await expect(printed.locator('h1.title')).toHaveText(doc)
  await expect(printed.locator('article')).toContainText('Words that go home')
  await printed.close()
})

test('a document row prints its page as a PDF, made by the server', async ({ page }) => {
  await openFiles(page)
  const doc = `Row print ${Date.now()}`
  await add(page, 'new-document', doc)
  await page.context().addInitScript(() => {
    window.print = () => {}
  })
  const row = page.locator('[data-file][data-row]').filter({ hasText: doc })
  await row.hover()
  await row.getByTestId('file-download').click()
  const [printed] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('download-pdf').click()])
  await expect(printed.locator('h1.title')).toHaveText(doc)
  await expect(printed.locator('p.facts')).toContainText('version')
  await printed.close()
})

/*
 * The review of: the print window is the app's own origin, and the
 * page's CSP stays behind in the file. Were the server ever to miss an
 * escape, what it sent must still run nothing there — so the server's page
 * is replaced here by one that tries everything.
 */
test('a row printed from a hostile page runs nothing and keeps only what a page is made of', async ({ page }) => {
  await openFiles(page)
  const doc = `Hostile print ${Date.now()}`
  await add(page, 'new-document', doc)
  await page.context().addInitScript(() => {
    window.print = () => {}
  })
  const hostile = [
    '<!doctype html><html><head><title>x</title></head><body><main>',
    '<h1 class="title">x</h1><p class="facts">Sam · version 1</p>',
    '<article>',
    '<p onclick="window.parent.__ran=1" style="position:fixed;inset:0">Words <img src="x" onerror="window.__ran=1"></p>',
    '<script>window.__ran = 1</script>',
    '<iframe src="javascript:parent.__ran=1"></iframe><object data="x"></object><embed src="x">',
    '<svg onload="window.__ran=1"><a href="javascript:alert(1)">svg</a></svg>',
    '<p><a href="javascript:window.__ran=1" onmouseover="window.__ran=1">bad link</a>',
    ' <a href="https://example.com/ok" target="_self">good link</a>',
    ' <a href="mailto:sam@example.com">mail</a></p>',
    '<form action="https://example.com"><input name="q"><button formaction="javascript:x">go</button></form>',
    '<base href="https://evil.example/">',
    '<figure><img src="data:image/svg+xml;base64,PHN2Zy8+" alt="svg"><img src="data:image/png;base64,iVBORw0KGgo=" alt="png" onload="window.__ran=1"></figure>',
    '<details open ontoggle="window.__ran=1"><summary>More</summary><div class="toggle-inside"><p>Folded</p></div></details>',
    '<custom-thing data-x="1" onclick="x"><em>kept words</em></custom-thing>',
    '</article></main></body></html>',
  ].join('')
  await page.route('**/api/files/*/export?format=html', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: hostile }),
  )
  const row = page.locator('[data-file][data-row]').filter({ hasText: doc })
  await row.hover()
  await row.getByTestId('file-download').click()
  const [printed] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('download-pdf').click()])
  await expect(printed.locator('article')).toContainText('Words')

  /* The window forbids itself scripts, first thing in its head, sends no referrer, and cannot reach the app. */
  const head = await printed.evaluate(() => [...document.head.children].map((n) => n.outerHTML))
  expect(head[0]).toBe(`<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none'">`)
  expect(head).toContain('<meta name="referrer" content="no-referrer">')
  expect(await printed.evaluate(() => window.opener)).toBeNull()

  /* Nothing that runs or loads, no handler, no style. */
  const left = await printed.evaluate(() => {
    const all = [...document.querySelectorAll('article *')]
    return {
      handlers: all.flatMap((n) => [...n.attributes].filter((a) => a.name.startsWith('on')).map((a) => `${n.localName} ${a.name}`)),
      styled: all.filter((n) => n.hasAttribute('style')).length,
      dangerous: document.querySelectorAll('script, iframe, object, embed, svg, form, input, button, base').length,
      links: [...document.querySelectorAll('article a')].map((a) => [
        a.textContent,
        a.getAttribute('href'),
        a.getAttribute('rel'),
        a.getAttribute('target'),
      ]),
      pictures: [...document.querySelectorAll('article img')].map((i) => i.getAttribute('alt')),
      text: document.querySelector('article')?.textContent ?? '',
    }
  })
  expect(left.handlers).toEqual([])
  expect(left.styled).toBe(0)
  expect(left.dangerous).toBe(0)
  /* A link only to the web or mail, opening apart; a picture only a raster's bytes. */
  expect(left.links).toEqual([
    ['bad link', null, null, null],
    ['good link', 'https://example.com/ok', 'noopener noreferrer', '_blank'],
    ['mail', 'mailto:sam@example.com', 'noopener noreferrer', '_blank'],
  ])
  expect(left.pictures).toEqual(['png'])
  /* An element nobody named is its words. */
  expect(left.text).toContain('kept words')
  await expect(printed.locator('article details[open] summary')).toHaveText('More')

  /* And nothing ran, there or here. */
  expect(await printed.evaluate(() => (window as unknown as { __ran?: number }).__ran)).toBeUndefined()
  expect(await page.evaluate(() => (window as unknown as { __ran?: number }).__ran)).toBeUndefined()
  await printed.close()
})
