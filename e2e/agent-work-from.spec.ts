import { test, expect, type Page } from '@playwright/test'
import { invitationTo, login, openProject, PASSWORD } from './helpers.js'

/*
 * Who can give an agent work.
 * A new agent takes work from its connector alone; its connector switches
 * that on its page. Somebody else sees it in the assignee menu greyed, with
 * whose it is, and in the @ menu as not told. What the server refuses and
 * wakes is `server/test/agent-work-from.test.ts`.
 */

/** An agent of the owner's on Onboarding, connected now: Only me. */
async function connect(page: Page, n: number): Promise<{ ws: string; agent: string; name: string; project: string }> {
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const made = await page.evaluate(async (n) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const projects = (await (await fetch('/api/projects', { headers: h })).json()) as { projects: { id: string; name: string }[] }
    const p = projects.projects.find((x) => x.name === 'Onboarding')!
    const name = `Helper ${n % 100000}`
    const r = await fetch('/api/agents', { method: 'POST', headers: h, body: JSON.stringify({ name, project_ids: [p.id], reach: 'mcp' }) })
    if (!r.ok) return { error: `agents ${r.status}` }
    const { agent_id } = (await r.json()) as { agent_id: string }
    return { agent: agent_id, name, project: p.id }
  }, n)
  expect('error' in made, JSON.stringify(made)).toBe(false)
  return { ws, ...(made as { agent: string; name: string; project: string }) }
}

test('a new agent takes work from its connector alone, and its connector switches that on its page', async ({ page }) => {
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const s = await connect(page, Date.now())

  await page.goto(`/${s.ws}/members/${s.agent}?tab=settings`)
  const card = page.locator('[data-agent-work-from-card]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  const me = card.locator('[data-agent-work-from="connector"]')
  const everyone = card.locator('[data-agent-work-from="project"]')
  await expect(me).toHaveAttribute('aria-checked', 'true')
  await expect(me).toContainText('Only me')
  await expect(everyone).toHaveAttribute('aria-checked', 'false')

  // Pressed, it moves at once and the server keeps it.
  const saved = page.waitForResponse((r) => r.url().endsWith(`/api/agents/${s.agent}`) && r.request().method() === 'PATCH')
  const height = (await card.boundingBox())!.height
  await everyone.click()
  await expect(everyone).toHaveAttribute('aria-checked', 'true')
  expect((await saved).status()).toBe(200)
  // Choosing moves nothing.
  expect((await card.boundingBox())!.height).toBe(height)
  await page.reload()
  await expect(page.locator('[data-agent-work-from="project"]')).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 })

  // And back, by the keyboard as a radio group is: through Chosen people,
  // which saves nothing until somebody is ticked, to Only me.
  await page.locator('[data-agent-work-from="project"]').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('[data-agent-work-from="people"]')).toHaveAttribute('aria-checked', 'true')
  const back = page.waitForResponse((r) => r.url().endsWith(`/api/agents/${s.agent}`) && r.request().method() === 'PATCH')
  await page.keyboard.press('ArrowLeft')
  expect((await back).status()).toBe(200)
  await expect(page.locator('[data-agent-work-from="connector"]')).toHaveAttribute('aria-checked', 'true')
})

