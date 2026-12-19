import { deflateSync } from 'node:zlib'
import { test, expect, type Page } from '@playwright/test'
import { login, openAccount } from './helpers.js'

/**
 * A first visit, the cache cold — the author's report of 2 December 2026:
 * Files' pictures that did not load, and the face in the top
 * bar drawn in pieces. The calendar's half is in `calendar.spec.ts`.
 */

/** A picture as a PNG, written here: one colour, or noise that does not
    compress — a photograph's weight. */
function png(w: number, h: number, rgb: number[] | 'noise'): Buffer {
  const row = () =>
    Buffer.concat([
      Buffer.from([0]),
      rgb === 'noise'
        ? Buffer.from(Array.from({ length: w * 3 }, () => Math.floor(Math.random() * 256)))
        : Buffer.from(Array.from({ length: w }, () => rgb).flat()),
    ])
  const raw = Buffer.concat(Array.from({ length: h }, row))
  const crc = (buf: Buffer) => {
    let c = ~0
    for (const byte of buf) {
      c ^= byte
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    }
    return ~c >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head[8] = 8
  head[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw, { level: rgb === 'noise' ? 0 : 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const headers = async (page: Page) => {
  const token = await page.evaluate(() => (JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }).access_token)
  return { authorization: `Bearer ${token}`, 'x-api-version': '1' }
}

/** Every picture in Files, as it stands: loaded and drawn, or not. */
const thumbs = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLImageElement>('img[data-file-thumb]')].map((i) => ({
      drawn: i.complete && i.naturalWidth > 0 && getComputedStyle(i).display !== 'none' && getComputedStyle(i).visibility !== 'hidden',
    })),
  )

test('Files draws every picture on a first visit, and on one opened after its links ran out', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await login(page)
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const h = await headers(page)
  const made = (await (
    await page.request.post('/api/projects', {
      headers: { ...h, 'content-type': 'application/json' },
      data: { name: `Pictures ${Date.now()}` },
    })
  ).json()) as { id: string; slug: string }
  const N = 8
  for (let i = 0; i < N; i++) {
    const up = await page.request.post(`/api/projects/${made.id}/uploads`, {
      headers: h,
      multipart: { file: { name: `picture-${i}.png`, mimeType: 'image/png', buffer: png(96, 64, [30 * i, 120, 255 - 30 * i]) } },
    })
    expect(up.ok()).toBe(true)
  }
  const files = `/${ws}/${made.slug}/files`

  /* The first visit: a page with nothing of this project kept, every
     picture asked for with the browser's pass to its files — never a 403. */
  const refused: string[] = []
  page.on('response', (r) => {
    if (r.url().includes('/api/blob/') && r.status() !== 200) refused.push(`${r.status()} ${r.url()}`)
  })
  await page.goto(files)
  await expect.poll(async () => (await thumbs(page)).filter((t) => t.drawn).length, { timeout: 15_000 }).toBe(N)
  expect(refused).toEqual([])

  /*
   * And the next morning: the screen opens on the answer this device
   * kept (`data/memory.ts`), whose links were signed for an hour that has
   * gone — each picture refused before the server's new answer brings a
   * new link. Faked here by handing the page links that ran out in 2023,
   * kept, and a new answer held back a moment, as a slow line holds it.
   */
  await page.route(/\/api\/projects\/[^/]+\/files\?/, async (route) => {
    const res = await route.fetch()
    const body = (await res.text()).replace(/token=\d+\./g, 'token=1700000000.')
    await route.fulfill({ response: res, body })
  })
  await page.reload()
  /* Its rows, each with a picture that will not load: refused, it is put away. */
  await expect(page.locator('[data-file]')).toHaveCount(N, { timeout: 15_000 })
  /* Kept on the device as it lands. */
  await page.waitForTimeout(1500)
  await page.unroute(/\/api\/projects\/[^/]+\/files\?/)
  await page.route(/\/api\/projects\/[^/]+\/files\?/, async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue().catch(() => {})
  })
  refused.length = 0
  await page.reload()
  /* The links that ran out are refused, as they should be ... */
  await expect.poll(() => refused.length, { timeout: 15_000 }).toBeGreaterThan(0)
  /* ... and every picture is drawn once the new ones come: none left
     hidden for the visit. */
  await expect.poll(async () => (await thumbs(page)).filter((t) => t.drawn).length, { timeout: 15_000 }).toBe(N)
  await page.unroute(/\/api\/projects\/[^/]+\/files\?/)
})

