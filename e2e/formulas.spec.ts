import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, login, openProject } from './helpers.js'

/*
 * A formula is drawn: a block in `math` and a
 * `$…$` in a line, in a document, a description and a comment; Code shows a
 * block's LaTeX and the caret in a line's formula shows its words; a broken
 * one says why; `$$` and Return, `/formula` and a pasted `$$ … $$` make a
 * block; a formula written to link, load or run anything does none of it;
 * and a page with no formula fetches nothing of KaTeX.
 */

type Block = { type: string; attrs?: Record<string, unknown>; content?: { type: 'text'; text: string }[] }
const math = (text: string): Block => ({ type: 'codeBlock', attrs: { language: 'math' }, content: [{ type: 'text', text }] })
const para = (text: string): Block => ({ type: 'paragraph', content: [{ type: 'text', text }] })

const INTEGRAL = '\\int_0^1 x^2\\,dx = \\frac{1}{3}'
const BROKEN = '\\frac{1}{'

/** What the page has been refused by its policy, but for zod's own probe of `new Function` (`mermaid.spec.ts`). */
async function watch(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { refused: string[] }
    w.refused = []
    document.addEventListener('securitypolicyviolation', (e) => w.refused.push(`${e.violatedDirective} ${e.blockedURI} at ${e.sourceFile}`))
  })
}
async function refused(page: Page): Promise<string[]> {
  const all = await page.evaluate(() => (window as unknown as { refused: string[] }).refused)
  return all.filter((r) => !/^script-src eval at https?:\/\/[^/]+\/assets\/(?!later\/)[\w.-]+\.js/.test(r))
}

