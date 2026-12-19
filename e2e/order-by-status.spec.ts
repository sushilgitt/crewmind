import { test, expect, type Page } from '@playwright/test'
import { add, login, make, openProject, viewAnswers } from './helpers.js'

/*
 * Ordered by status.
 * The project's lists in their order inside another grouping; Direction
 * turns the lists round and not the tasks inside one; not offered grouped
 * by list; kept when the project is left and opened again.
 */

async function api(page: Page) {
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('session')!).access_token as string)
  return { authorization: `Bearer ${token}`, 'x-api-version': '1', 'content-type': 'application/json' }
}

test('a list grouped by assignee orders by status in the project’s list order, and keeps it', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await login(page)
  const stamp = Date.now()
  const name = `By status ${stamp}`
  const t = (s: string) => `${s} ${stamp}`
  await add(page, 'new-project', name)
  await openProject(page, name)
  await page.getByTestId('tool-tasks').click()
  await make(page, page.getByTestId('create-new-task'), t('Apple'), t('Banana'), t('Cherry'), t('Date'))
  await expect(page.locator('[data-task]')).toHaveCount(4, { timeout: 15_000 })

  /* Each into a list of its own choosing, and a part under Apple, through
     the API: Banana and Date share the first list, Cherry the second,
     Apple the third. */
  const h = await api(page)
  const where = await page.evaluate(
    async ([hh, wanted]) => {
      const projects = (await (await fetch('/api/projects', { headers: hh })).json()) as { projects: { id: string; name: string }[] }
      const p = projects.projects.find((x) => x.name === wanted)!
      const lists = (await (await fetch(`/api/projects/${p.id}/lists`, { headers: hh })).json()) as {
        lists: { id: string; name: string }[]
      }
      const read = (await (await fetch(`/api/projects/${p.id}/tasks`, { headers: hh })).json()) as {
        tasks: { id: string; title: string }[]
      }
      return { project: p.id, lists: lists.lists, tasks: Object.fromEntries(read.tasks.map((x) => [x.title, x.id])) }
    },
    [h, name] as const,
  )
  expect(where.lists.length).toBeGreaterThanOrEqual(3)
  const [first, second, third] = where.lists
  for (const [title, list] of [
    [t('Banana'), first!],
    [t('Date'), first!],
    [t('Cherry'), second!],
    [t('Apple'), third!],
  ] as const) {
    const r = await page.request.patch(`/api/tasks/${where.tasks[title]}`, { headers: h, data: { list_id: list.id } })
    expect(r.ok()).toBe(true)
  }
  const part = await page.request.post(`/api/projects/${where.project}/tasks`, {
    headers: h,
    data: { title: t('Apple part'), parent_id: where.tasks[t('Apple')] },
  })
  expect(part.ok()).toBe(true)
  await page.reload()
  await expect(page.locator('[data-task]')).toHaveCount(5, { timeout: 20_000 })

  const rows = async () => (await page.locator('[data-task] [data-open-task]').allTextContents()).filter((x) => x.endsWith(String(stamp)))
  /* The manual order of the first list's two, as grouped by list draws it:
     the order a tie keeps. */
  const manual = (await rows()).filter((x) => x === t('Banana') || x === t('Date'))
  expect(manual).toHaveLength(2)

  // Grouped by list, it is not offered: every band is one list.
  await viewAnswers(page, true)
  const sort = page.getByTestId('view-sort')
  await expect(sort.locator('option[value="status"]')).toHaveCount(0)

  // Grouped by assignee it is, and orders by the lists.
  await page.getByTestId('view-group').selectOption('who')
  await expect(page).toHaveURL(/group=who/)
  await sort.selectOption('status')
  await expect(page).toHaveURL(/sort=status/)
  const byStatus = [...manual, t('Cherry'), t('Apple'), t('Apple part')]
  await expect.poll(rows).toEqual(byStatus)

  // Last to first turns the lists, not the two tasks that share one.
  await page.getByTestId('view-dir').locator('[data-pick="desc"]').click()
  await expect.poll(rows).toEqual([t('Apple'), t('Apple part'), t('Cherry'), ...manual])
  await page.getByTestId('view-dir').locator('[data-pick="asc"]').click()
  await expect.poll(rows).toEqual(byStatus)

  /* Left and opened again from the sidebar, with nothing in the address:
     the project is drawn the way it was last looked at, by status. */
  await page.goto('/')
  await openProject(page, name)
  await page.getByTestId('tool-tasks').click()
  await expect(page).toHaveURL(/sort=status/, { timeout: 15_000 })
  await expect(page).toHaveURL(/group=who/)
  await expect.poll(rows, { timeout: 15_000 }).toEqual(byStatus)

  /* Grouped by list again, it settles to manual: the menu says so and the
     mark does not light for it, while the address keeps it waiting. */
  await viewAnswers(page, true)
  await page.getByTestId('view-group').selectOption('list')
  await expect(sort).toHaveValue('manual')
  await expect(page).toHaveURL(/sort=status/)
  await expect(page.locator('[data-view-changed]')).toHaveCount(0)
  // And back to an assignee's bands, ordered by status again.
  await page.getByTestId('view-group').selectOption('who')
  await expect(sort).toHaveValue('status')
  await expect.poll(rows).toEqual(byStatus)
})
