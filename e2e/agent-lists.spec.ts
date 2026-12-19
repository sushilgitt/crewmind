import { createRequire } from 'node:module'
import { test, expect, type Page } from '@playwright/test'
import { backFromMade, login, setStatus, shownAs } from './helpers.js'

/**
 * A list an agent takes. Chosen in
 * the list's row in the project's settings, shown as the agent's face
 * beside the list's name on the board, and a task made there with nobody
 * on it is the agent's. What the server gives, refuses and wakes is
 * `server/test/agent-lists.test.ts`.
 *
 * Lists in a row are a pipeline, "A pipeline of lists": a task
 * moved into the next list goes to its agent, and the one before comes off.
 * An agent given a task still being written starts once it is quiet, the agents spec; the task says when.
 */

const require = createRequire(new URL('../server/package.json', import.meta.url))
const postgres = require('postgres') as typeof import('postgres').default

/* Pictures for the task, when asked for: `SHOTS_DIR=…`. */
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` })
}

type Staged = { ws: string; slug: string; project: string; agent: string; name: string; todo: string }

/** A project of its own with an agent on it. */
async function stage(page: Page, n: number): Promise<Staged> {
  return (await stageTwo(page, n)).first
}

/** The same, with a second agent and the list `In Progress` taken by it. */
async function stageTwo(page: Page, n: number): Promise<{ first: Staged; second: { agent: string; name: string; list: string } }> {
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const made = await page.evaluate(async (n) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const post = async (path: string, body: unknown) => {
      const r = await fetch(`/api${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) })
      if (!r.ok) throw new Error(`${path} ${r.status}`)
      return r.json()
    }
    const p = (await post('/projects', { name: `Agent list ${n}` })) as { id: string; slug: string }
    const name = `Fixer ${String(n).slice(-5)}`
    const { agent_id } = (await post('/agents', { name, project_ids: [p.id], reach: 'mcp' })) as { agent_id: string }
    const next = `Checker ${String(n).slice(-5)}`
    const second = (await post('/agents', { name: next, project_ids: [p.id], reach: 'mcp' })) as { agent_id: string }
    const { lists } = (await (await fetch(`/api/projects/${p.id}/lists`, { headers: h })).json()) as {
      lists: { id: string; name: string }[]
    }
    return {
      first: { slug: p.slug, project: p.id, agent: agent_id, name, todo: lists.find((l) => l.name === 'Todo')!.id },
      second: { agent: second.agent_id, name: next, list: lists.find((l) => l.name === 'In Progress')!.id },
    }
  }, n)
  return { first: { ws, ...made.first }, second: made.second }
}

/** As the signed-in person, through the API, the way the screen does. */
async function asMe<T>(page: Page, path: string, method = 'GET', body?: unknown): Promise<T> {
  return page.evaluate(
    async ([p, m, b]) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const r = await fetch(`/api${p}`, {
        method: m,
        headers: { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' },
        ...(b === undefined ? {} : { body: JSON.stringify(b) }),
      })
      if (!r.ok) throw new Error(`${p} ${r.status}`)
      return r.json()
    },
    [path, method, body] as const,
  )
}

