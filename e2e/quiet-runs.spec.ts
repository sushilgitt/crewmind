import { test, expect } from '@playwright/test'
import { login, openProject } from './helpers.js'

/**
 * Quiet scheduled runs fold into one line.
 *
 * A task with an hourly schedule whose runs found nothing: the runs block
 * says them as one line with how many and from when to when, and a press
 * lays them all out. A failed run between them breaks the line and stands
 * alone. The runs are the task's read as the server would answer it after
 * a day of them — the worker making them by the clock is the server's test
 * (`server/test/agent-schedule.test.ts`).
 */

test('ten quiet runs are one line, a failed one between stands alone, and a press shows them all', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  const stamp = Date.now()

  const made = await page.evaluate(async (n) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const projects = (await (await fetch('/api/projects', { headers: h })).json()) as { projects: { id: string; name: string }[] }
    const p = projects.projects.find((x) => x.name === 'Website')!
    const agent = await fetch('/api/agents', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ name: `Watcher ${String(n).slice(-5)}`, project_ids: [p.id], reach: 'runner' }),
    })
    if (!agent.ok) return { error: `agents ${agent.status}` }
    const { agent_id } = (await agent.json()) as { agent_id: string }
    const t = await fetch(`/api/projects/${p.id}/tasks`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ title: `Errors ${n}`, assignee_ids: [agent_id] }),
    })
    if (!t.ok) return { error: `task ${t.status}` }
    const { id } = (await t.json()) as { id: string }
    return { id, agent: agent_id, project: p.id }
  }, stamp)
  if ('error' in made) throw new Error(made.error)

  /* A day of hourly runs: 01:00 to 10:00 found nothing, the one at 06:30 failed. */
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 7, h, m)).toISOString()
  const run = (h: number, m: number, state: string) => ({
    id: `0000000${h}-0000-7000-8000-0000000000${String(m).padStart(2, '0')}`,
    agent_id: made.agent,
    agent_name: 'Watcher',
    object_type: 'task',
    object_id: made.id,
    project_id: made.project,
    reason: 'assigned',
    by_name: 'Me',
    scheduled_for: at(h, m),
    run_now: false,
    state,
    queued_at: at(h, m),
    started_at: at(h, m),
    finished_at: at(h, m + 4),
    error_code: state === 'failed' ? 'runner_lost' : null,
  })
  const runs = [
    run(9, 0, 'done'),
    run(8, 0, 'done'),
    run(7, 0, 'done'),
    run(6, 30, 'failed'),
    run(6, 0, 'done'),
    run(5, 0, 'done'),
    run(4, 0, 'done'),
    run(3, 0, 'done'),
    run(2, 0, 'done'),
    run(1, 0, 'done'),
  ]
  await page.route(new RegExp(`/api/tasks/${made.id}(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = (await res.json()) as Record<string, unknown>
    await route.fulfill({ response: res, json: { ...body, runs } })
  })
  await page.route(new RegExp(`/api/tasks/${made.id}/runs(\\?.*)?$`), (route) => route.fulfill({ json: { runs, next_cursor: null } }))

  await page.reload()
  await expect(page.getByTestId('tool-tasks')).toBeVisible({ timeout: 30_000 })
  const row = page.locator('[data-open-task]').filter({ hasText: `Errors ${stamp}` })
  await expect(row.first()).toBeVisible({ timeout: 15_000 })
  await row.first().click()

  const list = page.locator('[data-task-runs]')
  const quiet = list.locator('[data-run-quiet]')
  await expect(quiet).toHaveCount(2, { timeout: 15_000 })
  await expect(quiet.nth(0)).toHaveAttribute('data-run-quiet', '3')
  await expect(quiet.nth(0)).toContainText('3 runs with nothing to report')
  await expect(quiet.nth(1)).toHaveAttribute('data-run-quiet', '6')
  await expect(quiet.nth(1)).toContainText('6 runs with nothing to report')
  /* The failed one is a line of its own, between them. */
  await expect(list.locator('[data-run-row]')).toHaveCount(1)
  await expect(list.locator('[data-run-row]')).toContainText('Failed')

  /* The line is a run's height, so pressing it moves nothing until it opens. */
  const line = await quiet.nth(1).boundingBox()
  const one = await list.locator('[data-run-row]').boundingBox()
  expect(Math.round(line!.height)).toBe(Math.round(one!.height))

  await quiet.nth(1).click()
  await expect(list.locator('[data-run-quiet]')).toHaveCount(1)
  await expect(list.locator('[data-run-row]')).toHaveCount(7)
})