test('somebody else sees an Only me agent greyed in the assignee menu, saying whose it is, and not told in the @ menu', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000)
  await login(page)
  await page.locator('aside [data-project]').first().waitFor({ timeout: 30_000 })
  const n = Date.now()
  const s = await connect(page, n)
  const email = `kit${n}@example.com`

  // Kit, a member of Onboarding, invited by address.
  const invitation = await page.evaluate(
    async ({ email, project }) => {
      const t = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const h = { authorization: `Bearer ${t.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
      const r = await fetch('/api/invites', { method: 'POST', headers: h, body: JSON.stringify({ email, project_ids: [project] }) })
      return ((await r.json()) as { token?: string }).token
    },
    { email, project: s.project },
  )
  const them = await (await browser.newContext()).newPage()
  try {
    await them.goto(await invitationTo(email, invitation))
    await them.getByTestId('join-name').fill(`Kit ${n}`)
    await them.getByTestId('join-email').fill(email)
    await them.getByTestId('join-password').fill(PASSWORD)
    await them.getByTestId('join').click()
    await expect(them.getByTestId('nav-my')).toBeVisible({ timeout: 20_000 })

    // The assignee menu of a new task: there, greyed, whose it is, and not taken.
    await openProject(them, 'Onboarding')
    await them.getByTestId('create-new-task').click()
    await them.getByTestId('new-title').fill(`For the helper ${n}`)
    await them.getByTestId('new-assignee').click()
    const row = them.locator(`[data-who-menu] [data-who-pick="${s.agent}"]`)
    await expect(row).toBeVisible({ timeout: 15_000 })
    await expect(row).toHaveAttribute('aria-disabled', 'true')
    await expect(row.locator('[data-who-agent]')).toHaveText(/^Takes work only from /)
    // Pressed anyway (Playwright waits on aria-disabled, a person does not): nothing is picked.
    await row.click({ force: true })
    await expect(row).toHaveAttribute('aria-checked', 'false')
    await them.keyboard.press('Escape')
    await expect(them.getByTestId('new-assignee')).not.toContainText(s.name)
    await them.keyboard.press('Escape')

    // In the room, its name can be written, and the @ menu says it won't be told.
    await openProject(them, 'Onboarding')
    await them.getByTestId('tool-messages').click()
    const field = them.locator('[data-message-field]')
    await expect(field).toBeFocused({ timeout: 15_000 })
    await them.keyboard.type('@Helper')
    const called = them.locator(`[data-mention-row="${s.agent}"]`)
    await expect(called).toBeVisible({ timeout: 15_000 })
    await expect(called.locator('[data-mention-not-told]')).toHaveText('Won’t be told')
    await them.keyboard.press('Escape')

    // The owner, who connected it, is offered it as ever.
    await openProject(page, 'Onboarding')
    await page.getByTestId('create-new-task').click()
    await page.getByTestId('new-assignee').click()
    const mine = page.locator(`[data-who-menu] [data-who-pick="${s.agent}"]`)
    await expect(mine).toBeVisible({ timeout: 15_000 })
    await expect(mine).not.toHaveAttribute('aria-disabled', 'true')
    await expect(mine.locator('[data-who-agent]')).not.toHaveText(/Takes work only from/)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    // Chosen people, with somebody else on Onboarding picked: Kit's menu says
    // how many besides its connector, as the server's refusal does.
    const picked = await page.evaluate(
      async ({ agent, project, kit }) => {
        const t = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
        const h = { authorization: `Bearer ${t.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
        const me = (await (await fetch('/api/me', { headers: h })).json()) as { actor: { id: string } }
        const on = (await (await fetch(`/api/projects/${project}/members`, { headers: h })).json()) as {
          members: { actor_id: string; name: string; agent?: boolean }[]
        }
        const other = on.members.find((m) => !m.agent && m.actor_id !== me.actor.id && m.name !== kit)
        if (!other) return 0
        const r = await fetch(`/api/agents/${agent}`, {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ takes_work_from: 'people', people: [other.actor_id] }),
        })
        return r.status
      },
      { agent: s.agent, project: s.project, kit: `Kit ${n}` },
    )
    expect(picked).toBe(200)
    // The @ menu of the room, after a reload so the room's people are read again.
    await them.reload()
    await openProject(them, 'Onboarding')
    await them.getByTestId('tool-messages').click()
    const box = them.locator('[data-message-field]')
    // Reloaded on the room already, so the press does not focus it: a click does.
    await box.click()
    await expect(box).toBeFocused({ timeout: 15_000 })
    // What was typed there before may be kept as a draft.
    await them.keyboard.press('ControlOrMeta+a')
    await them.keyboard.press('Backspace')
    await them.keyboard.type('@Helper')
    const told = them.locator(`[data-mention-row="${s.agent}"] [data-mention-not-told]`)
    await expect(told).toHaveText('Won’t be told', { timeout: 15_000 })
    await expect(told).toHaveAttribute('title', /^Takes work only from .+ and 1 other$/, { timeout: 15_000 })
    await them.keyboard.press('Escape')
  } finally {
    await them.context().close()
  }
})
