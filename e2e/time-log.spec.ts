import { test, expect, type Page } from '@playwright/test'
import { drawnWhole, login, pickDate } from './helpers.js'

/**
 * A project's time log.
 *
 * Reached from the Hours section of the project's settings, it opens whole
 * on This month, a preset narrows it to last month and says so in the
 * address, a custom stretch takes both ends, and a person pressed narrows
 * the entries to theirs. What is counted and who may read it are the
 * server's tests (`server/test/time.test.ts`). `TIME_LOG_SHOTS` names a
 * folder to keep pictures in.
 */
const SHOTS = process.env.TIME_LOG_SHOTS

type J = Record<string, any>

async function ask(page: Page, path: string, body?: unknown): Promise<J & { status: number }> {
  return page.evaluate(
    async ({ path, body }) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const r = await fetch(`/api${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      return { status: r.status, ...((await r.json().catch(() => ({}))) as Record<string, unknown>) }
    },
    { path, body },
  )
}

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

for (const width of [1440, 390]) {
  test(`the time log opens whole from Settings and narrows by dates and person (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await login(page)
    const ws = new URL(page.url()).pathname.split('/')[1]!
    const me = (await ask(page, '/me')) as J
    const project = await ask(page, '/projects', { name: `Hours ${Date.now() % 1_000_000}` })
    const task = await ask(page, `/projects/${project.id}/tasks`, { title: 'Write the brief' })
    const now = new Date()
    const today = dayOf(now)
    const lastMonth = dayOf(new Date(now.getFullYear(), now.getMonth() - 1, 3))
    for (const [minutes, spent_on, note] of [
      [90, today, 'first draft'],
      [45, lastMonth, null],
    ] as const) {
      const made = await ask(page, '/time', { project_id: project.id, object_type: 'task', object_id: task.id, minutes, spent_on, note })
      expect(made.status).toBe(201)
    }

    await page.goto(`/${ws}/${project.slug}/settings`)
    const door = page.getByTestId('open-time-log')
    await expect(door).toBeVisible({ timeout: 30_000 })
    await door.hover()
    await page.waitForTimeout(400)
    const heights = await drawnWhole(page, '[data-whole="time-log"]', () => door.click())
    expect(heights).toHaveLength(1)
    await expect(page).toHaveURL(new RegExp(`/${ws}/${project.slug}/settings/time$`))

    // This month: today's entry, on its task, with its note.
    const entries = page.locator('[data-time-entry]')
    await expect(entries).toHaveCount(1)
    await expect(entries.first()).toContainText('Write the brief')
    await expect(entries.first()).toContainText('first draft')
    await expect(entries.first()).toContainText('1h 30m')
    await expect(page.getByTestId('time-log-total')).toHaveText('1h 30m')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/time-log-${width}.png` })

    // Last month, said in the address.
    await page.getByTestId('time-log-range').selectOption('last-month')
    await expect(page).toHaveURL(/\/settings\/time\?range=last-month$/)
    await expect(entries).toHaveCount(1)
    await expect(entries.first()).toContainText('45m')
    await expect(page.getByTestId('time-log-total')).toHaveText('45m')

    // A custom stretch from last month's day to today holds both.
    await page.getByTestId('time-log-range').selectOption('custom')
    await expect(page).toHaveURL(/\/settings\/time\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/)
    await pickDate(page, 'time-log-to', today)
    await pickDate(page, 'time-log-from', lastMonth)
    await expect(page).toHaveURL(new RegExp(`from=${lastMonth}&to=${today}`))
    await expect(entries).toHaveCount(2)
    await expect(page.getByTestId('time-log-total')).toHaveText('2h 15m')
    // Newest day first.
    await expect(entries.first()).toContainText('1h 30m')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/time-log-custom-${width}.png` })

    // One person pressed narrows the entries, and pressed again widens them.
    const mine = page.locator(`[data-time-person="${me.actor.id}"]`)
    await mine.click()
    await expect(page).toHaveURL(new RegExp(`who=${me.actor.id}`))
    await expect(mine).toHaveAttribute('aria-pressed', 'true')
    await expect(entries).toHaveCount(2)
    await mine.click()
    await expect(page).not.toHaveURL(/who=/)

    // The task opens from its row.
    await page.locator(`[data-time-task="${task.id}"]`).first().click()
    await expect(page).toHaveURL(new RegExp(`/${ws}/${project.slug}/tasks/${task.number}`))

    // And back returns to the stretch it was on.
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`from=${lastMonth}&to=`))
    await expect(entries).toHaveCount(2)
  })
}
