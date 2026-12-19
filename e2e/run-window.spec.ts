import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, login, openProject } from './helpers.js'

/**
 * A run's window over its task.
 *
 * The run is made as `runner.spec.ts` makes one: an agent reached by
 * runner, given a task, its calls made with its own token from the page.
 * Who may read a run's steps and what a step may carry is the server's
 * tests (`server/test/runner.test.ts`).
 */

async function asRunner(page: Page, token: string, path: string, body: unknown): Promise<number> {
  return page.evaluate(
    async ([t, p, b]) =>
      (
        await fetch(`/api${p}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${t}`, 'x-api-version': '1', 'content-type': 'application/json' },
          body: JSON.stringify(b),
        })
      ).status,
    [token, path, body] as const,
  )
}

const HELLO = {
  machine: 'MacBook-Pro',
  version: '0.1.0',
  clis: [{ name: 'claude', version: '2.1.332', path: '/usr/local/bin/claude', outdated: false, others: [] }],
  running: [] as string[],
}

const STEPS = [
  { seq: 1, kind: 'thought', title: 'Reading the task' },
  { seq: 2, kind: 'tool', title: 'Bash — Find the carousel', tool: 'Bash', act: 'command' },
  { seq: 3, kind: 'tool', title: 'Read', tool: 'Read', act: 'read', path: 'src/home/Carousel.tsx' },
  { seq: 4, kind: 'text', title: 'The carousel is only on the home page.' },
  { seq: 5, kind: 'tool', title: 'Edit', tool: 'Edit', act: 'edit', path: 'src/home/Home.tsx', detail: '-<Carousel />\n+<CaseGrid />' },
  { seq: 6, kind: 'tool', title: 'Write', tool: 'Write', act: 'edit', path: 'src/home/CaseGrid.tsx' },
  {
    seq: 7,
    kind: 'tool',
    title: 'Bash — Run the tests',
    tool: 'Bash',
    act: 'command',
    detail: Array.from({ length: 30 }, (_, i) => `ok ${i + 1} home renders`).join('\n'),
  },
  { seq: 8, kind: 'error', title: 'home.spec.ts: expected 5 to be 3' },
  /* An older runner's step: no tool, no act — read from its title. */
  { seq: 9, kind: 'tool', title: 'Bash — Run the tests again' },
  { seq: 10, kind: 'tool', title: 'mcp__tuff__comment', tool: 'mcp__tuff__comment' },
  /* Agent text is data: a tag in it is drawn as its letters. */
  { seq: 11, kind: 'text', title: 'Cut the carousel <img src=x onerror=alert(1)>' },
]

/** An agent reached by runner, a task given to it, and its run taken with steps said. */
async function stage(page: Page, n: number) {
  const made = await page.evaluate(async (stamp) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const projects = (await (await fetch('/api/projects', { headers: h })).json()) as { projects: { id: string; name: string }[] }
    const p = projects.projects.find((x) => x.name === 'Website')!
    const agent = await fetch('/api/agents', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ name: `Runner ${String(stamp).slice(-5)}`, project_ids: [p.id], reach: 'runner' }),
    })
    if (!agent.ok) return { error: `agents ${agent.status}` }
    const { agent_id, token } = (await agent.json()) as { agent_id: string; token: string }
    const t = await fetch(`/api/projects/${p.id}/tasks`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ title: `Window ${stamp}`, assignee_ids: [agent_id] }),
    })
    if (!t.ok) return { error: `task ${t.status}` }
    return { token }
  }, n)
  if ('error' in made) throw new Error(made.error)
  expect(await asRunner(page, made.token, '/runner/hello', HELLO)).toBe(200)
  const claimed = await page.evaluate(
    async ([t, b]) => {
      const r = await fetch('/api/runner/claim', {
        method: 'POST',
        headers: { authorization: `Bearer ${t}`, 'x-api-version': '1', 'content-type': 'application/json' },
        body: JSON.stringify(b),
      })
      return (await r.json()) as { run: { id: string } }
    },
    [made.token, { machine: 'MacBook-Pro', cli: 'claude', cli_version: '2.1.332' }] as const,
  )
  const runId = claimed.run.id
  expect(await asRunner(page, made.token, `/runner/runs/${runId}/steps`, { steps: STEPS })).toBe(200)
  return { token: made.token, runId }
}

