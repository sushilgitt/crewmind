import { test, expect } from '@playwright/test'
import { drawnWhole, login, openProject } from './helpers.js'

/**
 * An agent asks before it does something that cannot be taken back.
 * Approve always from Needs you; the next
 * request of the kind approved at once and said so on the task; the
 * standing approval on the agent's page, taken back there. Who may answer,
 * and every door round it, are the server's tests (`approvals.test.ts`);
 * what the runner refuses is the runner's (`runner/test/approvals.test.js`).
 */
test('an approval is answered from Needs you, holds after Approve always, and is taken back on the agent’s page', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  const stamp = Date.now()

  /* An agent of mine on the project asks on a task given to me. */
  const made = await page.evaluate(async (n) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const me = (await (await fetch('/api/me', { headers: h })).json()) as { actor: { id: string } }
    const projects = (await (await fetch('/api/projects', { headers: h })).json()) as { projects: { id: string; name: string }[] }
    const p = projects.projects.find((x) => x.name === 'Website')!
    const agent = await fetch('/api/agents', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ name: `Approver ${String(n).slice(-5)}`, project_ids: [p.id], reach: 'mcp' }),
    })
    if (!agent.ok) return { error: `agents ${agent.status}` }
    const { token, agent_id } = (await agent.json()) as { token: string; agent_id: string }
    const t = await fetch(`/api/projects/${p.id}/tasks`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ title: `Approval ${n}`, assignee_ids: [me.actor.id] }),
    })
    if (!t.ok) return { error: `task ${t.status}` }
    const { id } = (await t.json()) as { id: string }
    const asks = async (what: string) =>
      fetch(`/api/tasks/${id}/approvals`, {
        method: 'POST',
        headers: { ...h, authorization: `Bearer ${token}` },
        body: JSON.stringify({ what, kind: 'mail.send', ref: 'v1.2' }),
      })
    const q = await asks(`Send the invoice ${n}`)
    if (!q.ok) return { error: `ask ${q.status}` }
    return { taskId: id, agentId: agent_id, token, ws: location.pathname.split('/')[1] ?? '' }
  }, stamp)
  if ('error' in made) throw new Error(made.error)
  await page.reload()

  /* Needs you: the line it asks about, and the three choices in my words. */
  const heights = await drawnWhole(page, '[data-notes-panel]', () => page.getByTestId('nav-notifications').click())
  expect(heights).toHaveLength(1)
  await page.getByTestId('notes-needs-you').click()
  const row = page.locator('[data-question-row]').filter({ hasText: `Send the invoice ${stamp}` })
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row).toContainText('asks for your approval')
  await expect(row.locator('[data-asks]')).toContainText('v1.2')
  await expect(row.locator('[data-choice]')).toHaveText(['Approve', 'Approve always', 'Deny'])
  /* The row answers at once; the server's answer is waited for before the agent asks again. */
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/answer') && r.request().method() === 'PUT' && r.ok()),
    row.locator('[data-choice="1"]').click(),
  ])
  await expect(row.locator('[data-answered]')).toHaveText(/Approved always/)
  await page.getByTestId('close-notes').click()

  /* The agent asks again: approved at once, and the task says so. */
  const again = await page.evaluate(
    async ([taskId, token, n]) => {
      const r = await fetch(`/api/tasks/${taskId}/approvals`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'x-api-version': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ what: `Send the reminder ${n}`, kind: 'mail.send' }),
      })
      return (await r.json()) as { approved: boolean | null; standing: boolean }
    },
    [made.taskId, made.token, stamp] as const,
  )
  expect(again).toMatchObject({ approved: true, standing: true })
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Approval ${stamp}` })
    .click()
  const standing = page.locator('[data-question]').filter({ hasText: `Send the reminder ${stamp}` })
  await expect(standing.locator('[data-answered]')).toHaveText(/Approved — allowed without asking/, { timeout: 15_000 })

  /* On the agent's page: allowed without asking, taken back. */
  await page.goto(`/${made.ws}/members/${made.agentId}`)
  const open = page.locator('[data-agent-open]')
  await expect(open.getByTestId('agent-tab-overview')).toHaveAttribute('data-on', 'true', { timeout: 30_000 })
  /* Its block is drawn whole when the tab opens on it: never a frame that fills. */
  const block = await drawnWhole(page, '[data-agent-allows]', () => open.getByTestId('agent-tab-settings').click())
  expect(block).toHaveLength(1)
  const allows = page.locator('[data-agent-allows]')
  await expect(allows).toBeVisible()
  const kept = allows.locator('[data-agent-allow]')
  await expect(kept).toHaveCount(1)
  await expect(kept).toContainText('mail.send')
  await expect(kept).toContainText('Website')
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/allows/') && r.request().method() === 'DELETE' && r.ok()),
    kept.getByTestId('agent-allow-take-back').click(),
  ])
  await expect(allows.locator('[data-agent-allow]')).toHaveCount(0)
  await expect(allows).toContainText('Nothing yet')

  /* The server has it: the next request waits for a press. */
  const third = await page.evaluate(
    async ([taskId, token]) => {
      const r = await fetch(`/api/tasks/${taskId}/approvals`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'x-api-version': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ what: 'Send one more', kind: 'mail.send' }),
      })
      return (await r.json()) as { approved: boolean | null }
    },
    [made.taskId, made.token] as const,
  )
  expect(third.approved).toBeNull()
})
