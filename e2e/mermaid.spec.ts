import { test, expect, type Page } from '@playwright/test'
import { add, drawnWhole, login, openProject } from './helpers.js'

/*
 * A code block in Mermaid is drawn as its diagram:
 * in a document, with its icons on its bar; a broken one is its
 * code and a line saying why; a hostile one runs nothing; and without the
 * chunk it is its code. Pasted, or on Auto detect, Mermaid is a diagram
 * without a fence, in a document, a description and an announcement; and
 * its preview zooms, pans, and writes the block.
 */

const FLOW = 'flowchart LR\n  A[Start] --> B[Done]'
const BROKEN = 'flowchart LR\n  A[Start] -->'

type Block = { type: string; attrs?: Record<string, unknown>; content?: { type: 'text'; text: string }[] }
const mermaid = (text: string): Block => ({ type: 'codeBlock', attrs: { language: 'mermaid' }, content: [{ type: 'text', text }] })
const para = (text: string): Block => ({ type: 'paragraph', content: [{ type: 'text', text }] })

/** What the page has been refused by its policy, and whether anything a diagram carried ran. */
async function watch(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { refused: string[] }
    w.refused = []
    document.addEventListener('securitypolicyviolation', (e) =>
      w.refused.push(`${e.violatedDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber}:${e.columnNumber}`),
    )
  })
}

/*
 * What the policy refused, but for zod's own probe: zod tries `new
 * Function('')` once, inside a try, to learn whether it may compile its
 * parsers, and goes on without when refused — the app did that before any
 * diagram, from the app's own chunk. Anything from Mermaid's chunks, any
 * inline script or handler, any frame or address, is kept.
 */
async function refused(page: Page): Promise<string[]> {
  const all = await page.evaluate(() => (window as unknown as { refused: string[] }).refused)
  return all.filter((r) => !/^script-src eval at https?:\/\/[^/]+\/assets\/(?!later\/)[\w.-]+\.js:/.test(r))
}

/** A document of the project, made through the API as the person signed in, and opened. */
async function openDoc(page: Page, project: string, content: Block[]) {
  const name = `Diagram ${Date.now()}`
  await page.evaluate(
    async ({ project, name, content }) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' }
      const { projects } = (await (await fetch('/api/projects', { headers })).json()) as { projects: { id: string; name: string }[] }
      const p = projects.find((x) => x.name === project)!
      await fetch(`/api/projects/${p.id}/files`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name, audience: 'project', body: { type: 'doc', content } }),
      })
    },
    { project, name, content },
  )
  await page.getByTestId('tool-files').click()
  await page.locator('[data-file]').filter({ hasText: name }).first().locator('[data-open-file]').click()
  await expect(page.getByTestId('file-name')).toHaveValue(name, { timeout: 15_000 })
  return { body: page.getByTestId('file-body'), name }
}

/** The SVG inside a picture's address, as text. */
const svgOf = (src: string | null) => decodeURIComponent((src ?? '').replace(/^data:image\/svg\+xml;charset=utf-8,/, ''))

