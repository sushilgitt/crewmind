import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, login } from './helpers.js'

/**
 * What was shared in a room. A panel
 * where a thread stands, with its own address, three tabs, and a row that
 * opens the room at the message it came in.
 */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAATklEQVR4nO3PAQ3AIADAMEAO5hCMmbv4k71VsM197viT9XXA2wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmuM1z3AL/zAcRgtCDyAAAAAElFTkSuQmCC',
  'base64',
)

type Room = { ws: string; room: string; pic: string; doc: string; linked: string; url: string }

/* A project of its own, through the API, its channel holding a picture, a
   file, a link, and enough said after them that the link is off the screen. */
async function roomWithThings(page: Page): Promise<Room> {
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('session')!).access_token as string)
  const h = { authorization: `Bearer ${token}`, 'x-api-version': '1' }
  const json = { ...h, 'content-type': 'application/json' }
  const made = await page.request.post('/api/projects', { headers: json, data: { name: `Shared ${Date.now()}` } })
  expect(made.ok()).toBe(true)
  const { id } = (await made.json()) as { id: string }
  const all = (await (await page.request.get('/api/conversations', { headers: h })).json()) as {
    conversations: { id: string; project_id: string | null }[]
  }
  const room = all.conversations.find((c) => c.project_id === id)!.id
  const up = async (name: string, mimeType: string, buffer: Buffer) => {
    const r = await page.request.post(`/api/conversations/${room}/uploads`, { headers: h, multipart: { file: { name, mimeType, buffer } } })
    expect(r.ok()).toBe(true)
    return ((await r.json()) as { id: string }).id
  }
  const say = async (content: unknown[]) => {
    const r = await page.request.post(`/api/conversations/${room}/messages`, { headers: json, data: { body: { type: 'doc', content } } })
    expect(r.ok()).toBe(true)
    return ((await r.json()) as { id: string }).id
  }
  const pic = await up('shot.png', 'image/png', PNG)
  const doc = await up(`notes-${Date.now()}.txt`, 'text/plain', Buffer.from('hello'))
  await say([
    { type: 'attachment', attrs: { fileId: pic, name: 'shot.png', kind: 'image', pixelWidth: 80, pixelHeight: 40 } },
    { type: 'attachment', attrs: { fileId: doc, name: 'notes.txt', kind: 'file' } },
  ])
  const url = `https://example.com/shared-${Date.now()}`
  const linked = await say([{ type: 'paragraph', content: [{ type: 'text', text: `The brief is at ${url} for now` }] }])
  /* Four lines each, so forty of them are well past any window's height. */
  const lines = (i: number) => [0, 1, 2, 3].map((n) => ({ type: 'paragraph', content: [{ type: 'text', text: `Later line ${i}.${n}` }] }))
  for (let i = 0; i < 40; i++) await say(lines(i))
  const ws = new URL(page.url()).pathname.split('/')[1]!
  return { ws, room, pic, doc, linked, url }
}

