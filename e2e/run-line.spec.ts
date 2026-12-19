import { test, expect, type Page } from '@playwright/test'
import { login, viewAnswers } from './helpers.js'

/**
 * The line under a task on the board and the list while an agent's runner
 * works on it. The runner's calls
 * are made with the agent's token from the page, as `runner.spec.ts` makes
 * them. Who may read a project's runs is the server's test
 * (`server/test/runner.test.ts`).
 */

const HELLO = {
  machine: 'MacBook-Pro',
  version: '0.1.0',
  clis: [{ name: 'claude', version: '2.1.332', path: '/usr/local/bin/claude', outdated: false, others: [] }],
  running: [] as string[],
}

type Staged = { ws: string; slug: string; taskId: string; agent: string; token: string; name: string; session: string }

/** A project of its own, an agent reached by runner on it, and a task nobody has yet. */
async function stage(page: Page, n: number): Promise<Staged> {
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const made = await page.evaluate(async (n) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const p = (await (
      await fetch('/api/projects', { method: 'POST', headers: h, body: JSON.stringify({ name: `Run line ${n}` }) })
    ).json()) as { id: string; slug: string }
    const name = `Runner ${String(n).slice(-5)}`
    const agent = await fetch('/api/agents', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ name, project_ids: [p.id], reach: 'runner' }),
    })
    if (!agent.ok) return { error: `agents ${agent.status}` }
    const { agent_id, token } = (await agent.json()) as { agent_id: string; token: string }
    /* A card under it in the same column, for something to push down. */
    const below = await fetch(`/api/projects/${p.id}/tasks`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ title: `Under it ${n}` }),
    })
    if (!below.ok) return { error: `task ${below.status}` }
    const t = await fetch(`/api/projects/${p.id}/tasks`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ title: `Fix the sign-in ${n}` }),
    })
    if (!t.ok) return { error: `task ${t.status}` }
    const { id } = (await t.json()) as { id: string }
    return { slug: p.slug, taskId: id, agent: agent_id, token, name, session: s.access_token ?? '' }
  }, n)
  if ('error' in made) throw new Error(String(made.error))
  return { ws, ...made }
}

/** As the runner would, or as the person, by whose token it is. */
async function call(page: Page, token: string, method: string, path: string, body: unknown) {
  return page.evaluate(
    async ([t, m, p, b]) => {
      const r = await fetch(`/api${p}`, {
        method: m,
        headers: { authorization: `Bearer ${t}`, 'x-api-version': '1', 'content-type': 'application/json' },
        body: JSON.stringify(b),
      })
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
    },
    [token, method, path, body] as const,
  )
}

