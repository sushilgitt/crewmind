import { test, expect, type Page } from '@playwright/test'
import { login, openProject } from './helpers.js'

/*
 * A room unread again from a message.
 * What the server keeps is asked in
 * `server/test/mark-unread.test.ts`; this is the press: the menu's row and
 * ⌥-click put the New line over the message where it stands, the room counts
 * again once it is left, and it opens on the line the next time.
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

async function openChat(page: Page) {
  await openProject(page, 'Acme rebrand')
  await page.getByTestId('tool-messages').click()
  await expect(page.getByLabel('Message').first()).toBeVisible({ timeout: 30_000 })
}

test('Mark unread and ⌥-click put the line over a message, and the room opens there again', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const { projects } = await asMe<{ projects: { id: string; name: string }[] }>(page, '/projects')
  const project = projects.find((p) => p.name === 'Acme rebrand')!.id
  const { conversations } = await asMe<{ conversations: { id: string; project_id: string | null; created_at: string }[] }>(
    page,
    '/conversations',
  )
  const room = conversations.filter((c) => c.project_id === project).sort((a, b) => a.created_at.localeCompare(b.created_at))[0]!.id
  /* Somebody else to have said things: an agent on the project. */
  const { token } = await asMe<{ token: string }>(page, '/agents', {
    method: 'POST',
    body: { name: `Writer ${Date.now() % 100000}`, project_ids: [project], reach: 'mcp' },
  })

  await openChat(page)
  const stamp = Date.now()
  for (const w of ['first', 'second', 'third']) {
    const status = await page.evaluate(
      async ([r, t, text]) =>
        (
          await fetch(`/api/conversations/${r}/messages`, {
            method: 'POST',
            headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', 'x-api-version': '1' },
            body: JSON.stringify({ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } }),
          })
        ).status,
      [room, token, `${w} to come back to ${stamp}`] as const,
    )
    expect(status).toBe(201)
  }
  const row = (w: string) => page.locator('[data-history] [data-message]').filter({ hasText: `${w} to come back to ${stamp}` })
  await expect(row('third')).toBeVisible({ timeout: 15_000 })
  const line = page.locator('[data-history] [data-unread-line]')

  /* From the menu: the line over "second", saying two, and "second" kept where it stood. */
  await row('second').hover()
  /* By its foot: the line breaks the run, so it says who again over its words. */
  const foot = async (w: string) => {
    const b = (await row(w).boundingBox())!
    return b.y + b.height
  }
  const stood = await foot('second')
  await row('second').getByTestId('message-menu').click()
  await page.getByTestId('mark-unread').click()
  await expect(line).toHaveCount(1)
  await expect(line).toContainText('2 new messages')
  const over = async (w: string) => {
    const l = (await line.boundingBox())!
    const m = (await row(w).boundingBox())!
    expect(l.y + l.height).toBeLessThanOrEqual(m.y + 1)
    expect(m.y - (l.y + l.height)).toBeLessThan(40)
  }
  await over('second')
  expect(Math.abs((await foot('second')) - stood)).toBeLessThan(2)

  /* ⌥-click on "third": the line moves down to it. */
  await row('third')
    .locator('p')
    .first()
    .click({ modifiers: ['Alt'] })
  await expect(line).toContainText('1 new message')
  await over('third')

  /* The server counts it, on every device, and the room open does not read it away. */
  await expect
    .poll(async () => {
      const { conversations: now } = await asMe<{ conversations: { id: string; unread: number | string }[] }>(page, '/conversations')
      return Number(now.find((c) => c.id === room)!.unread)
    })
    .toBe(1)

  /* Left and opened again: on the line, over "third". */
  await page.goto('/')
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  await openChat(page)
  await expect(line).toHaveCount(1, { timeout: 15_000 })
  await over('third')
  await expect(row('third')).toBeInViewport()
})