test('a room’s media, files and links open beside it, each tab an address, and a link opens its message', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1600, height: 900 })
  await login(page)
  const r = await roomWithThings(page)
  await page.goto(`/${r.ws}/chat/${r.room}`)
  await expect(page.locator('[data-history] [data-message]').filter({ hasText: 'Later line 39.3' })).toBeVisible({ timeout: 20_000 })

  /* Opened whole: its height never changes once it is on the screen. */
  const heights = await drawnWhole(page, '[data-shared]', () => page.getByTestId('open-shared').click())
  expect(heights).toHaveLength(1)
  await expect(page).toHaveURL(new RegExp(`/chat/${r.room}/shared$`))
  // Beside the room, which stays.
  await expect(page.locator('[data-history]')).toBeVisible()

  const tile = page.locator(`[data-shared] [data-shared-item="${r.pic}"]`)
  await expect(tile.locator('img')).toBeVisible()
  await tile.click()
  await expect(page.locator('[data-lightbox]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-lightbox]')).toHaveCount(0)

  await page.getByTestId('shared-tab-files').click()
  await expect(page).toHaveURL(new RegExp(`/chat/${r.room}/shared\\?kind=files$`))
  await expect(page.locator(`[data-shared] [data-shared-item="${r.doc}"]`)).toBeVisible()
  await expect(page.locator(`[data-shared] [data-shared-item="${r.pic}"]`)).toHaveCount(0)

  await page.getByTestId('shared-tab-links').click()
  await expect(page).toHaveURL(new RegExp(`/chat/${r.room}/shared\\?kind=links$`))
  const row = page.locator(`[data-shared] [data-shared-go="${r.linked}"]`)
  await expect(row).toContainText(r.url)
  await expect(page.locator(`[data-shared] a[href="${r.url}"]`)).toHaveAttribute('target', '_blank')

  /* Back walks the tabs. */
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/chat/${r.room}/shared\\?kind=files$`))
  await page.goForward()
  await expect(row).toBeVisible()

  /* The row opens the room at its message, lit, and the list stays. */
  const message = page.locator(`[data-history] [data-message-id="${r.linked}"]`)
  /* At the newest message, as a reader who has been talking here is. */
  await page.locator('[data-history]').evaluate((h) => {
    h.scrollTop = h.scrollHeight
  })
  await expect(message).not.toBeInViewport()
  await row.click()
  await expect(message).toBeInViewport()
  await expect(page.locator('[data-shared]')).toBeVisible()

  await page.getByTestId('close-shared').click()
  await expect(page.locator('[data-shared]')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/chat/${r.room}$`))
})

/* Every picture in the room's history, its box each frame while `act` runs:
   how many sizes each one passed through, by the file it shows. */
