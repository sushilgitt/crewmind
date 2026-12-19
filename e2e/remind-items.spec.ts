import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, login, openProject } from './helpers.js'

/**
 * Remind me on a message and on an announcement.
 * The rules the server keeps
 * — whose, on what, asked again when it comes — are `remind-items.test.ts`;
 * this is the message's ⋯ menu, the announcement's bell, and the note that
 * opens the room at the message.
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

async function say(page: Page, words: string) {
  const line = page.locator('[data-chat-composer]').first().getByLabel('Message')
  await line.fill(words)
  await line.press('Enter')
  const found = page.locator('[data-history] [data-message]').filter({ hasText: words })
  await expect(found).toBeVisible({ timeout: 15_000 })
  return page.locator(`[data-history] [data-message-id="${await found.getAttribute('data-message-id')}"]`)
}

test('a reminder is set on a message from its ⋯ menu, says when, and is still there after a reload', async ({ page }) => {
  await login(page)
  await openProject(page, 'Acme rebrand')
  await page.getByTestId('tool-messages').click()
  await expect(page.getByLabel('Message').first()).toBeVisible({ timeout: 30_000 })
  const words = `Remind me of this ${Date.now()}`
  const row = await say(page, words)
  const id = await row.getAttribute('data-message-id')

  await row.hover()
  await row.getByTestId('message-menu').click()
  await expect(page.getByTestId('remind-message')).toHaveText('Remind me')
  // The task's menu, opened whole where the ⋯ was.
  const heights = await drawnWhole(page, '[data-remind-menu]', () => page.getByTestId('remind-message').click())
  expect(heights).toHaveLength(1)
  const menu = page.locator('[data-remind-menu]')
  await expect(menu.locator('[data-remind-now]')).toHaveText('No reminder set')
  await expect(menu.locator('[data-remind-pick="remove"]')).toHaveCount(0)
  const put = page.waitForResponse((r) => r.url().endsWith(`/api/messages/${id}/reminder`) && r.request().method() === 'PUT')
  await menu.locator('[data-remind-pick="tomorrow"]').click()
  await expect(menu).toHaveCount(0)
  expect((await put).status()).toBe(200)

  // Said at once on the menu's row.
  await row.hover()
  await row.getByTestId('message-menu').click()
  await expect(page.getByTestId('remind-message')).toHaveText(/^Reminder: Tomorrow, /)
  await page.keyboard.press('Escape')

  // The server has it: read again, the row still says so.
  await page.reload()
  const again = page.locator(`[data-history] [data-message-id="${id}"]`)
  await expect(again).toBeVisible({ timeout: 30_000 })
  await again.hover()
  await again.getByTestId('message-menu').click()
  await expect(page.getByTestId('remind-message')).toHaveText(/^Reminder: Tomorrow, /)

  // And taken off from the same menu.
  await page.getByTestId('remind-message').click()
  await expect(page.locator('[data-remind-now]')).toHaveText(/^Reminder: Tomorrow, /)
  const off = page.waitForResponse((r) => r.url().endsWith(`/api/messages/${id}/reminder`) && r.request().method() === 'DELETE')
  await page.locator('[data-remind-pick="remove"]').click()
  expect((await off).status()).toBe(200)
  await again.hover()
  await again.getByTestId('message-menu').click()
  await expect(page.getByTestId('remind-message')).toHaveText('Remind me')
})

test('a reminder that came opens the room at its message', async ({ page }) => {
  await login(page)
  await openProject(page, 'Acme rebrand')
  await page.getByTestId('tool-messages').click()
  await expect(page.getByLabel('Message').first()).toBeVisible({ timeout: 30_000 })
  const words = `Bring this back ${Date.now()}`
  const row = await say(page, words)
  const id = (await row.getAttribute('data-message-id'))!
  const { projects } = await asMe<{ projects: { id: string; name: string }[] }>(page, '/projects')
  const project = projects.find((p) => p.name === 'Acme rebrand')!.id
  const { conversations } = await asMe<{ conversations: { id: string; project_id: string | null; created_at: string }[] }>(
    page,
    '/conversations',
  )
  const room = conversations.filter((c) => c.project_id === project).sort((a, b) => a.created_at.localeCompare(b.created_at))[0]!.id

  /* The note the worker writes when the moment comes — the worker is not
     running beside the browser tests, so the inbox answers it. */
  await page.route('**/api/inbox', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const real = await route.fetch()
    const body = (await real.json()) as { notifications: unknown[]; unread: Record<string, string> }
    body.notifications = [
      {
        id: '00000000-0000-7000-8000-0000000e4e4d',
        reason: 'reminder',
        kind: 'reminder',
        what: 'Reminder',
        object_type: 'message',
        object_id: id,
        conversation_id: room,
        said_id: id,
        said_thread: id,
        said: words,
        said_by: 'Someone',
        room_name: 'main',
        room_channel: true,
        project_id: project,
        project_slug: 'acme-rebrand',
        title: null,
        read_at: null,
        created_at: new Date().toISOString(),
      },
      ...body.notifications,
    ]
    await route.fulfill({ response: real, json: body })
  })
  await page.getByTestId('tool-tasks').click()
  await page.getByTestId('nav-notifications').click()
  const note = page.locator('[data-note]').filter({ hasText: words })
  await expect(note).toBeVisible({ timeout: 15_000 })
  await expect(note).toHaveAttribute('data-kind', 'reminder')
  await expect(note).toContainText('Reminder')
  await note.click()
  await expect(page).toHaveURL(new RegExp(`/chat/${room}/${id}$`), { timeout: 15_000 })
  await expect(page.locator(`[data-history] [data-message-id="${id}"][data-found-at]`)).toBeVisible({ timeout: 15_000 })
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('a reminder is set on an announcement from the bell on its bar', async ({ page }) => {
  await login(page)
  await openProject(page, 'Onboarding')
  const title = `Remind announcement ${Date.now() % 1_000_000}`
  const { projects } = await asMe<{ projects: { id: string; name: string }[] }>(page, '/projects')
  const project = projects.find((p) => p.name === 'Onboarding')!.id
  await asMe(page, `/projects/${project}/posts`, {
    method: 'POST',
    body: { title, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Read me later.' }] }] } },
  })
  await page.getByTestId('tool-posts').click()
  await page.locator('[data-open-post]').filter({ hasText: title }).first().click()

  const bell = page.getByTestId('post-reminder')
  await expect(bell).toHaveAttribute('title', 'Remind me', { timeout: 15_000 })
  const heights = await drawnWhole(page, '[data-remind-menu]', () => bell.click())
  expect(heights).toHaveLength(1)
  const put = page.waitForResponse((r) => r.url().includes('/reminder') && r.request().method() === 'PUT')
  await page.locator('[data-remind-pick="next-week"]').click()
  // Lit and said before the server answers, and kept after a reload.
  await expect(bell).toHaveAttribute('title', /^Reminder: /)
  const at = await bell.getAttribute('data-at')
  expect(at).toBeTruthy()
  expect((await put).status()).toBe(200)
  await page.reload()
  await expect(page.getByTestId('post-reminder')).toHaveAttribute('title', /^Reminder: /, { timeout: 15_000 })
  expect(Date.parse((await page.getByTestId('post-reminder').getAttribute('data-at'))!)).toBe(Date.parse(at!))
})
