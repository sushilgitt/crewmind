import { test, expect, type Browser, type Page } from '@playwright/test'
import { add, login, openProject, storedDoc } from './helpers.js'

/**
 * A link to a paragraph of a document. The
 * link is offered beside the paragraph under the hand; sent in a room and
 * pressed there, it opens the document at that paragraph, washed for a
 * moment, after other people have written above it and in it; and Back
 * returns to the room.
 */

async function aPage(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })).newPage()
  await login(page)
  return page
}

/** The document, open and bound to the shared state. */
async function together(page: Page) {
  await expect(page.locator('[data-together]')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('file-body')).toHaveAttribute('contenteditable', 'true')
}

/** Where a block stands under the top of the frame that scrolls the document. */
const standing = (page: Page, words: string) =>
  page.evaluate((w) => {
    const el = [...document.querySelectorAll<HTMLElement>('[data-testid="file-body"] [data-block]')].find((b) =>
      (b.textContent ?? '').startsWith(w),
    )
    const frame = document.querySelector<HTMLElement>('[data-foot]')
    if (!el || !frame) return null
    return Math.round(el.getBoundingClientRect().top - frame.getBoundingClientRect().top)
  }, words)

test('a link to a paragraph, sent in a room, opens the document there after others wrote above it and in it', async ({ browser }) => {
  test.setTimeout(120_000)
  const first = await aPage(browser)
  await openProject(first, 'Website')
  await first.getByTestId('tool-files').click()
  const name = `Anchored ${Date.now()}`
  await add(first, 'new-document', name)
  await first.locator('[data-file]').filter({ hasText: name }).first().locator('[data-open-file]').click()
  await expect(first.getByTestId('file-name')).toHaveValue(name, { timeout: 15_000 })
  await together(first)

  // A long document, written from outside as an agent writes one: the paragraph that matters far down it.
  const { id } = await storedDoc(first)
  await first.evaluate(async (fileId) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
    const filler = Array.from({ length: 40 }, (_, i) => p(`Filler paragraph ${i + 1}, words to scroll past.`))
    const body = {
      type: 'doc',
      content: [
        ...filler.slice(0, 30),
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Where it matters' }] },
        p('The paragraph that matters.'),
        ...filler.slice(30),
      ],
    }
    const r = await fetch(`/api/files/${fileId}`, {
      method: 'PATCH',
      headers: { 'x-api-version': '1', 'content-type': 'application/json', authorization: `Bearer ${s.access_token}` },
      body: JSON.stringify({ body }),
    })
    if (!r.ok) throw new Error(`PATCH ${r.status}`)
  }, id)
  const target = first.getByTestId('file-body').locator('p').filter({ hasText: 'The paragraph that matters.' })
  await expect(target).toHaveAttribute('data-block', /^[a-z0-9]{8}$/, { timeout: 15_000 })
  const anchor = (await target.getAttribute('data-block'))!

  // Under the hand, its link — the document's address and the paragraph's anchor — copied on a press.
  await target.scrollIntoViewIfNeeded()
  await target.hover()
  const link = first.locator('[data-block-link]')
  await expect(link).toHaveAttribute('data-block-link', anchor)
  await expect(link).toHaveCSS('opacity', '1')
  const href = (await link.getAttribute('href'))!
  expect(href).toMatch(new RegExp(`/files/[^/#]+#${anchor}$`))
  await link.click()
  expect(await first.evaluate(() => navigator.clipboard.readText())).toBe(href)
  // A heading has one too; an empty line has none to offer.
  const heading = first.getByTestId('file-body').locator('h2').filter({ hasText: 'Where it matters' })
  await heading.hover()
  await expect(link).toHaveAttribute('data-block-link', (await heading.getAttribute('data-block'))!)

  // Somebody else writes ten lines above it, and adds to it.
  const second = await aPage(browser)
  await second.goto(href.split('#')[0]!)
  await together(second)
  const body = second.getByTestId('file-body')
  await body.locator('p').first().click()
  await second.keyboard.press('ControlOrMeta+ArrowUp')
  for (let i = 1; i <= 10; i++) {
    await second.keyboard.type(`New opening line ${i}.`)
    await second.keyboard.press('Enter')
  }
  await body.locator('p').filter({ hasText: 'The paragraph that matters.' }).click()
  await second.keyboard.press('End')
  await second.keyboard.type(' Still the one.')
  await expect(first.getByTestId('file-body')).toContainText('New opening line 10.', { timeout: 10_000 })
  await expect(target).toContainText('Still the one.', { timeout: 10_000 })
  // The anchor stayed with its words through the edits.
  await expect(target).toHaveAttribute('data-block', anchor)

  // Sent in the project's room, and pressed there.
  await first.getByTestId('tool-messages').click()
  const line = first.locator('[data-chat-composer]').first().getByLabel('Message')
  await expect(line).toBeVisible({ timeout: 30_000 })
  await line.fill(`The part to read: ${href}`)
  await line.press('Enter')
  const sent = first.locator('[data-history] [data-message]').filter({ hasText: 'The part to read:' }).last()
  await expect(sent).toBeVisible({ timeout: 15_000 })
  const roomAt = new URL(first.url()).pathname
  await sent.locator(`a[href="${href}"]`).click()
  await expect(first).toHaveURL(href)
  const arrived = first.getByTestId('file-body').locator(`[data-block="${anchor}"]`)
  await expect(arrived).toContainText('The paragraph that matters. Still the one.', { timeout: 15_000 })
  // Washed for a moment.
  await expect(first.locator(`[data-block-flash="${anchor}"]`)).toBeAttached({ timeout: 5_000 })
  // Near the top of what is seen, and held there: measured, frame by frame, for a second and a half.
  await expect.poll(() => standing(first, 'The paragraph that matters.'), { timeout: 5_000 }).toBe(96)
  const drift = await first.evaluate(async () => {
    const frame = document.querySelector<HTMLElement>('[data-foot]')!
    const seen: number[] = []
    const t0 = performance.now()
    await new Promise<void>((done) => {
      const look = () => {
        const b = [...document.querySelectorAll<HTMLElement>('[data-testid="file-body"] [data-block]')].find((x) =>
          (x.textContent ?? '').startsWith('The paragraph that matters.'),
        )
        if (b) seen.push(Math.round(b.getBoundingClientRect().top - frame.getBoundingClientRect().top))
        if (performance.now() - t0 < 1500) requestAnimationFrame(look)
        else done()
      }
      requestAnimationFrame(look)
    })
    return { min: Math.min(...seen), max: Math.max(...seen) }
  })
  console.log(`  paragraph's place over 1.5 s: ${drift.min}–${drift.max}`)
  expect(drift.max - drift.min).toBeLessThanOrEqual(1)
  // The wash goes.
  await expect(first.locator('[data-block-flash]')).toHaveCount(0, { timeout: 5_000 })

  // Back is the room it was pressed in.
  await first.goBack()
  await expect(first).toHaveURL(new RegExp(`${roomAt}$`))
  await expect(first.locator('[data-chat-composer]').first()).toBeVisible()
  // And Forward the paragraph again.
  await first.goForward()
  await expect(first).toHaveURL(href)
  await expect.poll(() => standing(first, 'The paragraph that matters.'), { timeout: 10_000 }).toBe(96)
})

test('a link to a paragraph that is gone opens the document at the top, and says nothing', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  await page.getByTestId('tool-files').click()
  const name = `Gone anchor ${Date.now()}`
  await add(page, 'new-document', name)
  await page.locator('[data-file]').filter({ hasText: name }).first().locator('[data-open-file]').click()
  await expect(page.getByTestId('file-name')).toHaveValue(name, { timeout: 15_000 })
  await together(page)
  await page.getByTestId('file-body').click()
  for (let i = 1; i <= 40; i++) {
    await page.keyboard.type(`Line ${i}.`)
    await page.keyboard.press('Enter')
  }
  await expect(page.getByTestId('file-body').locator('p').filter({ hasText: 'Line 40.' })).toHaveAttribute('data-block', /.+/)
  const at = page.url().split('#')[0]!
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  /* Opened afresh: a `#…` changed on the page already open is a move on it, and leaves the page where it was. */
  await page.goto('about:blank')
  await page.goto(`${at}#zz9zz9zz`)
  await together(page)
  await page.waitForTimeout(1500)
  expect(await page.locator('[data-foot]').evaluate((f) => f.scrollTop)).toBe(0)
  await expect(page.locator('[data-block-flash]')).toHaveCount(0)
  expect(errors).toEqual([])
})