test('a Mermaid block in a document is drawn, shows its code on Code, and a broken one says why', async ({ page }) => {
  await watch(page)
  await login(page)
  await openProject(page, 'Website')
  const { body, name } = await openDoc(page, 'Website', [para('The flow:'), mermaid(FLOW), mermaid(BROKEN), para('End.')])

  const blocks = body.locator('[data-diagram-block]')
  await expect(blocks).toHaveCount(2)
  const flow = blocks.first()
  const broken = blocks.nth(1)

  // Drawn: a picture of the diagram, its code out of sight, its size given.
  const picture = flow.locator('[data-diagram-picture]')
  await expect(picture).toBeVisible({ timeout: 20_000 })
  await expect(flow.locator('pre')).toBeHidden()
  expect(await picture.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
  expect(Number(await picture.getAttribute('width'))).toBeGreaterThan(0)
  expect(await picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  const svg = svgOf(await picture.getAttribute('src'))
  expect(svg).toContain('Start')
  expect(svg).toContain('Done')
  // Never wider than the block.
  const pic = await picture.boundingBox()
  const box = await flow.boundingBox()
  expect(pic!.width).toBeLessThanOrEqual(box!.width)

  // The bar: icons, each named; Code is one button that stays down.
  await flow.hover()
  const bar = flow.locator('[data-code-bar]')
  await expect(bar).toHaveAttribute('data-diagram-bar', 'true')
  for (const [tool, said] of [
    ['code', 'Show code'],
    ['expand', 'Expand'],
    ['remove', 'Remove diagram'],
  ] as const) {
    await expect(bar.locator(`[data-diagram-tool="${tool}"]`)).toHaveAttribute('aria-label', said)
  }
  await expect(bar.locator('[data-code-copy]')).toBeVisible()
  const tool = await bar.locator('[data-diagram-tool="expand"]').boundingBox()
  expect(tool!.width).toBe(28)
  expect(tool!.height).toBe(28)
  await expect(bar.getByTestId('code-language')).toHaveCount(0)
  // Code: the source, with the caret in it, and the language; again: the picture.
  const code = bar.locator('[data-diagram-tool="code"]')
  await expect(code).toHaveAttribute('aria-pressed', 'false')
  await code.click()
  await expect(flow.locator('pre')).toBeVisible()
  await expect(flow.locator('pre')).toContainText('A[Start] --> B[Done]')
  await expect(picture).toHaveCount(0)
  await expect(code).toHaveAttribute('aria-pressed', 'true')
  await expect(bar.getByTestId('code-language')).toContainText('Mermaid')
  await code.click()
  await expect(flow.locator('[data-diagram-picture]')).toBeVisible()
  await expect(flow.locator('pre')).toBeHidden()

  // Broken: its code, and the line under it — never a blank.
  await expect(broken.locator('[data-diagram-error]')).toContainText('Couldn’t draw this diagram.', { timeout: 20_000 })
  await expect(broken.locator('pre')).toBeVisible()
  await expect(broken.locator('pre')).toContainText('A[Start] -->')
  await expect(broken.locator('[data-diagram-picture]')).toHaveCount(0)

  // The theme turned: drawn again in it.
  const light = await flow.locator('[data-diagram-picture]').getAttribute('src')
  await page.evaluate(() => {
    document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  })
  await expect(flow.locator('[data-diagram-picture]')).not.toHaveAttribute('src', light!, { timeout: 10_000 })
  /* In either theme a node is filled with the card and its words with the
     ink — never both the ink, which drew white boxes with white words at
     night — and the frame starts at the drawing, not half a node before
     it, which cut the picture's right and bottom off. */
  for (const src of [light!, (await flow.locator('[data-diagram-picture]').getAttribute('src'))!]) {
    const svg = decodeURIComponent(src.split(',').slice(1).join(','))
    const node = /\.node rect[^{]*\{[^}]*fill:\s*([^;}]+)/.exec(svg)?.[1]?.trim()
    const words = /\.label text[^{]*\{[^}]*fill:\s*([^;}]+)/.exec(svg)?.[1]?.trim()
    expect(node, 'a node has a fill').toBeTruthy()
    expect(node).not.toBe(words)
    const [x, y] = (/viewBox="([^"]+)"/.exec(svg)?.[1] ?? '').split(/[\s,]+/).map(Number)
    expect(x).toBeGreaterThanOrEqual(-1)
    expect(y).toBeGreaterThanOrEqual(-1)
  }

  // Opened again, the diagram is there from the first frame: one height.
  await page.getByTestId('tool-tasks').click()
  await expect(page.getByTestId('file-body')).toHaveCount(0)
  const heights = await drawnWhole(page, '[data-testid="file-body"] [data-diagram-block]', async () => {
    await page.getByTestId('tool-files').click()
    await page.locator('[data-file]').filter({ hasText: name }).first().locator('[data-open-file]').click()
  })
  expect(heights.length, `the diagram moved as it came back: ${heights.join(' → ')}`).toBe(1)

  expect(await refused(page)).toEqual([])
  /* What a flowchart fetched of Mermaid, for the spec's account of its weight. */
  const fetched = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((r) => r.name.includes('/assets/later/'))
      .map((r) => `${new URL(r.name).pathname} ${(r as PerformanceResourceTiming).encodedBodySize}`),
  )
  console.log(`mermaid fetched:\n${fetched.join('\n')}`)
})

