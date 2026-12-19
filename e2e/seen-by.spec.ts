import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, invitationTo, login, openProject, PASSWORD } from './helpers.js'

/*
 * Seen by, under an announcement and in a document's head.
 * Who may mark and who is counted is
 * asked of the server as each of them in `server/test/seen-by.test.ts`;
 * this is two people: one opens it, and the other, looking at it, sees
 * their face arrive without a reload.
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

const doc = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })

test('opening an announcement or a document puts your face on it for the others, without a reload', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await login(page)
  await page.goto('/')
  const stamp = Date.now()
  const email = `rio${stamp}@example.com`
  const name = `Rio ${stamp}`

  /* Another member of Onboarding, who joins by the invitation. */
  const { projects } = await asMe<{ projects: { id: string; slug: string; name: string }[] }>(page, 'GET', '/projects')
  const onboarding = projects.find((p) => p.name === 'Onboarding')!
  const invite = await asMe<{ token?: string }>(page, 'POST', '/invites', { email, project_ids: [onboarding.id] })
  const them = await (await browser.newContext()).newPage()
  await them.goto(await invitationTo(email, invite.token))
  await them.getByTestId('join-name').fill(name)
  await them.getByTestId('join-email').fill(email)
  await them.getByTestId('join-password').fill(PASSWORD)
  await them.getByTestId('join').click()
  await expect(them.getByTestId('nav-my')).toBeVisible({ timeout: 20_000 })

  /* An announcement and a document, both the project's. */
  const title = `Launch moved to Friday ${stamp}`
  const post = await asMe<{ id: string }>(page, 'POST', `/projects/${onboarding.id}/posts`, {
    title,
    body: doc('The printer needs two more days.'),
  })
  const file = await asMe<{ id: string }>(page, 'POST', `/projects/${onboarding.id}/files`, {
    name: `Launch plan ${stamp}`,
    body: doc('Friday.'),
  })
  const number = (await asMe<{ file: { number: number } }>(page, 'GET', `/files/${file.id}`)).file.number

  /* Its author, on it: Rio is among those who have not seen it yet. */
  await openProject(page, 'Onboarding')
  await page.getByTestId('tool-posts').click()
  const card = page.locator('[data-post]').filter({ hasText: title }).first()
  await expect(card).toBeVisible({ timeout: 15_000 })
  await card.locator('[data-open-post]').click()
  await expect(page.getByTestId('post-title')).toHaveValue(title, { timeout: 15_000 })
  const line = page.locator('[data-seen-line]')
  await expect(line).toContainText('Not seen yet')
  await expect(line.locator(`[data-seen-face="${name}"]`)).toHaveCount(0)
  const heights = await drawnWhole(page, '[data-seen-panel]', () => page.getByTestId('seen-by').click())
  expect(heights.length, `the panel changed height as it opened: ${heights.join(' → ')}`).toBe(1)
  await expect(page.locator(`[data-seen-panel] [data-seen-row="${name}"]`)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-seen-panel]')).toHaveCount(0)

  /* Rio opens it: the screen says so, once. */
  await openProject(them, 'Onboarding')
  await them.getByTestId('tool-posts').click()
  const theirCard = them.locator('[data-post]').filter({ hasText: title }).first()
  await expect(theirCard).toBeVisible({ timeout: 15_000 })
  const marked = them.waitForResponse((r) => r.url().endsWith(`/api/posts/${post.id}/seen`) && r.request().method() === 'POST')
  await theirCard.locator('[data-open-post]').click()
  expect((await marked).status()).toBe(200)
  /* Their own face is on it at once. */
  await expect(them.locator(`[data-seen-line] [data-seen-face="${name}"]`)).toBeVisible()

  /* And on the author's screen, which nobody reloaded. */
  await expect(line.locator(`[data-seen-face="${name}"]`)).toBeVisible({ timeout: 10_000 })
  await expect(line).toContainText(`Seen by ${name}`)

  /* The document: the same, first in its ⋯, the faces at the row's end. */
  const ws = new URL(page.url()).pathname.split('/')[1]!
  await page.goto(`/${ws}/${onboarding.slug}/files/${number}`)
  await expect(page.locator('[data-seen-faces]')).toHaveCount(0)
  const docMarked = them.waitForResponse((r) => r.url().endsWith(`/api/files/${file.id}/seen`) && r.request().method() === 'POST')
  await them.goto(`/${ws}/${onboarding.slug}/files/${number}`)
  expect((await docMarked).status()).toBe(200)
  await page.getByTestId('file-menu').click()
  const row = page.getByTestId('seen-by')
  await expect(row.locator(`[data-seen-face="${name}"]`)).toBeVisible({ timeout: 10_000 })
  await row.click()
  await expect(page.locator(`[data-seen-panel] [data-seen-row="${name}"]`)).toBeVisible()
  await them.context().close()
})