test('a run opens in a window of its own, drawn whole: its summary, its steps filtered and searched, a new step arriving, and Back closes it', async ({
  page,
}) => {
  await login(page)
  await openProject(page, 'Website')
  const stamp = Date.now()
  const { token, runId } = await stage(page, stamp)

  await page.reload()
  await expect(page.getByTestId('tool-tasks')).toBeVisible({ timeout: 30_000 })
  const row = page.locator('[data-open-task]').filter({ hasText: `Window ${stamp}` })
  await row.first().click()
  const block = page.locator('[data-task-runs]')
  await expect(block.getByTestId('run-open')).toBeVisible({ timeout: 15_000 })
  const taskAt = page.url()

  /* Opened from the block's head, whole: its height never changes after it first appears. */
  const heights = await drawnWhole(page, '[data-run-window-panel]', () => block.getByTestId('run-open').first().click())
  expect(heights, `the window changed height: ${heights.join(' → ')}`).toHaveLength(1)
  const win = page.getByTestId('run-window')
  await expect(win).toBeVisible()
  expect(new URL(page.url()).searchParams.get('run')).toBe(runId)

  /* The summary: the state, why it started, the CLI, and what it produced. */
  await expect(win.locator('[data-run-window-state]')).toHaveText('Working')
  await expect(win.locator('[data-run-window-facts]')).toContainText('Given the task by')
  await expect(win.locator('[data-run-window-facts]')).toContainText('Claude Code 2.1.332')
  await expect(win.getByTestId('run-window-files')).toContainText('2 files changed')
  await expect(win.getByTestId('run-window-files')).toContainText('src/home/Home.tsx')
  await expect(win.getByTestId('run-window-commands')).toContainText('3 commands')
  await expect(win.locator('[data-run-window-count]')).toHaveText('11 steps')

  /* Every step on a line: a tool by its name and gist, the text as text. */
  const steps = win.locator('[data-run-window-step]')
  await expect(steps).toHaveCount(11)
  await expect(win.locator('[data-run-window-step="2"]')).toContainText('Bash')
  await expect(win.locator('[data-run-window-step="2"]')).toContainText('Find the carousel')
  await expect(win.locator('[data-run-window-step="3"]')).toContainText('src/home/Carousel.tsx')
  await expect(win.locator('[data-run-window-step="11"]')).toContainText('<img src=x onerror=alert(1)>')
  expect(await win.locator('[data-run-window-step="11"] img').count(), 'agent text is never markup').toBe(0)

  /* A long output folds at twelve lines, and opens whole on a press. */
  await win.locator('[data-run-window-step="7"] button[data-row]').click()
  const detail = win.locator('[data-run-window-detail="7"]')
  await expect(detail).toContainText('ok 12 home renders')
  await expect(detail).not.toContainText('ok 13 home renders')
  await win.getByTestId('run-window-whole').click()
  await expect(detail).toContainText('ok 30 home renders')

  /* The filter: commands — an older runner's Bash step among them, read from its title. */
  await win.getByTestId('run-window-filter-commands').click()
  await expect(steps).toHaveCount(3)
  await expect(win.locator('[data-run-window-count]')).toHaveText('3 of 11 steps')
  await expect(win.locator('[data-run-window-step="9"]')).toBeVisible()
  await win.getByTestId('run-window-filter-errors').click()
  await expect(steps).toHaveCount(1)
  await expect(win.locator('[data-run-window-step="8"]')).toBeVisible()
  /* The files count is a filter too. */
  await win.getByTestId('run-window-files').click()
  await expect(steps).toHaveCount(3)

  /* Search narrows this run's steps and lights the words. */
  await win.getByTestId('run-window-filter-all').click()
  await win.getByTestId('run-window-find').click()
  /* Titles, paths and details: the Bash and the two lines, the file read, the edit's diff. */
  await win.getByTestId('run-window-find-field').fill('carousel')
  await expect(steps).toHaveCount(5)
  await expect(win.locator('[data-run-window-count]')).toHaveText('5 of 11 steps')
  await expect(win.locator('[data-lit]').first()).toHaveText(/carousel/i)
  await win.getByTestId('run-window-find-field').fill('')
  await expect(steps).toHaveCount(11)

  /* A step said now arrives at the foot without a reload, and nothing above it moves for a reader scrolled up. */
  await win.locator('[data-run-window-steps]').evaluate((el) => {
    el.scrollTop = 0
  })
  await page.waitForTimeout(100)
  const third = await win.locator('[data-run-window-step="3"]').boundingBox()
  expect(
    await asRunner(page, token, `/runner/runs/${runId}/steps`, { steps: [{ seq: 12, kind: 'text', title: 'Opening a pull request' }] }),
  ).toBe(200)
  await expect(win.locator('[data-run-window-step="12"]')).toBeVisible({ timeout: 20_000 })
  const after = await win.locator('[data-run-window-step="3"]').boundingBox()
  expect(after?.y).toBe(third?.y)
  await expect(win.locator('[data-run-window-count]')).toHaveText('12 steps')

  /* Back closes it, and the task is still open under it. */
  await page.goBack()
  await expect(win).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('run')).toBeNull()
  expect(page.url()).toBe(taskAt)
  await expect(block).toBeVisible()

  /* Opened again, × closes it the same way; and the address sent to somebody opens it cold. */
  await block.getByTestId('run-open').first().click()
  await expect(win).toBeVisible()
  await win.getByTestId('run-window-close').click()
  await expect(win).toHaveCount(0)
  expect(page.url()).toBe(taskAt)
  await page.goto(`${taskAt}${taskAt.includes('?') ? '&' : '?'}run=${runId}`)
  await expect(page.getByTestId('run-window')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('run-window')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('run')).toBeNull()
  await expect(block).toBeVisible()
})