test('a diagram written to run something runs nothing, in a description and a comment', async ({ page }) => {
  await watch(page)
  await login(page)
  const stamp = Date.now()
  await add(page, 'new-project', `Hostile ${stamp}`)
  await openProject(page, `Hostile ${stamp}`)
  const payload = [
    'flowchart TD',
    '  A["<img src=x onerror=window.ran=1>"] --> B["<script>window.ran=2</script>"]',
    '  B --> C["<a href=javascript:window.ran=3>go</a>"]',
    '  C --> D["<svg onload=window.ran=4>"]',
    '  click A "javascript:window.ran=5"',
    '  click B call ran()',
  ].join('\n')
  const directive = `%%{init: {"securityLevel": "loose", "htmlLabels": true, "dompurifyConfig": {"ADD_TAGS": ["script"]}}}%%\n${payload}`

  // Into a description and a comment, through the API: the editor's view and the read one.
  const made = await page.evaluate(
    async ({ project, title, payload, directive }) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' }
      const { projects } = (await (await fetch('/api/projects', { headers })).json()) as { projects: { id: string; name: string }[] }
      const p = projects.find((x) => x.name === project)!
      const block = (text: string) => ({ type: 'codeBlock', attrs: { language: 'mermaid' }, content: [{ type: 'text', text }] })
      const t = await fetch(`/api/projects/${p.id}/tasks`, { method: 'POST', headers, body: JSON.stringify({ title }) })
      if (!t.ok) return `task ${t.status}`
      const { id } = (await t.json()) as { id: string }
      const body = { type: 'doc', content: [block(payload)] }
      const b = await fetch(`/api/tasks/${id}`, { method: 'PATCH', headers, body: JSON.stringify({ body }) })
      if (!b.ok) return `body ${b.status}`
      const c = await fetch(`/api/tasks/${id}/comments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ body: { type: 'doc', content: [block(directive)] } }),
      })
      return c.ok ? 'ok' : `comment ${c.status}`
    },
    { project: `Hostile ${stamp}`, title: `Payload ${stamp}`, payload, directive },
  )
  expect(made).toBe('ok')
  await page.reload()
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Payload ${stamp}` })
    .click()
  await expect(page.getByTestId('task-body')).toBeVisible({ timeout: 15_000 })

  const description = page.getByTestId('task-body').locator('[data-diagram-block]')
  const comment = page.locator('[data-code-block][data-read][data-diagram-block]')
  await expect(description).toHaveCount(1, { timeout: 15_000 })
  await expect(comment).toHaveCount(1, { timeout: 15_000 })
  // The labels are sanitised, not refused: the description is still drawn.
  await expect(description.locator('[data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  for (const block of [description, comment]) {
    await block.scrollIntoViewIfNeeded()
    // Drawn, or saying why — either way, no blank.
    await expect(block.locator('[data-diagram-picture], [data-diagram-error]').first()).toBeVisible({ timeout: 20_000 })
    const src = await block
      .locator('[data-diagram-picture]')
      .getAttribute('src', { timeout: 1000 })
      .catch(() => null)
    if (src) {
      const svg = svgOf(src)
      expect(svg, 'a script in the picture').not.toMatch(/<script/i)
      expect(svg, 'a handler in the picture').not.toMatch(/\son[a-z]+\s*=/i)
      expect(svg, 'a javascript: address in the picture').not.toMatch(/javascript:/i)
      expect(svg, 'HTML labels in the picture').not.toMatch(/<foreignObject/i)
    }
    // Pressing on it does nothing it carried.
    await block.locator('[data-diagram-picture], [data-diagram-error]').first().click()
  }
  await page.waitForTimeout(500)

  // Nothing ran, and nothing that could was put in the page.
  expect(await page.evaluate(() => (window as unknown as { ran?: unknown }).ran)).toBeUndefined()
  const active = await page.evaluate(() => {
    const out: string[] = []
    for (const el of document.querySelectorAll('[data-code-block] *')) {
      if (el.localName === 'script' || el.localName === 'iframe' || el.localName === 'foreignobject') out.push(el.localName)
      for (const a of el.attributes) if (/^on/i.test(a.name) || /javascript:/i.test(a.value)) out.push(`${el.localName} ${a.name}`)
    }
    return out
  })
  expect(active).toEqual([])
  expect(await refused(page)).toEqual([])
})

test.describe('offline', () => {
  /* The worker answers `/assets/` itself, and a route does not see what a
     worker fetched — so it is kept out, and the chunk is refused here. */
  test.use({ serviceWorkers: 'block' })

  test('without the diagram chunk — offline — a Mermaid block is its code', async ({ page }) => {
    const asked: string[] = []
    await page.route('**/assets/later/**', (r) => {
      asked.push(r.request().url())
      return r.abort('internetdisconnected')
    })
    await login(page)
    await openProject(page, 'Website')
    const { body } = await openDoc(page, 'Website', [mermaid(FLOW)])
    const block = body.locator('[data-diagram-block]')
    await expect(block.locator('pre')).toContainText('A[Start] --> B[Done]', { timeout: 15_000 })
    await expect.poll(() => asked.length, { timeout: 10_000 }).toBeGreaterThan(0)
    await page.waitForTimeout(1000)
    await expect(block.locator('pre')).toBeVisible()
    await expect(block.locator('[data-diagram-picture]')).toHaveCount(0)
    await expect(block.locator('[data-diagram-error]')).toHaveCount(0)
  })
})

test('nothing of Mermaid is fetched for a page with no diagram', async ({ page }) => {
  const later: string[] = []
  /* The context's, so the service worker keeping the app's files is heard too. */
  page.context().on('request', (r) => {
    if (r.url().includes('/assets/later/')) later.push(r.url())
  })
  await login(page)
  await openProject(page, 'Website')
  await openDoc(page, 'Website', [
    para('No diagram here.'),
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const a = 1' }] },
  ])
  await page.waitForTimeout(1500)
  expect(later).toEqual([])
})

/* ------------------------------------------------------ */

/** Text pasted where the caret is, as a clipboard would hand it over. */
async function paste(page: Page, text: string) {
  await page.evaluate((t) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    const el = document.activeElement as HTMLElement
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, text)
}

/** Through the API as the person signed in: the project's id, and a request. */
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

const SEQUENCE = '%% who asks whom\nsequenceDiagram\n  Alice->>Bob: Ready?\n  Bob-->>Alice: Ready.'

test('Mermaid pasted into a document, a description and an announcement is a diagram, drawn at once', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page)
  await openProject(page, 'Website')

  // A document: pasted on an empty line, it is a block in Mermaid, drawn.
  const { body } = await openDoc(page, 'Website', [para('Before.'), { type: 'paragraph' }])
  await body.locator('p').nth(1).click()
  await paste(page, FLOW)
  const inDoc = body.locator('[data-diagram-block]')
  await expect(inDoc).toHaveCount(1)
  await expect(inDoc.locator('[data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  await expect(inDoc.locator('pre')).toBeHidden()
  await expect(body.locator('p').filter({ hasText: 'A[Start]' })).toHaveCount(0)
  // Prose that opens with a diagram's word is pasted as prose.
  await body.locator('p').first().click()
  await page.keyboard.press('End')
  await paste(page, 'graph\nThe numbers went up.')
  await expect(inDoc).toHaveCount(1)
  await expect(body).toContainText('The numbers went up.')

  // A description.
  const pid = await projectId(page, 'Website')
  const title = `Described ${Date.now()}`
  expect((await call(page, `/projects/${pid}/tasks`, 'POST', { title })).status).toBe(201)
  await page.getByTestId('tool-tasks').click()
  await page.locator('[data-open-task]').filter({ hasText: title }).click()
  const description = page.getByTestId('task-body')
  await expect(description).toBeVisible({ timeout: 15_000 })
  await description.click()
  await paste(page, SEQUENCE)
  await expect(description.locator('[data-diagram-block] [data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  expect(decodeURIComponent((await description.locator('[data-diagram-picture]').getAttribute('src')) ?? '')).toContain('Alice')
  await page.keyboard.press('Escape')

  // An announcement: read in the list, drawn; opened and written in, pasted.
  const heading = `Flow ${Date.now()}`
  const made = await call(page, `/projects/${pid}/posts`, 'POST', {
    title: heading,
    body: {
      type: 'doc',
      content: [para('How a request goes:'), { type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: FLOW }] }],
    },
  })
  expect(made.status).toBe(201)
  await page.getByTestId('tool-posts').click()
  const card = page.locator('[data-post]').filter({ hasText: heading }).first()
  await expect(card.locator('[data-diagram-block] [data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  await card.locator('[data-open-post]').click()
  const post = page.getByTestId('post-body')
  await expect(post.locator('[data-diagram-block] [data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  await post.locator('p').first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await paste(page, SEQUENCE)
  await expect(post.locator('[data-diagram-block]')).toHaveCount(2)
  // Both drawn: the caret is on the line after the new one, in neither's code.
  await expect(post.locator('[data-diagram-block] [data-diagram-picture]')).toHaveCount(2, { timeout: 20_000 })
  await page.keyboard.type('After.')
  await expect(post.locator('p').filter({ hasText: 'After.' })).toHaveCount(1)
})

test('Mermaid pasted into a fresh code block is drawn when Escape leaves it, and on an arrow out of it', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  const { body } = await openDoc(page, 'Website', [para('Before.'), { type: 'paragraph' }, para('After.')])
  await body.locator('p').nth(1).click()
  await page.keyboard.type('```')
  await page.keyboard.press('Enter')
  const block = body.locator('[data-code-block]')
  await expect(block).toHaveCount(1)
  await paste(page, FLOW)
  // The caret is in it: its code, now a diagram's.
  await expect(block).toHaveAttribute('data-diagram-block')
  await expect(block.locator('[data-diagram-picture]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(block.locator('[data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  await expect(block.locator('pre')).toBeHidden()

  // Into its code with Code, and out past its last line with an arrow: drawn again.
  await block.hover()
  await block.locator('[data-diagram-tool="code"]').click()
  await expect(block.locator('pre')).toBeVisible()
  for (let i = 0; i < FLOW.split('\n').length + 1; i++) await page.keyboard.press('ArrowDown')
  await expect(block.locator('pre')).toBeHidden()
  await expect(block.locator('[data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
})

test('a block on Auto detect whose words are Mermaid is a diagram, and says Mermaid', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  const { body } = await openDoc(page, 'Website', [
    { type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: FLOW }] },
    { type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: 'graph\nis a word' }] },
  ])
  const blocks = body.locator('[data-code-block]')
  await expect(blocks.first().locator('[data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  await expect(blocks.nth(1)).not.toHaveAttribute('data-diagram-block', /.*/)
  await blocks.first().hover()
  await blocks.first().locator('[data-diagram-tool="code"]').click()
  await expect(blocks.first().getByTestId('code-language')).toContainText('Mermaid')
})

test('the preview opens whole, zooms and pans, writes the block, and Escape closes it', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page)
  await openProject(page, 'Website')
  const { body } = await openDoc(page, 'Website', [para('Above.'), mermaid(FLOW)])
  const block = body.locator('[data-diagram-block]')
  const picture = block.locator('[data-diagram-picture]')
  await expect(picture).toBeVisible({ timeout: 20_000 })

  // Double-click: the preview, drawn whole — the picture in it from its first frame.
  const heights = await drawnWhole(page, '[data-diagram-preview] [data-preview-picture]', () => picture.dblclick())
  expect(heights.length, `the preview's picture moved as it came: ${heights.join(' → ')}`).toBe(1)
  const preview = page.locator('[data-diagram-preview]')
  await expect(preview).toBeVisible()
  const shown = preview.locator('[data-preview-picture]')
  expect(await shown.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
  expect(await preview.locator('svg, foreignObject').count()).toBeLessThan(20)
  expect(await preview.locator('[data-preview-picture] *').count()).toBe(0)
  const field = preview.locator('textarea[data-preview-code]')
  await expect(field).toHaveValue(FLOW)
  await expect(preview.locator('[data-preview-status]')).toHaveText('No errors')

  // Zoom: the buttons, the keys and the wheel change the transform; Fit puts it back.
  const transform = () => shown.evaluate((img) => (img as HTMLElement).style.transform)
  const scaleOf = async () => Number(/scale\(([\d.]+)\)/.exec(await transform())?.[1])
  const fitted = await scaleOf()
  await preview.locator('[data-zoom="in"]').click()
  expect(await scaleOf()).toBeCloseTo(fitted * 1.25, 3)
  await preview.locator('[data-preview-stage]').click({ position: { x: 20, y: 20 } })
  await page.keyboard.press('-')
  expect(await scaleOf()).toBeCloseTo(fitted, 3)
  const stage = (await preview.locator('[data-preview-stage]').boundingBox())!
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2)
  await page.mouse.wheel(0, -200)
  await expect.poll(scaleOf).toBeGreaterThan(fitted)
  // A drag moves it.
  const before = await transform()
  await page.mouse.down()
  await page.mouse.move(stage.x + stage.width / 2 + 60, stage.y + stage.height / 2 + 40, { steps: 4 })
  await page.mouse.up()
  expect(await transform()).not.toBe(before)
  await page.keyboard.press('0')
  expect(await scaleOf()).toBeCloseTo(fitted, 3)

  // Written in: the picture redrawn, the block's code changed, a broken one said.
  await field.click()
  await field.press('End')
  await field.pressSequentially('\n  B --> C[Shipped]')
  await expect.poll(async () => decodeURIComponent((await shown.getAttribute('src')) ?? ''), { timeout: 10_000 }).toContain('Shipped')
  await expect.poll(() => block.locator('pre').textContent(), { timeout: 5_000 }).toContain('B --> C[Shipped]')
  await field.pressSequentially('\n  C -->')
  await expect(preview.locator('[data-preview-status]')).toContainText('Couldn’t draw this diagram.', { timeout: 10_000 })
  await expect(shown).toBeVisible()
  for (let i = 0; i < '\n  C -->'.length; i++) await field.press('Backspace')
  await expect(preview.locator('[data-preview-status]')).toHaveText('No errors', { timeout: 10_000 })

  // Escape: closed, and the block selected — the focus back in the body.
  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="file-body"]'))).toBe(true)
  await expect(page.getByTestId('file-body')).toBeVisible()

  // The bin takes it out, and one undo brings it back.
  await block.hover()
  await block.locator('[data-diagram-tool="remove"]').click()
  await expect(body.locator('[data-diagram-block]')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(body.locator('[data-diagram-block]')).toHaveCount(1)
})

test('read, the preview shows the code to select and copy, not to change; Comment is where words take comments', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page)
  await openProject(page, 'Website')
  const pid = await projectId(page, 'Website')
  const heading = `Read flow ${Date.now()}`
  expect(
    (await call(page, `/projects/${pid}/posts`, 'POST', { title: heading, body: { type: 'doc', content: [mermaid(FLOW)] } })).status,
  ).toBe(201)
  await page.getByTestId('tool-posts').click()
  const card = page.locator('[data-post]').filter({ hasText: heading }).first()
  const block = card.locator('[data-diagram-block]')
  await expect(block.locator('[data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  await block.hover()
  await expect(block.locator('[data-diagram-tool="remove"]')).toHaveCount(0)
  await expect(block.locator('[data-diagram-tool="comment"]')).toHaveCount(0)
  await block.locator('[data-diagram-tool="expand"]').click()
  const preview = page.locator('[data-diagram-preview]')
  await expect(preview.locator('[data-preview-picture]')).toBeVisible()
  await expect(preview.locator('textarea')).toHaveCount(0)
  await expect(preview.locator('[data-preview-code]')).toHaveText(FLOW)
  await expect(preview.locator('[data-preview-code]')).not.toHaveAttribute('contenteditable', /.*/)
  await expect(preview.locator('[data-code-copy]')).toBeVisible()
  await preview.locator('[data-preview-close]').click()
  await expect(preview).toHaveCount(0)

  // A document written together takes a comment on the diagram's code.
  const { body } = await openDoc(page, 'Website', [mermaid(FLOW)])
  await expect(page.locator('[data-together]')).toBeVisible({ timeout: 15_000 })
  const inDoc = body.locator('[data-diagram-block]')
  await expect(inDoc.locator('[data-diagram-picture]')).toBeVisible({ timeout: 20_000 })
  await inDoc.hover()
  await inDoc.locator('[data-diagram-tool="comment"]').click()
  const words = page.locator('[data-words-card]')
  await expect(words).toBeVisible()
  await expect(words.locator('[data-thread-words]')).toContainText('A[Start]')
  await page.getByTestId('comment-on-words-field').fill('Is Done the end?')
  await page.getByTestId('comment-on-words-field').press('Enter')
  await expect(words.locator('[data-thread] [data-comment]')).toContainText('Is Done the end?')
  // The picture stays up, and carries the thread.
  await expect(inDoc.locator('[data-diagram-picture]')).toBeVisible()
  await expect(inDoc.locator('[data-diagram]')).toHaveAttribute('data-comment', /.+/, { timeout: 10_000 })
})