/** Through the API as the person signed in. */
async function call(page: Page, path: string, method: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  return page.evaluate(
    async ({ path, method, body }) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' }
      const r = await fetch(`/api${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      return { status: r.status, json: await r.json().catch(() => null) }
    },
    { path, method, body },
  )
}
async function projectId(page: Page, name: string): Promise<string> {
  const { json } = await call(page, '/projects', 'GET')
  return (json as { projects: { id: string; name: string }[] }).projects.find((p) => p.name === name)!.id
}

/** A document of the project, made through the API, and opened. */
async function openDoc(page: Page, project: string, content: Block[]) {
  const name = `Formula ${Date.now()}`
  const pid = await projectId(page, project)
  expect(
    (await call(page, `/projects/${pid}/files`, 'POST', { name, audience: 'project', body: { type: 'doc', content } })).status,
  ).toBeLessThan(300)
  await page.getByTestId('tool-files').click()
  await page.locator('[data-file]').filter({ hasText: name }).first().locator('[data-open-file]').click()
  await expect(page.getByTestId('file-name')).toHaveValue(name, { timeout: 15_000 })
  return { body: page.getByTestId('file-body'), name }
}

/** Text pasted where the caret is, as a clipboard would hand it over. */
async function paste(page: Page, text: string) {
  await page.evaluate((t) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    const el = document.activeElement as HTMLElement
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, text)
}

test('a formula block and a formula in a line are drawn in a document; Code and the caret show their LaTeX; a broken one says why', async ({
  page,
}) => {
  test.setTimeout(60_000)
  await watch(page)
  await login(page)
  await openProject(page, 'Website')
  const { body, name } = await openDoc(page, 'Website', [
    para('Energy is $E = mc^2$, roughly. It costs $5 and $10.'),
    math(INTEGRAL),
    math(BROKEN),
    para('End.'),
  ])

  // In a line: drawn, and the money next to it is still money.
  const inline = body.locator('[data-formula-inline]')
  await expect(inline).toHaveCount(1, { timeout: 15_000 })
  await expect(inline.locator('.katex')).toBeVisible()
  await expect(body).toContainText('It costs $5 and $10.')
  /* Its words are hidden while it stands: not on the screen, though still in the page. */
  expect(await body.locator('p').first().innerText()).not.toContain('$E = mc^2$')

  // A block: drawn, its code out of sight.
  const blocks = body.locator('[data-formula-block]')
  await expect(blocks).toHaveCount(2)
  const good = blocks.first()
  const broken = blocks.nth(1)
  await expect(good.locator('[data-formula] .katex-display')).toBeVisible()
  await expect(good.locator('pre')).toBeHidden()
  // Its MathML, for a screen reader, carries the LaTeX it was made from.
  await expect(good.locator('annotation[encoding="application/x-tex"]')).toHaveText(INTEGRAL)

  // The bar: Copy, Code and the bin; no Expand.
  await good.hover()
  const bar = good.locator('[data-code-bar]')
  await expect(bar.locator('[data-code-copy]')).toBeVisible()
  await expect(bar.locator('[data-diagram-tool="code"]')).toHaveAttribute('aria-label', 'Show code')
  await expect(bar.locator('[data-diagram-tool="remove"]')).toHaveAttribute('aria-label', 'Remove formula')
  await expect(bar.locator('[data-diagram-tool="expand"]')).toHaveCount(0)
  // Code: the LaTeX, with the language; again: the formula.
  const code = bar.locator('[data-diagram-tool="code"]')
  await code.click()
  await expect(good.locator('pre')).toBeVisible()
  await expect(good.locator('pre')).toContainText('\\frac{1}{3}')
  await expect(good.locator('[data-formula]')).toHaveCount(0)
  await expect(code).toHaveAttribute('aria-pressed', 'true')
  await expect(bar.getByTestId('code-language')).toContainText('Formula')
  await code.click()
  await expect(good.locator('[data-formula]')).toBeVisible()
  await expect(good.locator('pre')).toBeHidden()

  // Broken: its code, and the line under it.
  await expect(broken.locator('[data-formula-error]')).toContainText('Couldn’t show this formula.')
  await expect(broken.locator('pre')).toBeVisible()
  await expect(broken.locator('[data-formula]')).toHaveCount(0)

  // The caret in a line's formula shows its words; leaving by the keys draws it again.
  await inline.locator('.katex-html').click()
  await expect(body.locator('[data-formula-words]')).toHaveText('$E = mc^2$')
  await expect(inline).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await expect(body.locator('[data-formula-words]')).toHaveCount(0)
  await expect(inline).toHaveCount(1)
  // ← from just after it steps into its words rather than over them.
  await body
    .locator('p')
    .first()
    .click({ position: { x: 4, y: 8 } })
  await page.keyboard.press('Home')
  for (let i = 0; i < 'Energy is '.length; i++) await page.keyboard.press('ArrowRight')
  await expect(inline).toHaveCount(1)
  await page.keyboard.press('ArrowRight')
  await expect(body.locator('[data-formula-words]')).toHaveText('$E = mc^2$')

  // Typed into a line: drawn as the closing dollar goes in.
  await body.locator('p').filter({ hasText: 'End.' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Area $\\pi r^2$')
  await expect(body.locator('[data-formula-inline]')).toHaveCount(2)
  await expect(body.locator('[data-formula-inline]').nth(1).locator('.katex')).toContainText('π')

  // In the body's ink, light and dark.
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t
    }, theme)
    const [formula, ink] = await good.locator('[data-formula] .katex').evaluate((el) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--ink)'
      document.body.appendChild(probe)
      const ink = getComputedStyle(probe).color
      probe.remove()
      return [getComputedStyle(el).color, ink]
    })
    expect(formula, theme).toBe(ink)
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light'
  })

  // Opened again, the formula is there from the first frame: one height.
  await page.getByTestId('tool-tasks').click()
  await expect(page.getByTestId('file-body')).toHaveCount(0)
  const heights = await drawnWhole(page, '[data-testid="file-body"] [data-formula-block]', async () => {
    await page.getByTestId('tool-files').click()
    await page.locator('[data-file]').filter({ hasText: name }).first().locator('[data-open-file]').click()
  })
  expect(heights.length, `the formula moved as it came back: ${heights.join(' → ')}`).toBe(1)
  expect(await refused(page)).toEqual([])
})

test('$$ and Return, /formula and a pasted $$ … $$ make a formula block; a description and a comment draw formulas', async ({ page }) => {
  test.setTimeout(60_000)
  await login(page)
  await openProject(page, 'Website')

  // A document: `$$` and Return, the LaTeX, Escape — drawn.
  const { body } = await openDoc(page, 'Website', [para('Before.'), { type: 'paragraph' }, para('After.')])
  await body.locator('p').nth(1).click()
  await page.keyboard.type('$$')
  await page.keyboard.press('Enter')
  const blocks = body.locator('[data-formula-block]')
  await expect(blocks).toHaveCount(1)
  await page.keyboard.type('a^2 + b^2 = c^2')
  await expect(blocks.first().locator('pre')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(blocks.first().locator('[data-formula] .katex-display')).toBeVisible()

  // /formula, from the block menu.
  await body.locator('p').filter({ hasText: 'After.' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/formula')
  await page.keyboard.press('Enter')
  await expect(blocks).toHaveCount(2)
  await page.keyboard.type('\\sqrt{2}')
  await page.keyboard.press('Escape')
  await expect(blocks.nth(1).locator('[data-formula] .katex-display')).toBeVisible()

  // Pasted on a line of its own: a block, drawn at once.
  await body.locator('p').filter({ hasText: 'Before.' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await paste(page, '$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$')
  await expect(blocks).toHaveCount(3)
  await expect(blocks.first().locator('[data-formula] .katex-display')).toBeVisible()
  await expect(blocks.first().locator('annotation')).toHaveText('\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}')

  // A description and a comment, written through the API.
  const pid = await projectId(page, 'Website')
  const title = `Formulas ${Date.now()}`
  const made = await call(page, `/projects/${pid}/tasks`, 'POST', { title })
  expect(made.status).toBe(201)
  const id = (made.json as { id: string }).id
  expect(
    (await call(page, `/tasks/${id}`, 'PATCH', { body: { type: 'doc', content: [para('Speed is $v = d/t$.'), math(INTEGRAL)] } })).status,
  ).toBeLessThan(300)
  expect(
    (
      await call(page, `/tasks/${id}/comments`, 'POST', {
        body: { type: 'doc', content: [para('So $t = d/v$, and'), math('x = \\frac{-b}{2a}')] },
      })
    ).status,
  ).toBeLessThan(300)
  await page.getByTestId('tool-tasks').click()
  await page.locator('[data-open-task]').filter({ hasText: title }).click()
  const description = page.getByTestId('task-body')
  await expect(description).toBeVisible({ timeout: 15_000 })
  await expect(description.locator('[data-formula-inline] .katex')).toBeVisible()
  await expect(description.locator('[data-formula-block] [data-formula] .katex-display')).toBeVisible()
  const comment = page.locator('[data-code-block][data-read][data-formula-block]')
  await expect(comment.locator('[data-formula] .katex-display')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-formula-inline] .katex').filter({ hasText: 't' }).last()).toBeVisible()
  await comment.hover()
  await expect(comment.locator('[data-diagram-tool="remove"]')).toHaveCount(0)
  await comment.locator('[data-diagram-tool="code"]').click()
  await expect(comment.locator('pre')).toContainText('x = \\frac{-b}{2a}')
  await expect(comment.locator('[data-code-name]')).toHaveText('Formula')
})

test('a formula written to link, load or run something does none of it', async ({ page }) => {
  await watch(page)
  const outside: string[] = []
  page.context().on('request', (r) => {
    if (!r.url().startsWith('http://localhost')) outside.push(r.url())
  })
  await login(page)
  await openProject(page, 'Website')
  const hostile = [
    '\\href{javascript:window.ran=1}{a}',
    '\\url{javascript:window.ran=2}',
    '\\includegraphics{https://example.com/x.png}',
    '\\htmlClass{x}{b} \\htmlId{y}{c} \\htmlStyle{background:url(https://example.com/y)}{d}',
    '\\text{<img src=x onerror=window.ran=3>} <script>window.ran=4</script>',
    '\\def\\a{\\a\\a}\\a',
  ]
  const { body } = await openDoc(page, 'Website', [para('In a line: $\\href{javascript:window.ran=5}{e}$ end.'), ...hostile.map(math)])
  const blocks = body.locator('[data-formula-block]')
  await expect(blocks).toHaveCount(hostile.length)
  // Each drawn, or saying why — never a blank.
  for (let i = 0; i < hostile.length; i++) {
    await expect(blocks.nth(i).locator('[data-formula], [data-formula-error]').first()).toBeVisible({ timeout: 15_000 })
  }
  for (const el of await body.locator('[data-formula] a, [data-formula-inline] a').all()) await el.click({ force: true })
  for (const el of await blocks.locator('[data-formula]').all()) await el.click()
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => (window as unknown as { ran?: unknown }).ran)).toBeUndefined()
  const active = await page.evaluate(() => {
    const out: string[] = []
    for (const el of document.querySelectorAll('[data-formula] *, [data-formula-inline] *')) {
      if (['a', 'script', 'img', 'iframe', 'image', 'use', 'object'].includes(el.localName)) out.push(el.localName)
      for (const a of el.attributes)
        if (/^on/i.test(a.name) || /^(href|src|xlink:href|id)$/i.test(a.name) || /javascript:|url\(/i.test(a.value))
          out.push(`${el.localName} ${a.name}`)
    }
    return out
  })
  expect(active).toEqual([])
  expect(outside.filter((u) => u.includes('example.com'))).toEqual([])
  expect(await refused(page)).toEqual([])
})

test('nothing of KaTeX is fetched for a page with no formula', async ({ page }) => {
  const katex: string[] = []
  /* The context's, so the service worker keeping the app's files is heard too. */
  page.context().on('request', (r) => {
    if (/\/assets\/later\/(formula|katex|KaTeX)/.test(r.url())) katex.push(r.url())
  })
  await login(page)
  await openProject(page, 'Website')
  await openDoc(page, 'Website', [
    para('It costs $5 and $10, and US$5 is a price.'),
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const a = "$x$"' }] },
  ])
  await page.waitForTimeout(1500)
  expect(katex).toEqual([])
})

test.describe('offline', () => {
  test.use({ serviceWorkers: 'block' })

  test('without KaTeX — offline — a formula is its words', async ({ page }) => {
    const asked: string[] = []
    await page.route('**/assets/later/**', (r) => {
      asked.push(r.request().url())
      return r.abort('internetdisconnected')
    })
    await login(page)
    await openProject(page, 'Website')
    const { body } = await openDoc(page, 'Website', [para('Energy is $E = mc^2$.'), math(INTEGRAL)])
    const block = body.locator('[data-formula-block]')
    await expect(block.locator('pre')).toContainText('\\frac{1}{3}', { timeout: 15_000 })
    await expect.poll(() => asked.length, { timeout: 10_000 }).toBeGreaterThan(0)
    await page.waitForTimeout(1000)
    await expect(block.locator('pre')).toBeVisible()
    await expect(block.locator('[data-formula]')).toHaveCount(0)
    await expect(block.locator('[data-formula-error]')).toHaveCount(0)
    await expect(body.locator('p').first()).toContainText('Energy is $E = mc^2$.')
  })
})