/*
 * An agent somebody started in a terminal, its work said by its CLI's hooks.
 * Who may send them and what a run opens and
 * closes on is the server's tests (`server/test/agent-hooks.test.ts`).
 */
test('a run said by an agent’s hooks says it started in a terminal, and on which machine', async ({ page }) => {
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
      body: JSON.stringify({ name: `Terminal ${String(n).slice(-5)}`, project_ids: [p.id], reach: 'mcp' }),
    })
    if (!agent.ok) return { error: `agents ${agent.status}` }
    const { token } = (await agent.json()) as { token: string }
    const t = await fetch(`/api/projects/${p.id}/tasks`, { method: 'POST', headers: h, body: JSON.stringify({ title: `Hooked ${n}` }) })
    if (!t.ok) return { error: `task ${t.status}` }
    return { token, task: ((await t.json()) as { id: string }).id }
  }, stamp)
  if ('error' in made) throw new Error(made.error)
  expect(
    await asRunner(page, made.token, '/hooks/steps', {
      session: `e2e-${stamp}`,
      cli: 'claude',
      cli_version: '2.1.332',
      machine: 'Studio-iMac',
      bind: made.task,
      steps: STEPS.slice(0, 3),
    }),
  ).toBe(200)

  await page.reload()
  await expect(page.getByTestId('tool-tasks')).toBeVisible({ timeout: 30_000 })
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Hooked ${stamp}` })
    .first()
    .click()
  const block = page.locator('[data-task-runs]')
  await expect(block.getByTestId('run-open')).toBeVisible({ timeout: 15_000 })
  await expect(block.locator('[data-run-said]').first()).toHaveAttribute('title', 'Started in a terminal on Studio-iMac')
  await block.getByTestId('run-open').first().click()
  const facts = page.getByTestId('run-window').locator('[data-run-window-facts]')
  await expect(facts).toContainText('Started in a terminal')
  await expect(facts).toContainText('on Studio-iMac')
  await expect(facts).not.toContainText('Given the task by')
})

/*
 * A terminal that sends no steps: its computer has them off — one that
 * sends them sends the bind's own call — so the window says so, with the
 * line that turns them on, rather than "Nothing yet".
 */
test('a run from a terminal with its steps off says so, with the line that turns them on', async ({ page }) => {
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
      body: JSON.stringify({ name: `Quiet ${String(n).slice(-5)}`, project_ids: [p.id], reach: 'mcp' }),
    })
    if (!agent.ok) return { error: `agents ${agent.status}` }
    const { token } = (await agent.json()) as { token: string }
    const t = await fetch(`/api/projects/${p.id}/tasks`, { method: 'POST', headers: h, body: JSON.stringify({ title: `Quiet ${n}` }) })
    if (!t.ok) return { error: `task ${t.status}` }
    return { token, task: ((await t.json()) as { id: string }).id }
  }, stamp)
  if ('error' in made) throw new Error(made.error)
  expect(
    await asRunner(page, made.token, '/hooks/steps', {
      session: `e2e-quiet-${stamp}`,
      cli: 'claude',
      machine: 'Studio-iMac',
      bind: made.task,
      steps: [],
    }),
  ).toBe(200)

  await page.reload()
  await expect(page.getByTestId('tool-tasks')).toBeVisible({ timeout: 30_000 })
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Quiet ${stamp}` })
    .first()
    .click()
  const block = page.locator('[data-task-runs]')
  await expect(block.getByTestId('run-open')).toBeVisible({ timeout: 15_000 })
  await block.getByTestId('run-open').first().click()
  const off = page.getByTestId('run-window').getByTestId('run-steps-off')
  await expect(off).toContainText('That computer sends no steps')
  await expect(off).toContainText('"send_steps": true')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the window is a sheet the height of the screen, the filter a select', async ({ page }) => {
    await login(page)
    const stamp = Date.now()
    await page.waitForFunction(() => Boolean(localStorage.getItem('session')))
    const { runId } = await stage(page, stamp)
    const ws = new URL(page.url()).pathname.split('/')[1]
    const projects = await page.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1' }
      return ((await (await fetch('/api/projects', { headers: h })).json()) as { projects: { name: string; slug: string }[] }).projects
    })
    const slug = projects.find((p) => p.name === 'Website')!.slug
    await page.goto(`/${ws}/${slug}/tasks`)
    await page
      .locator('[data-open-task]')
      .filter({ hasText: `Window ${stamp}` })
      .first()
      .click()
    await page.getByTestId('run-open').first().click()
    const panel = page.locator('[data-run-window-panel][data-sheet]')
    await expect(panel).toBeVisible()
    expect(new URL(page.url()).searchParams.get('run')).toBe(runId)
    const box = await panel.boundingBox()
    expect(box!.width).toBe(390)
    expect(box!.height).toBeGreaterThan(700)
    await page.getByTestId('run-window-filter').selectOption('commands')
    await expect(page.locator('[data-run-window-step]')).toHaveCount(3)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByTestId('run-window-close').click()
    await expect(panel).toHaveCount(0)
  })
})

