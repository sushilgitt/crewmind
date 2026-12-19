import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, login, openProject } from './helpers.js'

/**
 * Pausing a run, the run pause spec, seen from the task.
 *
 * The runner is a program on somebody's computer; here its calls are made
 * with the agent's token from the page, as it would make them. Who may
 * pause and continue, and what a pause holds off, is the server's tests
 * (`server/test/run-pause.test.ts`); here, what a person sees and presses.
 */

const SHOTS = process.env.SHOTS_DIR ?? ''

async function call(
  page: Page,
  token: string | null,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return page.evaluate(
    async ([t, p, b]) => {
      const own = (JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }).access_token
      const r = await fetch(`/api${p}`, {
        method: b === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${t ?? own}`, 'x-api-version': '1', 'content-type': 'application/json' },
        ...(b === undefined ? {} : { body: JSON.stringify(b) }),
      })
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
    },
    [token, path, body] as const,
  )
}

const HELLO = {
  machine: 'MacBook-Pro',
  version: '0.1.0',
  clis: [{ name: 'claude', version: '2.1.332', path: '/usr/local/bin/claude', outdated: false, others: [] }],
  running: [] as string[],
}
const CLAIM = { machine: 'MacBook-Pro', cli: 'claude', cli_version: '2.1.332' }
const SESSION = '0b7f0b5e-2a4c-4d1e-9a51-7a1c2d3e4f50'

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForTimeout(150)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('Pause stops a run and keeps it: the block says who paused it, a comment waits until it continues, the list says paused, and Continue resumes the session with the comment', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  await login(page)
  await openProject(page, 'Website')
  const stamp = Date.now()
  const name = `Coder ${String(stamp).slice(-5)}`
  const projects = (await call(page, null, '/projects')).body.projects as { id: string; name: string }[]
  const project = projects.find((p) => p.name === 'Website')!
  const agent = await call(page, null, '/agents', { name, project_ids: [project.id], reach: 'runner' })
  expect(agent.status).toBe(201)
  const { agent_id: agentId, token } = agent.body as { agent_id: string; token: string }
  const task = await call(page, null, `/projects/${project.id}/tasks`, { title: `Tidy the header ${stamp}`, assignee_ids: [agentId] })
  expect(task.status).toBe(201)

  /* Its runner takes the run and is at work on it. */
  expect((await call(page, token, '/runner/hello', HELLO)).status).toBe(200)
  const run = ((await call(page, token, '/runner/claim', CLAIM)).body.run as { id: string }).id
  expect((await call(page, token, '/runner/hello', { ...HELLO, running: [run], listening: [run] })).status).toBe(200)
  expect(
    (await call(page, token, `/runner/runs/${run}/steps`, { steps: [{ seq: 0, kind: 'tool', title: 'Editing `header.tsx`' }] })).status,
  ).toBe(200)

  /* The task opens with the run block whole, Pause beside Stop. */
  await page.reload()
  await expect(page.getByTestId('tool-tasks')).toBeVisible({ timeout: 30_000 })
  const row = page.locator('[data-open-task]').filter({ hasText: `Tidy the header ${stamp}` })
  await expect(row.first()).toBeVisible({ timeout: 15_000 })
  const heights = await drawnWhole(page, '[data-task-runs]', () => row.first().click())
  expect(heights, `the run block changed height: ${heights.join(' → ')}`).toHaveLength(1)
  const block = page.locator('[data-task-runs]')
  await expect(block.getByTestId('run-pause')).toBeVisible()
  await expect(block.getByTestId('run-stop')).toBeVisible()
  await shoot(page, '1-running')

  /* The run's window carries the same presses in its head. */
  await block.getByTestId('run-open').click()
  const head = page.locator('[data-run-window-acts]')
  await expect(head.getByTestId('run-pause')).toBeVisible({ timeout: 5_000 })
  await expect(head.getByTestId('run-stop')).toBeVisible()
  await shoot(page, '1b-window')
  await page.keyboard.press('Escape')
  await expect(head).toHaveCount(0)

  /* Pause: at once, the block says who paused it, and the press does not move Stop. */
  const stopAt = await block.getByTestId('run-stop').boundingBox()
  await block.getByTestId('run-pause').click()
  await expect(block.locator('[data-run-paused]')).toHaveText(/^Paused by .+ · /, { timeout: 2_000 })
  await expect(block.getByTestId('run-continue')).toBeVisible()
  expect((await block.getByTestId('run-stop').boundingBox())?.x).toBe(stopAt?.x)
  await expect(block.locator('[data-run-said]')).toHaveText('Paused')

  /* Its runner hears a Stop, and ends the run with its session. */
  await expect
    .poll(async () => (await call(page, token, '/runner/hello', { ...HELLO, running: [run] })).body.stop, { timeout: 10_000 })
    .toEqual([run])
  expect((await call(page, token, `/runner/runs/${run}/finish`, { outcome: 'stopped', session_id: SESSION })).status).toBe(200)
  await expect(block.locator('[data-run-paused]')).toBeVisible()
  await expect(block.getByTestId('run-continue')).toBeVisible()

  /* A comment written now waits for it to continue. */
  await page.getByTestId('new-comment').fill(`Keep the old logo ${stamp}`)
  await page.getByTestId('new-comment').press('Enter')
  const queue = page.getByTestId('agent-queue')
  await expect(queue).toContainText('Sent when it continues', { timeout: 15_000 })
  await expect(queue).toContainText(`Keep the old logo ${stamp}`)
  await shoot(page, '2-paused')

  /* The task's line on the board or in the list says it is paused. */
  await page.getByRole('button', { name: 'Back to Tasks' }).click()
  const listed = page
    .locator('[data-card],[data-task]')
    .filter({ hasText: `Tidy the header ${stamp}` })
    .first()
  await expect(listed.locator('[data-run-line-said]')).toHaveText(`${name} · paused`, { timeout: 15_000 })
  await expect(listed.locator('[data-run-line]')).toHaveAttribute('data-run-state', 'paused')
  await shoot(page, '3-list')

  /* Continue: the paused line goes, a run waits, and the runner takes it with the session and the comment. */
  await row.first().click()
  await expect(block.getByTestId('run-continue')).toBeVisible({ timeout: 15_000 })
  await block.getByTestId('run-continue').click()
  await expect(block.locator('[data-run-paused]')).toHaveCount(0, { timeout: 2_000 })
  await expect(queue).toContainText(`Waiting for ${name}’s next run`, { timeout: 15_000 })
  const next = (await call(page, token, '/runner/claim', CLAIM)).body.run as {
    id: string
    reason: string
    session_id: string | null
    messages: { text: string }[]
  }
  expect(next.reason).toBe('continue')
  expect(next.session_id).toBe(SESSION)
  expect(next.messages.map((m) => m.text)).toEqual([`Keep the old logo ${stamp}`])
})