async function sizesWhile(page: Page, act: () => Promise<unknown>, ms = 700): Promise<number[]> {
  await page.evaluate((span) => {
    const w = window as unknown as { boxes: Record<string, string>[] }
    w.boxes = []
    const until = performance.now() + span
    const look = () => {
      const now: Record<string, string> = {}
      for (const e of document.querySelectorAll('[data-history] [data-attachment]')) {
        const r = e.getBoundingClientRect()
        now[e.getAttribute('data-attachment') ?? ''] = `${Math.round(r.width)}x${Math.round(r.height)}`
      }
      w.boxes.push(now)
      if (performance.now() < until) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, ms)
  await act()
  await page.waitForTimeout(ms + 200)
  const boxes = await page.evaluate(() => (window as unknown as { boxes: Record<string, string>[] }).boxes)
  const ids = [...new Set(boxes.flatMap((b) => Object.keys(b)))]
  return ids.map((id) => new Set(boxes.map((b) => b[id]).filter(Boolean)).size)
}

test('the pictures in a room are laid out once as what was shared or a thread opens and shuts beside it, and a picture that cannot be drawn is its mark', async ({
  page,
}) => {
  /*
   * The room's column eased its width while the panel beside it grew, and
   * where the window had no room for both at full width every picture in
   * it was laid out again on every frame — stepping through its sizes as
   * the panel shut. Now the width changes once and what moves is drawn
   * with transform. `docs/specs/chat-threads.md`, "Nothing jerks".
   */
  test.setTimeout(90_000)
  /* Narrow enough that the room gives up width to what stands beside it. */
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page)
  const r = await roomWithThings(page)
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('session')!).access_token as string)
  const h = { authorization: `Bearer ${token}`, 'x-api-version': '1' }
  const up = async (name: string, mimeType: string, buffer: Buffer) => {
    const res = await page.request.post(`/api/conversations/${r.room}/uploads`, {
      headers: h,
      multipart: { file: { name, mimeType, buffer } },
    })
    expect(res.ok()).toBe(true)
    return ((await res.json()) as { id: string }).id
  }
  /* Pictures the browser cannot draw: a phone's HEIC, alone in a message
     and first in a gallery of them. */
  const HEIC = Buffer.from('not a picture this browser reads'.repeat(8))
  const heic = await up('IMG_2041.HEIC', 'image/heic', HEIC)
  const heicTile = await up('IMG_2042.HEIC', 'image/heic', HEIC)
  const four = []
  for (let i = 0; i < 3; i++) four.push(await up(`four-${i}.png`, 'image/png', PNG))
  const say = async (content: unknown[]) => {
    const said = await page.request.post(`/api/conversations/${r.room}/messages`, {
      headers: { ...h, 'content-type': 'application/json' },
      data: { body: { type: 'doc', content } },
    })
    expect(said.ok()).toBe(true)
  }
  await say([
    { type: 'paragraph', content: [{ type: 'text', text: 'From a phone' }] },
    { type: 'attachment', attrs: { fileId: heic, name: 'IMG_2041.HEIC', kind: 'image' } },
  ])
  await say([
    { type: 'paragraph', content: [{ type: 'text', text: 'Four of them' }] },
    { type: 'attachment', attrs: { fileId: heicTile, name: 'IMG_2042.HEIC', kind: 'image', pixelWidth: 80, pixelHeight: 40 } },
    ...four.map((id, i) => ({
      type: 'attachment',
      attrs: { fileId: id, name: `four-${i}.png`, kind: 'image', pixelWidth: 80, pixelHeight: 40 },
    })),
  ])

  await page.goto(`/${r.ws}/chat/${r.room}/shared`)
  await expect(page.locator('[data-shared] [data-shared-item]').first()).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('[data-history] [data-attachment]').first()).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(800)

  /* The tile whose picture will not draw shows the picture's mark, never
     the browser's broken frame. */
  const lost = page.locator(`[data-shared] [data-shared-item="${heic}"]`)
  await expect(lost.locator('[data-picture-mark]')).toBeVisible({ timeout: 15_000 })
  await expect(lost.locator('[data-picture-mark]')).toContainText('IMG_2041.HEIC')
  await expect(lost.locator('img')).toHaveCount(0)
  /* And in the room: alone in its message, and as a gallery's tile, the
     mark and the name on the picture's ground, in the picture's place. */
  /* At the newest, where they were said — read from further up, a picture
     off the screen is not asked for yet. */
  await page.locator('[data-history]').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  const alone = page.locator(`[data-history] span:has(> [data-attachment="${heic}"])`)
  await expect(alone.locator(':scope > [data-picture-mark]')).toContainText('IMG_2041.HEIC', { timeout: 15_000 })
  const box = (await alone.boundingBox())!
  expect([box.width, box.height]).toEqual([160, 120])
  const tile = page.locator(`[data-history] [data-gallery-tile]:has([data-attachment="${heicTile}"])`)
  await expect(tile.locator('[data-picture-mark]')).toContainText('IMG_2042.HEIC')
  /* No picture anywhere on the screen drawn as the browser's broken frame. */
  const broken = await page.locator('[data-shared] img, [data-history] img').evaluateAll(
    (all) =>
      all.filter((i) => {
        const img = i as HTMLImageElement
        const seen = getComputedStyle(img)
        return img.complete && img.naturalWidth === 0 && seen.visibility !== 'hidden' && seen.opacity !== '0'
      }).length,
  )
  expect(broken).toBe(0)

  // Shut, opened, a thread opened and shut: each picture changes size at most once.
  const shut = await sizesWhile(page, () => page.getByTestId('close-shared').first().click())
  expect(shut.length).toBeGreaterThan(0)
  for (const n of shut) expect(n).toBeLessThanOrEqual(2)
  for (const n of await sizesWhile(page, () => page.getByTestId('open-shared').click())) expect(n).toBeLessThanOrEqual(2)
  await page.waitForTimeout(300)
  await page.getByTestId('close-shared').first().click()
  await expect(page.locator('[data-shared]')).toHaveCount(0)
  const last = page.locator('[data-history] [data-message]').last()
  await last.hover()
  for (const n of await sizesWhile(page, () => last.getByRole('button', { name: 'Reply in thread' }).click()))
    expect(n).toBeLessThanOrEqual(2)
  await expect(page.locator('[data-thread]')).toBeVisible()
  for (const n of await sizesWhile(page, () => page.getByTestId('close-thread').first().click())) expect(n).toBeLessThanOrEqual(2)
  await expect(page.locator('[data-thread]')).toHaveCount(0)
})