/** Each frame for a while: where the card's top is and how tall it is. */
async function watch(page: Page, selector: string) {
  await page.evaluate((sel) => {
    const w = window as unknown as { frames: { top: number; h: number }[]; watching: boolean }
    w.frames = []
    w.watching = true
    const look = () => {
      const el = document.querySelector(sel)
      if (el) {
        const r = el.getBoundingClientRect()
        const f = { top: Math.round(r.top), h: Math.round(r.height) }
        const last = w.frames[w.frames.length - 1]
        if (!last || last.top !== f.top || last.h !== f.h) w.frames.push(f)
      }
      if (w.watching) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, selector)
  return async () =>
    page.evaluate(() => {
      const w = window as unknown as { frames: { top: number; h: number }[]; watching: boolean }
      w.watching = false
      return w.frames
    })
}

test('an agent’s runner at work is a line under its card and its row: it opens without a jump, says the step live, is turned off in Shows and goes when the run is done', async ({
  page,
}) => {
  await login(page)
  const n = Date.now()
  const s = await stage(page, n)

  /* The board, open before anything is given to the agent; the pointer out of the way. */
  await page.goto(`/${s.ws}/${s.slug}/tasks?view=board`)
  const card = page.locator(`[data-card="${s.taskId}"]`)
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card.locator('[data-run-line]')).toHaveCount(0)
  await page.mouse.move(1, 1)
  const before = await card.evaluate((el) => Math.round(el.getBoundingClientRect().height))

  /* Given to it: a run is queued, and the card says so, live. */
  const stop = await watch(page, `[data-card="${s.taskId}"]`)
  expect((await call(page, s.session, 'PATCH', `/tasks/${s.taskId}`, { assignee_ids: [s.agent] })).status).toBe(200)
  const line = card.locator('[data-run-line]')
  await expect(line.locator('[data-run-line-said]')).toHaveText(`${s.name} · will start soon`, { timeout: 15_000 })
  await expect(line).toHaveAttribute('data-run-line', 'open')
  await page.waitForTimeout(400)
  const frames = await stop()

  /* It grew by the line, in steps that only go one way, and its top never moved. */
  const after = await card.evaluate((el) => Math.round(el.getBoundingClientRect().height))
  expect(after - before, `the card grew ${after - before}`).toBe(24)
  const tops = new Set(frames.map((f) => f.top))
  expect(tops.size, `the card moved: ${frames.map((f) => f.top).join(' → ')}`).toBe(1)
  const heights = frames.map((f) => f.h)
  for (let i = 1; i < heights.length; i++) {
    expect(heights[i]!, `the card shrank on the way: ${heights.join(' → ')}`).toBeGreaterThanOrEqual(heights[i - 1]!)
  }
  /* Opened over frames rather than in one jump — unless this browser was asked for no motion. */
  const reduced = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  if (!reduced) expect(heights.length, `opened in one jump: ${heights.join(' → ')}`).toBeGreaterThan(2)

  /* Taken and a step said: the step, as words, live. */
  expect((await call(page, s.token, 'POST', '/runner/hello', HELLO)).status).toBe(200)
  const claimed = await call(page, s.token, 'POST', '/runner/claim', { machine: 'MacBook-Pro', cli: 'claude', cli_version: '2.1.332' })
  expect(claimed.status).toBe(200)
  const runId = (claimed.body.run as { id: string }).id
  expect(
    (
      await call(page, s.token, 'POST', `/runner/runs/${runId}/steps`, {
        steps: [
          { seq: 0, kind: 'thought', title: 'Reading the task' },
          { seq: 1, kind: 'tool', title: 'Editing `src/auth.ts`' },
        ],
      })
    ).status,
  ).toBe(200)
  await expect(line.locator('[data-run-line-said]')).toHaveText(`${s.name} · Editing src/auth.ts`, { timeout: 15_000 })
  await expect(line).toHaveAttribute('data-run-state', 'running')
  /* The words changed in place: the card is the height it was. */
  expect(await card.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(after)

  /* The list: the row has it from its first frame. */
  await page.goto(`/${s.ws}/${s.slug}/tasks?view=list`)
  const row = page.locator(`[data-task]`).filter({ hasText: `Fix the sign-in ${n}` })
  await expect(row.locator('[data-run-line-said]')).toHaveText(`${s.name} · Editing src/auth.ts`, { timeout: 15_000 })
  await expect(row.locator('[data-run-line]')).toHaveAttribute('data-run-line', 'open')

  /* Off in the list's Shows: gone from the row, and the board keeps its own answer. */
  await viewAnswers(page, true)
  const field = page.getByTestId('shows-agentRun')
  await expect(field).toBeVisible()
  await field.click()
  await page.mouse.move(1, 1)
  await expect(row.locator('[data-run-line]')).toHaveCount(0, { timeout: 5_000 })
  await field.click()
  await page.mouse.move(1, 1)
  await expect(row.locator('[data-run-line-said]')).toHaveText(`${s.name} · Editing src/auth.ts`, { timeout: 5_000 })
  await viewAnswers(page, false)

  /* Done: the line goes, live. */
  await page.mouse.move(1, 1)
  expect((await call(page, s.token, 'POST', `/runner/runs/${runId}/finish`, { outcome: 'done' })).status).toBe(200)
  await expect(row.locator('[data-run-line]')).toHaveCount(0, { timeout: 15_000 })

  /* And on the board, opened again: nothing under the card, which is the height it began. */
  await page.goto(`/${s.ws}/${s.slug}/tasks?view=board`)
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card.locator('[data-run-line]')).toHaveCount(0)
  expect(await card.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(before)
})
