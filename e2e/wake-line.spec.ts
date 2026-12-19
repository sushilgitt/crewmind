import { test, expect, type Page } from '@playwright/test'
import { login, openProject } from './helpers.js'

/**
 * Who a line wakes, said under it before it is sent.
 * Who is said apart as not told is `web/test/wakes.test.ts`; here, the line
 * under a task's comment field and a room's, and that neither field moves
 * when it speaks.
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

const topOf = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!.y

test('a comment that names an agent says it wakes it, a note says it wakes none, and the field never moves', async ({ page }) => {
  await login(page)
  const stamp = Date.now()
  const name = `Waker ${String(stamp).slice(-5)}`
  const projects = (await as(page, '/projects')).body.projects as { id: string; name: string }[]
  const project = projects.find((p) => p.name === 'Website')!
  const agent = await as(page, '/agents', { method: 'POST', body: { name, project_ids: [project.id], reach: 'runner' } })
  expect(agent.status).toBe(201)
  const { agent_id: agentId } = agent.body as { agent_id: string }
  expect((await as(page, `/projects/${project.id}/tasks`, { method: 'POST', body: { title: `Wake me ${stamp}` } })).status).toBe(201)

  await openProject(page, 'Website')
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Wake me ${stamp}` })
    .first()
    .click()
  const field = page.getByTestId('new-comment')
  await expect(field).toBeVisible({ timeout: 15_000 })
  const line = page.locator('[data-wake-line]').first()
  /* The slot is there before anybody is named, a line tall and silent. */
  await expect(line).toHaveCSS('opacity', '0')
  expect((await line.boundingBox())!.height).toBe(20)
  const before = await topOf(page, '[data-testid="new-comment"]')

  await field.click()
  await field.pressSequentially('Over to you @Waker')
  await expect(page.locator(`[data-mention-row="${agentId}"]`)).toBeVisible({ timeout: 15_000 })
  await field.press('Enter')
  await expect(line).toHaveText(`Wakes ${name}`)
  await expect(line).toHaveCSS('opacity', '1')
  expect(await topOf(page, '[data-testid="new-comment"]'), 'the field did not move').toBe(before)

  /* A note: none is woken, whoever it names. */
  await field.press('Home')
  await field.pressSequentially('/note ')
  await expect(line).toHaveText('Note · doesn’t wake agents')

  /* Words taken away, nothing is said. */
  await field.fill('')
  await expect(line).toHaveCSS('opacity', '0')
  expect(await topOf(page, '[data-testid="new-comment"]')).toBe(before)
})

test('a room’s line that names an agent says it wakes it, in the slot under the field', async ({ page }) => {
  await login(page)
  const stamp = Date.now()
  const name = `Caller ${String(stamp).slice(-5)}`
  const projects = (await as(page, '/projects')).body.projects as { id: string; name: string }[]
  const project = projects.find((p) => p.name === 'Website')!
  const agent = await as(page, '/agents', { method: 'POST', body: { name, project_ids: [project.id], reach: 'runner' } })
  expect(agent.status).toBe(201)
  const { agent_id: agentId } = agent.body as { agent_id: string }

  await openProject(page, 'Website')
  await page.getByTestId('tool-messages').click()
  const box = page.locator('[data-message-field]')
  await box.click()
  await expect(box).toBeFocused({ timeout: 15_000 })
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  const before = await topOf(page, '[data-chat-composer]')
  await page.keyboard.type('@Caller')
  await expect(page.locator(`[data-mention-row="${agentId}"]`)).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Enter')
  const slot = page.locator('[data-typing-line]').first()
  await expect(slot).toHaveAttribute('data-wakes', '')
  await expect(slot).toHaveText(`Wakes ${name}`)
  expect(await topOf(page, '[data-chat-composer]'), 'the field did not move').toBe(before)

  /* Taken out again, the slot goes quiet. */
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await expect(slot).not.toHaveAttribute('data-wakes', '')
})