test('a thread opened closes it, and it opened closes the thread', async ({ page }) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 1600, height: 900 })
  await login(page)
  const r = await roomWithThings(page)
  await page.goto(`/${r.ws}/chat/${r.room}/shared?kind=links`)
  await expect(page.locator('[data-shared]')).toBeVisible({ timeout: 20_000 })
  const last = page.locator('[data-history] [data-message]').filter({ hasText: 'Later line 39.3' })
  await last.hover()
  await last.getByTestId('reply-in-thread').click()
  await expect(page.locator('[data-thread]')).toBeVisible()
  await expect(page.locator('[data-shared]')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/chat/${r.room}$`))
  await page.getByTestId('open-shared').click()
  await expect(page.locator('[data-shared]')).toBeVisible()
  await expect(page.locator('[data-thread]')).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('it is a screen over the room, and a row goes back to the room at its message', async ({ page }) => {
    test.setTimeout(90_000)
    await login(page)
    const r = await roomWithThings(page)
    await page.goto(`/${r.ws}/chat/${r.room}/shared?kind=links`)
    await expect(page.locator('[data-shared]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-history]')).toBeHidden()
    const row = page.locator(`[data-shared] [data-shared-go="${r.linked}"]`)
    await expect(row).toContainText(r.url)
    await row.click()
    await expect(page.locator('[data-shared]')).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/chat/${r.room}$`))
    await expect(page.locator(`[data-history] [data-message-id="${r.linked}"]`)).toBeInViewport()
  })
})

test("a document's picture that will not load is its mark and its name, in the picture's place", async ({ page }) => {
  /* A task's description is written in the documents' editor: the same
     picture, the same mark — `pictureMark.tsx`. */
  await login(page)
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('session')!).access_token as string)
  const h = { authorization: `Bearer ${token}`, 'x-api-version': '1' }
  const json = { ...h, 'content-type': 'application/json' }
  const made = await page.request.post('/api/projects', { headers: json, data: { name: `Lost picture ${Date.now()}` } })
  expect(made.ok()).toBe(true)
  const { id } = (await made.json()) as { id: string }
  const { projects } = (await (await page.request.get('/api/projects', { headers: h })).json()) as {
    projects: { id: string; slug: string }[]
  }
  const slug = projects.find((p) => p.id === id)!.slug
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const up = (await (
    await page.request.post(`/api/projects/${id}/uploads`, {
      headers: h,
      multipart: {
        file: { name: 'IMG_2043.HEIC', mimeType: 'image/heic', buffer: Buffer.from('not a picture this browser reads'.repeat(8)) },
      },
    })
  ).json()) as { id: string }
  const task = (await (
    await page.request.post(`/api/projects/${id}/tasks`, { headers: json, data: { title: 'With a lost picture' } })
  ).json()) as {
    id: string
    number: number
  }
  const put = await page.request.patch(`/api/tasks/${task.id}`, {
    headers: json,
    data: {
      body: {
        type: 'doc',
        content: [
          { type: 'attachment', attrs: { fileId: up.id, name: 'IMG_2043.HEIC', kind: 'image', pixelWidth: 320, pixelHeight: 240 } },
        ],
      },
    },
  })
  expect(put.ok()).toBe(true)
  await page.goto(`/${ws}/${slug}/tasks/${task.number}`)
  const pic = page.locator(`[data-attachment="${up.id}"] [data-attachment-box]`)
  await expect(pic.locator('[data-picture-mark]')).toContainText('IMG_2043.HEIC', { timeout: 20_000 })
  /* In the place its size kept for it: 320 by 240, as it would have been. */
  const box = (await pic.boundingBox())!
  expect(Math.round(box.width)).toBe(320)
  expect(Math.round(box.height)).toBe(240)
})