test('a list’s agent is chosen in its settings, shows on the board, and takes a task made there', async ({ page }) => {
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const n = Date.now()
  const s = await stage(page, n)

  await page.goto(`/${s.ws}/${s.slug}/settings`)
  const row = page.locator('[data-list-row][data-said="Todo"]')
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  await row.getByRole('button', { name: 'Agent that takes tasks in Todo' }).click()
  const saved = page.waitForResponse((r) => /\/api\/lists\//.test(r.url()) && r.request().method() === 'PATCH')
  await page.locator(`[data-who-menu] [data-who-pick="${s.agent}"]`).click()
  expect((await saved).status()).toBe(200)
  await expect(row.locator(`[data-list-agent="${s.agent}"]`)).toHaveCount(1)
  await expect(row.locator('[data-list-agent-said]')).toHaveText(
    `Tasks that come here go to ${s.name}. The agent of the list a task leaves comes off it.`,
    { timeout: 15_000 },
  )
  await shot(page, 'list-settings')

  // The board shows its face beside the list's name.
  await page.getByTestId('tool-tasks').click()
  await shownAs(page, 'board')
  const column = page.locator('[data-column="Todo"]')
  await expect(column.locator(`[data-list-taker="${s.agent}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-column="Backlog"] [data-list-taker]')).toHaveCount(0)

  // A task made there with nobody chosen says it goes to the agent, and does.
  await page.getByTestId(`add-in-column-${s.todo}`).click()
  const title = page.getByTestId('new-title')
  await expect(title).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('new-assignee')).toContainText(s.name)
  await title.fill(`Login fails ${n}`)
  await title.press('Enter')
  await expect(title).toHaveCount(0, { timeout: 15_000 })
  await backFromMade(page)
  const card = column.locator('[data-card]').filter({ hasText: `Login fails ${n}` })
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  await expect(card.locator(`[data-who="${s.agent}"]`)).toHaveCount(1, { timeout: 15_000 })
})

test('lists in a row are a pipeline: a task moved into the next list goes to its agent, and the one before comes off', async ({ page }) => {
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const n = Date.now()
  const { first: s, second } = await stageTwo(page, n)
  await asMe(page, `/lists/${s.todo}`, 'PATCH', { agent_id: s.agent })
  await asMe(page, `/lists/${second.list}`, 'PATCH', { agent_id: second.agent })
  // Made in Todo with nobody on it: the first agent's.
  const title = `Export breaks ${n}`
  const made = await asMe<{ id: string }>(page, `/projects/${s.project}/tasks`, 'POST', {
    title,
    list_id: s.todo,
  })
  expect((await asMe<{ task: { assignee_ids: string[] } }>(page, `/tasks/${made.id}`)).task.assignee_ids).toEqual([s.agent])

  await page.goto(`/${s.ws}/${s.slug}/tasks?view=list`)
  await shownAs(page, 'list')
  const row = page.locator('[data-task]').filter({ hasText: title }).first()
  await expect(row.locator(`[data-who="${s.agent}"]`)).toHaveCount(1, { timeout: 15_000 })

  // Moved on to In Progress: the second agent has it, the first is off — on
  // the screen at once, and in what the server kept.
  const saved = page.waitForResponse((r) => r.url().includes(`/api/tasks/${made.id}`) && r.request().method() === 'PATCH')
  await setStatus(page, title, 'In Progress')
  await expect(row.locator(`[data-who="${second.agent}"]`)).toHaveCount(1)
  expect((await saved).status()).toBe(200)
  const kept = await asMe<{ task: { assignee_ids: string[] } }>(page, `/tasks/${made.id}`)
  expect(kept.task.assignee_ids).toEqual([second.agent])

  // On the board too, in the list's column with its agent's face.
  await page.goto(`/${s.ws}/${s.slug}/tasks?view=board`)
  await shownAs(page, 'board')
  const card = page.locator('[data-column="In Progress"] [data-card]').filter({ hasText: title })
  await expect(card.locator(`[data-who="${second.agent}"]`)).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator(`[data-column="In Progress"] [data-list-taker="${second.agent}"]`)).toBeVisible()
  await shot(page, 'pipeline-board')
})

test('an agent given a task still being written: the task says it starts soon, and stops saying so once it has', async ({ page }) => {
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const n = Date.now()
  const s = await stage(page, n)
  const me = await asMe<{ actor: { id: string } }>(page, '/me')
  const made = await asMe<{ id: string }>(page, `/projects/${s.project}/tasks`, 'POST', {
    title: `Write the release notes ${n}`,
    assignee_ids: [s.agent],
  })
  /* The browser's server wakes at once (WAKE_SETTLE_SECONDS=0, check.sh),
     so the wait is held here as a person's giving holds it. */
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  try {
    await sql`
      insert into agent_wake_wait (agent_id, task_id, workspace_id, by_id, reason, quiet_s, due_at, until_at)
      select ${s.agent}, t.id, t.workspace_id, ${me.actor.id}, 'assigned', 60, now() + interval '50 seconds', now() + interval '3 minutes'
      from task t where t.id = ${made.id}`
  } finally {
    await sql.end()
  }
  const { task: read } = await asMe<{ task: { number: number } }>(page, `/tasks/${made.id}`)

  await page.goto(`/${s.ws}/${s.slug}/tasks/${read.number}`)
  const starts = page.locator('[data-agent-starts]')
  await expect(starts).toHaveText(`${s.name} starts soon`, { timeout: 15_000 })
  await shot(page, 'starts-in-a-minute')

  // Let go: read again, and the line is gone.
  const sql2 = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  try {
    await sql2`delete from agent_wake_wait where task_id = ${made.id}`
  } finally {
    await sql2.end()
  }
  await page.reload()
  await expect(page.getByText(s.name).first()).toBeVisible({ timeout: 15_000 })
  await expect(starts).toHaveCount(0)
})
