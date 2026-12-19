import { test, expect, type Page } from '@playwright/test'
import { login, openProject } from './helpers.js'

/**
 * A comment that does not wake an agent.
 * Who is told of a note is the server's tests
 * (`server/test/comment-notes.test.ts`); here, what a person does and sees:
 * `/note` at the start of the line, the mark on the comment, and no run.
 */

async function as(
  page: Page,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return page.evaluate(
    async ([p, m, b]) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const r = await fetch(`/api${p}`, {
        method: m,
        headers: { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' },
        ...(b === undefined ? {} : { body: JSON.stringify(b) }),
      })
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
    },
    [path, init?.method ?? 'GET', init?.body] as const,
  )
}

test('/note at the start of a comment sends it as a note: the word goes, the mark says it wakes no agent, and the agent on the task gets no run', async ({
  page,
}) => {
  await login(page)
  const stamp = Date.now()
  const name = `Helper ${String(stamp).slice(-5)}`
  const projects = (await as(page, '/projects')).body.projects as { id: string; name: string }[]
  const project = projects.find((p) => p.name === 'Website')!
  const agent = await as(page, '/agents', { method: 'POST', body: { name, project_ids: [project.id], reach: 'runner' } })
  expect(agent.status).toBe(201)
  const { agent_id: agentId } = agent.body as { agent_id: string }
  const task = await as(page, `/projects/${project.id}/tasks`, {
    method: 'POST',
    body: { title: `Quiet thought ${stamp}`, assignee_ids: [agentId] },
  })
  expect(task.status).toBe(201)
  const taskId = (task.body as { id: string }).id
  const runs = async () => ((await as(page, `/tasks/${taskId}/runs`)).body.runs as unknown[]).length
  await expect.poll(runs, { timeout: 10_000 }).toBe(1)

  await openProject(page, 'Website')
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Quiet thought ${stamp}` })
    .first()
    .click()
  const field = page.getByTestId('new-comment')
  await expect(field).toBeVisible({ timeout: 15_000 })

  /* `/note` alone sends nothing. */
  await field.fill('/note ')
  await field.press('Enter')
  await expect(page.locator('[data-comment-note]')).toHaveCount(0)

  await field.fill(`/note Keep the old logo for now ${stamp}`)
  await field.press('Enter')
  const note = page.locator('[data-comment]').filter({ hasText: `Keep the old logo for now ${stamp}` })
  await expect(note).toBeVisible({ timeout: 15_000 })
  await expect(note).not.toContainText('/note')
  await expect(note.locator('[data-comment-note]')).toHaveText('Note · doesn’t wake agents')

  /* Kept as a note: read again, still marked, and still one run on the task. */
  await page.reload()
  await expect(
    page
      .locator('[data-comment]')
      .filter({ hasText: `Keep the old logo for now ${stamp}` })
      .locator('[data-comment-note]'),
  ).toBeVisible({
    timeout: 15_000,
  })
  expect(await runs()).toBe(1)
})
