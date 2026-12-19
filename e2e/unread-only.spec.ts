import { test, expect, type Page } from '@playwright/test'
import { login } from './helpers.js'

/*
 * Unread only, on the Chats page.
 * What Mark all as read reads is asked of the server in
 * `server/test/unread-only.test.ts`; this is the page: the filter, a room
 * read staying in the list until it opens again, the choice kept on the
 * device, and Mark all as read clearing the counts where they are.
 */

async function asMe<T>(page: Page, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  return page.evaluate(
    async ([p, i]) => {
      const s = JSON.parse(localStorage.getItem('session') ?? 'null') as { access_token: string }
      const r = await fetch(`/api${p}`, {
        method: i.method ?? 'GET',
        headers: { 'content-type': 'application/json', 'x-api-version': '1', authorization: `Bearer ${s.access_token}` },
        ...(i.body !== undefined ? { body: JSON.stringify(i.body) } : {}),
      })
      return (await r.json()) as unknown
    },
    [path, init] as const,
  ) as Promise<T>
}

test('Unread shows only rooms with something new, keeps a room read until the list opens again, and Mark all as read clears them', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const { projects } = await asMe<{ projects: { id: string; name: string }[] }>(page, '/projects')
  const project = projects.find((p) => p.name === 'Acme rebrand')!.id
  const stamp = Date.now() % 100000
  /* Three channels: two somebody else speaks in, one quiet. */
  const made: Record<string, string> = {}
  for (const n of ['news', 'more', 'quiet']) {
    made[n] = (
      await asMe<{ id: string }>(page, `/projects/${project}/conversations`, { method: 'POST', body: { name: `${n}-${stamp}` } })
    ).id
  }
  const { token } = await asMe<{ token: string }>(page, '/agents', {
    method: 'POST',
    body: { name: `Speaker ${stamp}`, project_ids: [project], reach: 'mcp' },
  })
  for (const n of ['news', 'more']) {
    const status = await page.evaluate(
      async ([r, t]) =>
        (
          await fetch(`/api/conversations/${r}/messages`, {
            method: 'POST',
            headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', 'x-api-version': '1' },
            body: JSON.stringify({
              body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Something new' }] }] },
            }),
          })
        ).status,
      [made[n]!, token] as const,
    )
    expect(status).toBe(201)
  }

  await page.goto(`/${ws}/chat`)
  const row = (n: string) => page.locator(`[data-chat-row$="${n}-${stamp}"]`)
  await expect(row('quiet')).toBeVisible({ timeout: 30_000 })
  const only = page.getByTestId('chats-unread-only')
  await expect(only).toHaveAttribute('aria-pressed', 'false')

  /* On: the two with something new, and not the quiet one. */
  await only.click()
  await expect(only).toHaveAttribute('aria-pressed', 'true')
  await expect(row('news')).toBeVisible()
  await expect(row('more')).toBeVisible()
  await expect(row('quiet')).toHaveCount(0)

  /* Read on another device: the row stays where it is, its count gone. */
  const before = await row('more').boundingBox()
  await asMe(page, `/conversations/${made.more}/read`, { method: 'POST' })
  await expect(row('more').locator('[data-room-count]')).toHaveCount(0, { timeout: 15_000 })
  await expect(row('more')).toBeVisible()
  expect((await row('more').boundingBox())!.y).toBe(before!.y)

  /* Opened again, the list leaves it out — and the choice was kept on the device. */
  await page.reload()
  await expect(page.getByTestId('chats-unread-only')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
  await expect(row('news')).toBeVisible({ timeout: 15_000 })
  await expect(row('more')).toHaveCount(0)

  /* Mark all as read: the counts go at once, the rows stay. */
  await page.getByTestId('chats-read-all').click()
  await expect(row('news').locator('[data-room-count]')).toHaveCount(0)
  await expect(row('news')).toBeVisible()
  await expect
    .poll(async () => {
      const { conversations } = await asMe<{ conversations: { id: string; unread: number | string }[] }>(page, '/conversations')
      return conversations.filter((c) => (c.id === made.news || c.id === made.more) && Number(c.unread) > 0).length
    })
    .toBe(0)
  await page.reload()
  await expect(page.getByText('No unread messages')).toBeVisible({ timeout: 30_000 })

  /* Off again, everything. */
  await page.getByTestId('chats-unread-only').click()
  await expect(row('quiet')).toBeVisible()
  await expect(row('news')).toBeVisible()
})
