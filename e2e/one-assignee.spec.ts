import { test, expect } from '@playwright/test'
import { login, make, openProject } from './helpers.js'

/*
 * One person on a task, unless the project says several.
 *
 * A new project keeps a task to one person: the menu on its face is a
 * choice, and a pick is the answer and closes it. Turned on in the
 * project's settings, the same menu ticks each person and stays open.
 */
test('in a new project the person menu picks one and closes; turned on in Settings, it picks two', async ({ page }) => {
  await login(page)
  const stamp = Date.now()
  const name = `Pairs ${stamp}`
  /* A project of its own, with one more person on it than its maker, so
     there are two to pick. */
  const made = await page.evaluate(async (name) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string; actor_id?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const p = (await (await fetch('/api/projects', { method: 'POST', headers: h, body: JSON.stringify({ name }) })).json()) as {
      id: string
    }
    const { people } = (await (await fetch('/api/people', { headers: h })).json()) as {
      people: { actor_id: string; agent?: boolean }[]
    }
    const other = people.find((x) => !x.agent && x.actor_id !== s.actor_id)
    if (!other) return { error: 'nobody else in the studio' }
    const added = await fetch(`/api/projects/${p.id}/members`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ actor_id: other.actor_id }),
    })
    if (!added.ok) return { error: `members ${added.status}` }
    return { id: p.id }
  }, name)
  if ('error' in made) throw new Error(String(made.error))
  await page.reload()
  await openProject(page, name)
  await page.getByTestId('tool-tasks').click()

  const title = `Whose ${stamp}`
  await make(page, page.getByTestId('create-new-task'), title)
  const row = page.locator('[data-task]').filter({ hasText: title }).first()
  const face = row.locator('[data-who]')
  await expect(face).toBeVisible({ timeout: 15_000 })

  /* Off: a choice. The first person is the answer and the menu goes. */
  await face.click()
  const menu = page.locator('[data-who-menu]')
  await expect(menu).toBeVisible()
  const people = menu.locator('[data-who-pick]:not([data-who-pick="nobody"])')
  await expect(people.first()).toHaveAttribute('role', 'menuitemradio')
  const first = (await people.nth(0).getAttribute('data-who-pick'))!
  const second = (await people.nth(1).getAttribute('data-who-pick'))!
  await people.nth(0).click()
  await expect(menu).toHaveCount(0)
  await expect(face).toHaveAttribute('data-who', first, { timeout: 15_000 })
  /* The other one replaces them: still one. */
  await face.click()
  await menu.locator(`[data-who-pick="${second}"]`).click()
  await expect(menu).toHaveCount(0)
  await expect(face).toHaveAttribute('data-who', second, { timeout: 15_000 })

  /* Turned on in the project's settings. */
  await page.getByTestId('tool-settings').click()
  const several = page.getByTestId('several-assignees')
  await expect(several).toBeVisible({ timeout: 15_000 })
  await expect(several).not.toBeChecked()
  /* Waited for: the next pick must find the switch already on the server. */
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/api/projects/${made.id}`) && r.ok())
  await several.click()
  await expect(several).toBeChecked()
  await saved
  await page.getByTestId('tool-tasks').click()

  /* On: the menu ticks each person and stays open for the next. */
  await expect(face).toBeVisible({ timeout: 15_000 })
  await face.click()
  await expect(menu).toBeVisible()
  await expect(menu.locator(`[data-who-pick="${first}"]`)).toHaveAttribute('role', 'menuitemcheckbox')
  await menu.locator(`[data-who-pick="${first}"]`).click()
  await expect(menu).toBeVisible()
  await expect(menu.locator('[data-who-pick][aria-checked="true"]')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(face).toHaveAttribute('data-who', `${second},${first}`, { timeout: 15_000 })
  await expect(row.locator('[data-who-more]')).toHaveText('+1')

  /* And it holds: the server has both — once the write the face showed at once has landed. */
  const held = () =>
    page.evaluate(async (title) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const r = await fetch(`/api/search?q=${encodeURIComponent(title)}&type=task`, {
        headers: { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1' },
      })
      const { results } = (await r.json()) as { results: { id: string }[] }
      const t = await fetch(`/api/tasks/${results[0]?.id}`, {
        headers: { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1' },
      })
      return ((await t.json()) as { task: { assignee_ids: string[] } }).task.assignee_ids
    }, title)
  await expect.poll(held, { timeout: 10_000 }).toEqual([second, first])
})