test('the face in the top bar is drawn whole on a first visit, never a band at a time as its bytes come', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await login(page)
  const h = await headers(page)
  /* A face somebody uploaded before faces were made small: a photograph's
     weight of PNG, the bytes not in this browser yet. */
  const up = await page.request.post('/api/me/avatar', {
    headers: h,
    multipart: { file: { name: 'me.png', mimeType: 'image/png', buffer: png(480, 480, 'noise') } },
  })
  expect(up.ok()).toBe(true)
  try {
    /* The page's own files are in the browser's cache already; the face
       comes over a slow line, so it arrives a piece at a time. */
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 40,
      downloadThroughput: (2 * 1024 * 1024) / 8,
      uploadThroughput: (2 * 1024 * 1024) / 8,
    })
    /* Every frame of the new page: the bar's face as it is drawn, and the
       height of its place — `drawnWhole`'s measure, kept across the reload
       that `drawnWhole` itself would not outlive. */
    await page.addInitScript(() => {
      const w = window as unknown as { partial: number; whole: number; heights: number[] }
      w.partial = 0
      w.whole = 0
      w.heights = []
      const look = () => {
        const place = document.querySelector('[data-testid="my-presence"]')
        const h = place ? Math.round(place.getBoundingClientRect().height) : 0
        if (h > 0 && w.heights[w.heights.length - 1] !== h) w.heights.push(h)
        const face = document.querySelector<HTMLImageElement>('[data-testid="my-presence"] img')
        if (face) {
          if (face.complete && face.naturalWidth > 0) w.whole++
          else w.partial++
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await page.reload()
    /* Drawn once it is all here, and never before. */
    await expect.poll(() => page.evaluate(() => (window as unknown as { whole: number }).whole), { timeout: 20_000 }).toBeGreaterThan(0)
    expect(await page.evaluate(() => (window as unknown as { partial: number }).partial), 'frames with the face half loaded').toBe(0)
    const heights = await page.evaluate(() => (window as unknown as { heights: number[] }).heights)
    expect(heights.length, `the bar's face moved: ${heights.join(' → ')}`).toBe(1)
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  } finally {
    await page.request.delete('/api/me/avatar', { headers: h })
  }
})

test('a face chosen is sent small: 512 pixels a side at most, a fraction of the photograph it was', async ({ page }) => {
  await login(page)
  await openAccount(page)
  const h = await headers(page)
  const photo = png(900, 900, 'noise')
  try {
    await page.getByTestId('my-avatar').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: photo })
    await expect(page.getByTestId('drop-avatar')).toBeVisible({ timeout: 20_000 })
    const face = page.locator('[data-testid="my-presence"] img').first()
    await expect.poll(() => face.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 20_000 }).toBeGreaterThan(0)
    const sent = await face.evaluate(async (i: HTMLImageElement) => {
      const bytes = (await (await fetch(i.src)).arrayBuffer()).byteLength
      return { bytes, side: Math.max(i.naturalWidth, i.naturalHeight) }
    })
    expect(sent.side).toBeLessThanOrEqual(512)
    expect(sent.bytes, `${sent.bytes} bytes of ${photo.length}`).toBeLessThan(photo.length / 3)
  } finally {
    await page.request.delete('/api/me/avatar', { headers: h })
  }
})
