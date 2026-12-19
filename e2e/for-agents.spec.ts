import { test, expect } from '@playwright/test'
import { login, openProject } from './helpers.js'

/**
 * A project's instructions for agents: a document it marks For agents.
 * Who may, and what agents are told, are asked
 * of the server in `server/test/for-agents.test.ts`; this is the walk.
 */
test('a published document is marked For agents from its menu, and says so by its title and in Docs', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  await page.getByTestId('tool-files').click()
  await expect(page.getByTestId('docs-add')).toBeVisible({ timeout: 15_000 })

  const title = `How agents work here ${Date.now()}`
  await page.getByTestId('docs-add').click()
  await page.getByTestId('create-new-document').click()
  const name = page.getByTestId('file-name')
  await expect(name).toBeVisible({ timeout: 15_000 })
  const renamed = page.waitForResponse((r) => r.url().includes('/api/files/') && r.request().method() === 'PATCH')
  await name.fill(title)
  await name.evaluate((el) => (el as HTMLElement).blur())
  await renamed

  /* A draft is not offered: agents could not read it. */
  const access = page.getByTestId('doc-access')
  await expect(access).toHaveText('Publish', { timeout: 15_000 })
  await page.getByTestId('file-menu').click()
  await expect(page.getByTestId('save-as-template')).toBeVisible()
  await expect(page.getByTestId('for-agents')).toHaveCount(0)
  await page.keyboard.press('Escape')

  /* Published to the whole project, it is. */
  await access.hover()
  await access.click()
  await page.getByTestId('audience-project').click()
  const published = page.waitForResponse((r) => r.url().includes('/audience') && r.request().method() === 'PUT')
  await page.getByTestId('doc-access-save').click()
  expect((await published).status()).toBe(200)

  const titleAt = await name.boundingBox()
  await page.getByTestId('file-menu').click()
  const forAgents = page.getByTestId('for-agents')
  await expect(forAgents).toHaveAttribute('aria-checked', 'false')
  const marked = page.waitForResponse((r) => r.url().includes('/for-agents') && r.request().method() === 'PUT')
  await forAgents.click()
  expect((await marked).status()).toBe(200)
  await expect(forAgents).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')

  /* The label by its title, on the mark's row: the title has not moved.
   *Agent skill* where the project had a document marked already. */
  await expect(page.getByTestId('for-agents-label')).toHaveText(/^(For agents|Agent skill)$/)
  expect((await name.boundingBox())?.y).toBe(titleAt?.y)

  /* What the project now says agents read first. */
  const pointer = await page.evaluate(async (named) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}` }
    const get = async <T>(path: string) => (await (await fetch(path, { headers })).json()) as T
    const { projects } = await get<{ projects: { id: string; name: string }[] }>('/api/projects')
    const p = projects.find((x) => x.name === 'Website')!
    /* The first marked, or a skill when the project had one already. */
    const read = await get<{ for_agents: { name: string } | null; agent_skills?: { name: string }[] }>(`/api/projects/${p.id}`)
    return read.for_agents?.name === named || Boolean(read.agent_skills?.some((k) => k.name === named))
  }, title)
  expect(pointer).toBe(true)

  /* Back in Docs, its row says so. */
  await page.getByTestId('close-file').click()
  const row = page.locator('[data-file]').filter({ hasText: title }).first()
  await expect(row.locator('[data-file-for-agents]')).toContainText(/For agents|Agent skill/, { timeout: 15_000 })

  /* And taken off again, the label goes. */
  await row.locator('[data-open-file]').click()
  await page.getByTestId('file-menu').click()
  const off = page.waitForResponse((r) => r.url().includes('/for-agents') && r.request().method() === 'PUT')
  await page.getByTestId('for-agents').click()
  expect((await off).status()).toBe(200)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('for-agents-label')).toHaveCount(0)
})

/**
 * A second document marked is a skill.
 *  The first stays what agents read first; the
 * one marked after it says *Agent skill* by its title and in Docs.
 */
test('a second document marked For agents is a skill, and says so', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  await page.getByTestId('tool-files').click()
  await expect(page.getByTestId('docs-add')).toBeVisible({ timeout: 15_000 })

  /* Two documents the whole project reads, the first marked already. */
  const stamp = Date.now()
  const first = `How we work ${stamp}`
  const skill = `design-system ${stamp}`
  const ids = await page.evaluate(
    async ([a, b]) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' }
      const { projects } = (await (await fetch('/api/projects', { headers })).json()) as { projects: { id: string; name: string }[] }
      const p = projects.find((x) => x.name === 'Website')!
      const words = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
      const make = async (name: string, text: string) =>
        (
          (await (
            await fetch(`/api/projects/${p.id}/files`, { method: 'POST', headers, body: JSON.stringify({ name, body: words(text) }) })
          ).json()) as {
            id: string
          }
        ).id
      const one = await make(a!, 'How this team works.')
      const two = await make(b!, 'Rules for anything on a screen.')
      await fetch(`/api/files/${one}/for-agents`, { method: 'PUT', headers, body: JSON.stringify({ for_agents: true }) })
      return { project: p.id, one, two }
    },
    [first, skill],
  )

  await page.reload()
  const row = page.locator('[data-file]').filter({ hasText: skill }).first()
  await row.locator('[data-open-file]').click()
  await expect(page.getByTestId('file-name')).toHaveValue(skill, { timeout: 15_000 })

  await page.getByTestId('file-menu').click()
  const marked = page.waitForResponse((r) => r.url().includes('/for-agents') && r.request().method() === 'PUT')
  await page.getByTestId('for-agents').click()
  const answer = await marked
  expect(answer.status()).toBe(200)
  expect(((await answer.json()) as { main: boolean }).main).toBe(false)
  await page.keyboard.press('Escape')
  await expect(page.getByText('Agents read this when a task needs it')).toBeVisible()
  await expect(page.getByTestId('for-agents-label')).toHaveText('Agent skill')

  /* The project names it among its skills, with what it is for. */
  const skills = await page.evaluate(async (project) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}` }
    const read = (await (await fetch(`/api/projects/${project}`, { headers })).json()) as {
      agent_skills: { name: string; about: string | null }[]
    }
    return read.agent_skills
  }, ids.project)
  expect(skills).toContainEqual(expect.objectContaining({ name: skill, about: 'Rules for anything on a screen.' }))

  /* In Docs, its row says so too. */
  await page.getByTestId('close-file').click()
  await expect(page.locator('[data-file]').filter({ hasText: skill }).first().locator('[data-file-for-agents]')).toContainText(
    'Agent skill',
    { timeout: 15_000 },
  )

  /* Both taken off again, so the fixture is as it was. */
  await page.evaluate(async ({ one, two }) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' }
    for (const id of [two, one])
      await fetch(`/api/files/${id}/for-agents`, { method: 'PUT', headers, body: JSON.stringify({ for_agents: false }) })
  }, ids)
})
