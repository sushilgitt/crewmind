import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, invitationTo, login, openProject, PASSWORD } from './helpers.js'

/*
 * Seen by on your own chat message, behind its ⋯.
 * Who is counted and who may ask is asked of the server in
 * `server/test/message-seen-by.test.ts`; this is two people: one writes,
 * the other opens the room, and the first sees it in the menu and its list.
 */

async function asMe<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([m, p, b]) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const r = await fetch(`/api${p}`, {
        method: m,
        headers: { 'content-type': 'application/json', 'x-api-version': '1', authorization: `Bearer ${s.access_token}` },
        ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
      })
      return (await r.json()) as unknown
    },
    [method, path, body] as const,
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

test('your own message says who has seen it, behind its ⋯, and lists them', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await login(page)
  await page.goto('/')
  const stamp = Date.now()
  const email = `sol${stamp}@example.com`
  const name = `Sol ${stamp}`

  /* Another member of Onboarding, who joins by the invitation. */
  const { projects } = await asMe<{ projects: { id: string; name: string }[] }>(page, 'GET', '/projects')
  const onboarding = projects.find((p) => p.name === 'Onboarding')!
  const invite = await asMe<{ token?: string }>(page, 'POST', '/invites', { email, project_ids: [onboarding.id] })
  const them = await (await browser.newContext()).newPage()
  await them.goto(await invitationTo(email, invite.token))
  await them.getByTestId('join-name').fill(name)
  await them.getByTestId('join-email').fill(email)
  await them.getByTestId('join-password').fill(PASSWORD)
  await them.getByTestId('join').click()
  await expect(them.getByTestId('nav-my')).toBeVisible({ timeout: 20_000 })

  /* The author writes in the project's room; nobody has read it yet. */
  await openProject(page, 'Onboarding')
  await page.getByTestId('tool-messages').click()
  await expect(page.getByLabel('Message').first()).toBeVisible({ timeout: 30_000 })
  const row = await say(page, `The printer needs two more days ${stamp}`)
  const id = (await row.getAttribute('data-message-id'))!
  await row.hover()
  await row.getByTestId('message-menu').hover()
  await row.getByTestId('message-menu').click()
  await expect(page.getByTestId('message-seen').locator('[data-row-words]')).toHaveText('Not seen yet')
  await page.keyboard.press('Escape')

  /* Sol opens the room: their screen says they read it. */
  await openProject(them, 'Onboarding')
  const marked = them.waitForResponse((r) => /\/api\/conversations\/[^/]+\/read$/.test(r.url()) && r.request().method() === 'POST')
  await them.getByTestId('tool-messages').click()
  await expect(them.locator('[data-history] [data-message]').filter({ hasText: String(stamp) })).toBeVisible({ timeout: 15_000 })
  expect((await marked).status()).toBe(200)

  /* The author's menu says so, read ahead from the ⋯ under the pointer. */
  const answer = await asMe<{ seen_count: number; not_yet_count: number }>(page, 'GET', `/messages/${id}/seen`)
  const total = answer.seen_count + answer.not_yet_count
  expect(answer.seen_count).toBe(1)
  await row.hover()
  await row.getByTestId('message-menu').hover()
  await row.getByTestId('message-menu').click()
  const seenRow = page.getByTestId('message-seen')
  await expect(seenRow.locator('[data-row-words]')).toHaveText(`Seen by 1 of ${total}`)
  // The faces of who has, at the row's end.
  await expect(seenRow.locator('[data-message-seen-faces] [data-seen-face]')).toHaveCount(1)

  /* Pressed, the list stands in the menu's place, whole. */
  const heights = await drawnWhole(page, '[data-message-seen-panel]', () => page.getByTestId('message-seen').click())
  expect(heights, `the list changed height as it opened: ${heights.join(' → ')}`).toHaveLength(1)
  const list = page.locator('[data-message-seen-panel]')
  await expect(list.locator(`[data-seen-part="seen"] [data-seen-row="${name}"]`)).toBeVisible()
  await expect(list.locator('[data-seen-part="seen"]')).toContainText('Seen · 1')
  await expect(list.locator(`[data-seen-part="not-yet"] [data-seen-row="${name}"]`)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)

  /* Somebody else's message has no such row. */
  await them.locator('[data-chat-composer]').first().getByLabel('Message').fill(`Got it ${stamp}`)
  await them.locator('[data-chat-composer]').first().getByLabel('Message').press('Enter')
  const theirs = page.locator('[data-history] [data-message]').filter({ hasText: `Got it ${stamp}` })
  await expect(theirs).toBeVisible({ timeout: 15_000 })
  await theirs.hover()
  await theirs.getByTestId('message-menu').click()
  await expect(page.getByTestId('copy-message-link')).toBeVisible()
  await expect(page.getByTestId('message-seen')).toHaveCount(0)
  await them.context().close()
})
