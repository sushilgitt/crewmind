import { test, expect, type Page } from '@playwright/test'
import { login } from './helpers.js'

/*
 * A new task from a link, its fields filled in.
 * The link fills the window and nothing
 * more: the task is made when Create is pressed. What it says is plain
 * text, whatever it holds.
 */

/** The page's own session, for reading what the server holds. */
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

type Row = { id: string; name: string; slug: string; can?: string[] }

async function website(page: Page) {
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const { projects } = await asMe<{ projects: Row[] }>(page, '/projects')
  const project = projects.find((p) => p.name === 'Website')!
  const { lists } = await asMe<{ lists: { id: string; name: string; finishes: boolean }[] }>(page, `/projects/${project.id}/lists`)
  return { ws, project, list: lists.find((l) => !l.finishes && l !== lists[0]) ?? lists[0]! }
}

async function titled(page: Page, projectId: string, title: string) {
  const { tasks } = await asMe<{ tasks: { title: string }[] }>(page, `/projects/${projectId}/tasks?limit=200`)
  return tasks.filter((t) => t.title === title).length
}

test('a link fills the new-task window, markup and all as plain text, and nothing is made until Create', async ({ page }) => {
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const { ws, project, list } = await website(page)
  const stamp = Date.now()
  const label = `from-link-${stamp % 100000}`
  await asMe(page, `/projects/${project.id}/labels`, { method: 'POST', body: { name: label } })

  /* A title and a body that try to be markup, a list and a label by name in
     another case, and parameters the window has no field for. */
  const title = `<img src=x onerror="window.__pwned=1">Footer overlaps ${stamp}`
  const q = new URLSearchParams({
    title,
    body: '<b>not bold</b>\n<script>window.__pwned=2</script>',
    list: list.name.toUpperCase(),
    labels: `${label.toUpperCase()},no-such-label`,
    assignee: 'everyone',
    priority: 'urgent',
  })
  await page.goto(`/${ws}/${project.slug}/tasks/new?${q}`)

  const field = page.getByTestId('new-title')
  await expect(field).toBeVisible({ timeout: 30_000 })
  await expect(field).toHaveValue(title)
  /* The address is the tasks under the window: back leaves, a reload opens nothing. */
  await expect(page).toHaveURL(new RegExp(`/${ws}/${project.slug}/tasks$`))
  await expect(page.getByTestId('new-project-pick')).toContainText('Website')
  await expect(page.getByTestId('new-status')).toContainText(list.name)
  await expect(page.getByTestId('new-labels')).toContainText(label)
  await expect(page.getByTestId('new-priority')).not.toContainText('Urgent')

  /* Words, not markup: the characters are there and no element was made. */
  const body = page.getByTestId('new-task-body')
  await expect(body).toContainText('<b>not bold</b>')
  await expect(body).toContainText('<script>window.__pwned=2</script>')
  await expect(body.locator('b, strong, script')).toHaveCount(0)
  await expect(page.locator('[data-dialog-panel] img[src="x"]')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined()

  /* Nothing made by opening it. */
  expect(await titled(page, project.id, title)).toBe(0)

  /* Made on the press, once, as the window showed it. */
  await page.getByTestId('make').click()
  await expect(field).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(() => titled(page, project.id, title), { timeout: 15_000 }).toBe(1)
  const { tasks } = await asMe<{ tasks: { id: string; title: string; list_id: string | null; priority: string | null }[] }>(
    page,
    `/projects/${project.id}/tasks?limit=200`,
  )
  const made = tasks.find((t) => t.title === title)!
  expect(made.list_id).toBe(list.id)
  expect(made.priority).toBeNull()
})

test('a link with no project, or one this person cannot use, opens the window without it', async ({ page }) => {
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const ws = new URL(page.url()).pathname.split('/')[1]!

  /* `/new`, the workspace's own words for it. */
  await page.goto(`/new?title=${encodeURIComponent('A bookmark’s task')}`)
  const field = page.getByTestId('new-title')
  await expect(field).toBeVisible({ timeout: 30_000 })
  await expect(field).toHaveValue('A bookmark’s task')
  await expect(page).toHaveURL(new RegExp(`/${ws}/?$`))
  await page.keyboard.press('Escape')
  await expect(field).toHaveCount(0)

  /* A project nobody here can see: the window, without it, over My Tasks —
     the link does not say whether such a project exists. */
  await page.goto(`/${ws}/no-such-project-${Date.now()}/tasks/new?title=Elsewhere&list=Doing`)
  await expect(field).toBeVisible({ timeout: 30_000 })
  await expect(field).toHaveValue('Elsewhere')
  await expect(page).toHaveURL(new RegExp(`/${ws}/?$`))
  await expect(page.getByTestId('new-project-pick')).not.toContainText('no-such-project')
})
