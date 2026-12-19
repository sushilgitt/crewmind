import { test, expect } from '@playwright/test'
import { login, openProject } from './helpers.js'

/**
 * No @ button with one other person or agent — `docs/specs/chat-composer.md`,
 * They are told every line anyway. It stays in a channel and in a
 * group conversation, and `@` typed by hand still opens the list.
 */
test('a conversation with one other person has no @ button; a group and a channel do', async ({ page }) => {
  test.setTimeout(60_000)
  await login(page)
  await page.getByTestId('start-dm').click()
  await page.getByTestId('new-chat-direct').click()
  await page.locator('[data-direct-to]').first().click()
  const field = page.getByLabel('Message')
  await expect(field).toBeVisible({ timeout: 15_000 })
  const line = page.locator('[data-chat-composer]').first()
  // The row is drawn — its # is there — and its @ is not.
  await expect(line.getByLabel('Mention a task')).toBeVisible()
  await expect(line.getByLabel('Mention someone')).toHaveCount(0)
  // Typed by hand, it still offers them.
  await field.click()
  await page.keyboard.type('@')
  await expect(page.locator('[data-mention-list]')).toBeVisible()
  await page.keyboard.press('Escape')

  // A group of three.
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('session')!).access_token as string)
  const h = { authorization: `Bearer ${token}`, 'x-api-version': '1' }
  const me = (await (await page.request.get('/api/me', { headers: h })).json()) as { actor: { id: string }; workspace: { slug: string } }
  const people = (await (await page.request.get('/api/people', { headers: h })).json()) as {
    people: { actor_id: string; agent?: boolean }[]
  }
  const two = people.people.filter((p) => p.actor_id !== me.actor.id && !p.agent).slice(0, 2)
  expect(two).toHaveLength(2)
  const group = await page.request.post('/api/conversations/direct', {
    headers: { ...h, 'content-type': 'application/json' },
    data: { actor_ids: two.map((p) => p.actor_id) },
  })
  const { id } = (await group.json()) as { id: string }
  await page.goto(`/${me.workspace.slug}/chat/${id}`)
  await expect(page.locator('[data-chat-composer]').first().getByLabel('Mention someone')).toBeVisible({ timeout: 15_000 })

  // A project's channel.
  await openProject(page, 'Acme rebrand')
  await page.getByTestId('tool-messages').click()
  await expect(page.locator('[data-chat-composer]').first().getByLabel('Mention someone')).toBeVisible({ timeout: 15_000 })
})
