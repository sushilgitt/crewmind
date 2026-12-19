import { test, expect, type Page } from '@playwright/test'
import { add, login, make, openProject, viewAnswers } from './helpers.js'

/*
 * Ordered by sprint.
 * The sprints in the order their bands stand, newest first; no sprint last;
 * Direction turns the sprints and not the tasks inside one; not offered,
 * and drawn as manual, grouped by sprint.
 */

async function api(page: Page) {
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('session')!).access_token as string)
  return { authorization: `Bearer ${token}`, 'x-api-version': '1', 'content-type': 'application/json' }
}

test('the list orders by sprint in the order the sprints stand as bands', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await login(page)
  const stamp = Date.now()
  const name = `By sprint ${stamp}`
  const t = (s: string) => `${s} ${stamp}`
  await add(page, 'new-project', name)
  await openProject(page, name)
  await page.getByTestId('tool-tasks').click()
  await make(page, page.getByTestId('create-new-task'), t('Apple'), t('Banana'), t('Cherry'), t('Date'))
  await expect(page.locator('[data-task]')).toHaveCount(4, { timeout: 15_000 })

  /* Two sprints, the older made first; Banana and Date in the newer one,
     Cherry and a part under it in the older, Apple in none. */
  const h = await api(page)
  const where = await page.evaluate(
    async ([hh, wanted]) => {
      const projects = (await (await fetch('/api/projects', { headers: hh })).json()) as { projects: { id: string; name: string }[] }
      const p = projects.projects.find((x) => x.name === wanted)!
      const read = (await (await fetch(`/api/projects/${p.id}/tasks`, { headers: hh })).json()) as {
        tasks: { id: string; title: string }[]
      }
      return { project: p.id, tasks: Object.fromEntries(read.tasks.map((x) => [x.title, x.id])) }
    },
    [h, name] as const,
  )
  const sprint = async (n: string, starts_on: string, ends_on: string) => {
    const r = await page.request.post(`/api/projects/${where.project}/cycles`, { headers: h, data: { name: n, starts_on, ends_on } })
    expect(r.ok()).toBe(true)
    return ((await r.json()) as { id: string }).id
  }
  const older = await sprint(t('Old'), '2027-01-04', '2027-01-15')
  const newer = await sprint(t('New'), '2027-01-18', '2027-01-29')
  for (const [title, cycle_id] of [
    [t('Banana'), newer],
    [t('Date'), newer],
    [t('Cherry'), older],
  ] as const) {
    const r = await page.request.patch(`/api/tasks/${where.tasks[title]}`, { headers: h, data: { cycle_id } })
    expect(r.ok()).toBe(true)
  }
  const part = await page.request.post(`/api/projects/${where.project}/tasks`, {
    headers: h,
    data: { title: t('Cherry part'), parent_id: where.tasks[t('Cherry')] },
  })
  expect(part.ok()).toBe(true)
  await page.reload()
  await expect(page.locator('[data-task]')).toHaveCount(5, { timeout: 20_000 })

  const rows = async () => (await page.locator('[data-task] [data-open-task]').allTextContents()).filter((x) => x.endsWith(String(stamp)))
  // The manual order of the two that share a sprint: the order a tie keeps.
  const manual = (await rows()).filter((x) => x === t('Banana') || x === t('Date'))
  expect(manual).toHaveLength(2)

  await viewAnswers(page, true)
  const sort = page.getByTestId('view-sort')
  await sort.selectOption('cycle')
  await expect(page).toHaveURL(/sort=cycle/)
  const bySprint = [...manual, t('Cherry'), t('Cherry part'), t('Apple')]
  await expect.poll(rows).toEqual(bySprint)

  // Last to first turns the sprints; no sprint stays last.
  await page.getByTestId('view-dir').locator('[data-pick="desc"]').click()
  await expect.poll(rows).toEqual([t('Cherry'), t('Cherry part'), ...manual, t('Apple')])
  await page.getByTestId('view-dir').locator('[data-pick="asc"]').click()

  /* Grouped by sprint, every band is one sprint: not offered, drawn as
     manual, the address keeping it for the way back. */
  await page.getByTestId('view-group').selectOption('cycle')
  await expect(sort.locator('option[value="cycle"]')).toHaveCount(0)
  await expect(sort).toHaveValue('manual')
  await expect(page).toHaveURL(/sort=cycle/)
  await page.getByTestId('view-group').selectOption('list')
  await expect(sort).toHaveValue('cycle')
  await expect.poll(rows).toEqual(bySprint)
})