/*
 * Pictures for the task, when asked for: `SHOTS_DIR=… E2E_EMAIL=dev@example.com`,
 * after `pnpm dev:account` — the studio's seeded run, whose steps are dated
 * across its four minutes as a real one's are.
 */
test.describe('pictures', () => {
  test.skip(!process.env.SHOTS_DIR, 'only when pictures are asked for')

  /* The studio by its address: the account's last workspace may be another. */
  const toStudioSite = async (page: Page) => {
    await login(page)
    await page.goto('/studio')
    await page.waitForTimeout(1000)
    const projects = await page.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1' }
      return ((await (await fetch('/api/projects', { headers: h })).json()) as { projects: { name: string; slug: string }[] }).projects
    })
    await page.goto(`/studio/${projects.find((p) => p.name === 'Studio site')!.slug}/tasks`)
  }

  const open = async (page: Page) => {
    await toStudioSite(page)
    await page.locator('[data-open-task]').filter({ hasText: 'Cut the carousel on the home page' }).first().click()
    await page.getByTestId('run-open').first().click()
    await expect(page.getByTestId('run-window')).toBeVisible()
    await page.waitForTimeout(400)
  }

  test('desktop, light and dark', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 })
    await page.emulateMedia({ colorScheme: 'light' })
    await open(page)
    const dir = process.env.SHOTS_DIR
    await page.screenshot({ path: `${dir}/run-window-light.png` })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${dir}/run-window-dark.png` })
    await page.getByTestId('run-window-filter-commands').click()
    await page.locator('[data-run-window-step]').nth(3).locator('button[data-row]').click()
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${dir}/run-window-commands-dark.png` })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${dir}/run-window-commands-light.png` })
    await page.getByTestId('run-window-filter-all').click()
    await page.getByTestId('run-window-find').click()
    await page.getByTestId('run-window-find-field').fill('home')
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${dir}/run-window-search-light.png` })
  })

  test.describe('phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    test('a sheet', async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'light' })
      await toStudioSite(page)
      await page.locator('[data-open-task]').filter({ hasText: 'Cut the carousel on the home page' }).first().click()
      await page.getByTestId('run-open').first().click()
      await expect(page.getByTestId('run-window')).toBeVisible()
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/run-window-phone-light.png` })
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/run-window-phone-dark.png` })
    })
  })
})
