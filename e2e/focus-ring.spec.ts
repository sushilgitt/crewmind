import { test, expect, type Locator, type Page } from '@playwright/test'
import { login, openProject } from './helpers.js'

/**
 * The ring, on a card's edge — `docs/specs/keyboard.md`.
 *
 * A row on a card's top or bottom edge takes the card's corners, and inside
 * a card the ring is drawn wholly inside the row, so the card's clip cannot
 * cut it: a run's Show steps while the steps are shut, which is the card's
 * last row, and the first and last rows of the task's list of runs. The
 * ring is the keyboard's: a press with the mouse draws none.
 *
 * The runs are the task's read as the server would answer it, as in
 * `quiet-runs.spec.ts` — making them is the runner's test.
 */

/** Reached by the keyboard: the control before it focused, then Tab. */
async function tabTo(page: Page, target: Locator) {
  await target.evaluate((el) => {
    const all = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]')].filter(
      (e) => e.tabIndex >= 0 && !(e as HTMLButtonElement).disabled && e.offsetParent !== null,
    )
    const at = all.indexOf(el as HTMLElement)
    all[at - 1]!.focus()
  })
  await page.keyboard.press('Tab')
  await expect(target).toBeFocused()
}

/** What the ring and the corners of a row are, and its card's. */
async function ringOf(row: Locator) {
  return row.evaluate((el) => {
    const card = el.closest('[data-round]') as HTMLElement
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    const c = card.getBoundingClientRect()
    return {
      visible: el.matches(':focus-visible'),
      style: cs.outlineStyle,
      width: parseFloat(cs.outlineWidth),
      offset: parseFloat(cs.outlineOffset),
      corners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map((v) =>
        parseFloat(v),
      ),
      card: parseFloat(getComputedStyle(card).borderTopLeftRadius),
      clips: getComputedStyle(card).overflow !== 'visible',
      top: Math.abs(r.top - c.top) < 1,
      bottom: Math.abs(r.bottom - c.bottom) < 1,
      sides: Math.abs(r.left - c.left) < 1 && Math.abs(r.right - c.right) < 1,
    }
  })
}

test('a row on a card’s edge takes its corners, and the ring is drawn inside it', async ({ page }) => {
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
      body: JSON.stringify({ name: `Ringer ${String(n).slice(-5)}`, project_ids: [p.id], reach: 'runner' }),
    })
    if (!agent.ok) return { error: `agents ${agent.status}` }
    const { agent_id } = (await agent.json()) as { agent_id: string }
    const t = await fetch(`/api/projects/${p.id}/tasks`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ title: `Ring ${n}`, assignee_ids: [agent_id] }),
    })
    if (!t.ok) return { error: `task ${t.status}` }
    const { id } = (await t.json()) as { id: string }
    return { id, agent: agent_id, project: p.id }
  }, stamp)
  if ('error' in made) throw new Error(made.error)

  /* Three runs: the newest done with its steps, so its card has Show steps,
     and two before it, so the task lists its runs. */
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 7, h, m)).toISOString()
  const run = (h: number, state: string) => ({
    id: `0000000${h}-0000-7000-8000-000000000000`,
    agent_id: made.agent,
    agent_name: 'Ringer',
    object_type: 'task',
    object_id: made.id,
    project_id: made.project,
    reason: 'assigned',
    by_name: 'Me',
    run_now: false,
    state,
    queued_at: at(h),
    started_at: at(h),
    finished_at: at(h, 4),
    steps_count: 4,
    error_code: state === 'failed' ? 'runner_lost' : null,
  })
  const runs = [run(9, 'done'), run(8, 'failed'), run(7, 'done')]
  await page.route(new RegExp(`/api/tasks/${made.id}(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = (await res.json()) as Record<string, unknown>
    await route.fulfill({ response: res, json: { ...body, runs } })
  })
  await page.route(new RegExp(`/api/tasks/${made.id}/runs(\\?.*)?$`), (route) => route.fulfill({ json: { runs, next_cursor: null } }))
  await page.route(/\/api\/runs\/[^/]+(\?.*)?$/, (route) => route.fulfill({ json: { run: runs[0], steps: [], next_cursor: null } }))

  await page.reload()
  await expect(page.getByTestId('tool-tasks')).toBeVisible({ timeout: 30_000 })
  const open = page.locator('[data-open-task]').filter({ hasText: `Ring ${stamp}` })
  await expect(open.first()).toBeVisible({ timeout: 15_000 })
  await open.first().click()

  const toggle = page.getByTestId('run-steps-toggle')
  await expect(toggle).toBeVisible({ timeout: 15_000 })
  const history = page.locator('[data-task-runs] > [data-round]')
  const rows = history.locator('[data-run-row], [data-run-quiet]')
  await expect(rows).toHaveCount(3)

  /* Show steps, shut: the card's last row. Its bottom corners are the
     card's, and the ring is inside it, where the card's clip cannot reach. */
  await tabTo(page, toggle)
  let ring = await ringOf(toggle)
  expect(ring.visible).toBe(true)
  expect(ring.style).toBe('solid')
  expect(ring.clips).toBe(true)
  expect(ring.bottom && ring.sides).toBe(true)
  expect(ring.card).toBe(16)
  expect(ring.corners[2]).toBe(ring.card)
  expect(ring.corners[3]).toBe(ring.card)
  expect(ring.offset + ring.width).toBeLessThanOrEqual(0)

  /* Open: a row in the middle of the card, its corners its own, the ring
     still inside it. */
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  ring = await ringOf(toggle)
  expect(ring.visible).toBe(true)
  expect(ring.bottom).toBe(false)
  expect(ring.corners[2]).toBeLessThan(ring.card)
  expect(ring.offset + ring.width).toBeLessThanOrEqual(0)
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')

  /* The list of runs: its first row takes the card's top corners, its
     last row the bottom ones. */
  const first = rows.first()
  await tabTo(page, first)
  ring = await ringOf(first)
  expect(ring.visible).toBe(true)
  expect(ring.top && ring.sides).toBe(true)
  expect(ring.corners.slice(0, 2)).toEqual([ring.card, ring.card])
  expect(ring.offset + ring.width).toBeLessThanOrEqual(0)

  const last = rows.last()
  await tabTo(page, last)
  ring = await ringOf(last)
  expect(ring.visible).toBe(true)
  expect(ring.bottom && ring.sides).toBe(true)
  expect(ring.corners.slice(2)).toEqual([ring.card, ring.card])
  expect(ring.offset + ring.width).toBeLessThanOrEqual(0)

  /* A press with the mouse draws no ring. */
  await toggle.click()
  await expect(toggle).toBeFocused()
  ring = await ringOf(toggle)
  expect(ring.visible).toBe(false)
  expect(ring.style).toBe('none')
})
