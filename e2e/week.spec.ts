import { test, expect } from '@playwright/test'
import { login } from './helpers.js'

/**
 * A project's week. Set in the project's Settings,
 * Calendar: Sunday first and a Friday–Saturday weekend. Then the date
 * picker's first column is Sunday, and the timeline's weekend is Friday and
 * Saturday.
 */
test('a project’s week, set in its Settings, is the date picker’s first column and the timeline’s weekend', async ({ page }) => {
  await login(page)
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const s = await page.evaluate(async () => {
    const t = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${t.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const p = (await (
      await fetch('/api/projects', { method: 'POST', headers: h, body: JSON.stringify({ name: `Week ${Date.now()}` }) })
    ).json()) as {
      id: string
      slug: string
    }
    const made = (await (
      await fetch(`/api/projects/${p.id}/tasks`, { method: 'POST', headers: h, body: JSON.stringify({ title: 'Plan it' }) })
    ).json()) as {
      id: string
      number: number
    }
    return { id: p.id, slug: p.slug, task: made }
  })
  const week = () =>
    page.evaluate(async (id) => {
      const t = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const r = await fetch(`/api/projects/${id}`, { headers: { authorization: `Bearer ${t.access_token}`, 'x-api-version': '1' } })
      const p = (await r.json()) as { week_starts: number; weekend: number[] }
      return { starts: p.week_starts, weekend: p.weekend }
    }, s.id)

  /* Settings, Calendar: Sunday first; Friday on, Sunday off. */
  await page.goto(`/${ws}/${s.slug}/settings`)
  const section = page.getByTestId('week-settings')
  await expect(section).toBeVisible()
  await page.getByTestId('week-starts').selectOption('7')
  await expect.poll(week).toEqual({ starts: 7, weekend: [6, 7] })
  /* The chips in the week's order now: Sunday first. */
  await expect(section.locator('[data-weekend-day]').first()).toHaveAttribute('data-weekend-day', '7')
  await section.locator('[data-weekend-day="5"]').click()
  await expect.poll(week).toEqual({ starts: 7, weekend: [5, 6, 7] })
  await section.locator('[data-weekend-day="7"]').click()
  await expect.poll(week).toEqual({ starts: 7, weekend: [5, 6] })

  /* The task's due date picker: Sunday is its first column. */
  await page.goto(`/${ws}/${s.slug}/tasks/${s.task.number}`)
  await page.getByTestId('task-due').click()
  await expect(page.locator('[data-weekday]').first()).toHaveAttribute('data-weekday', '7')
  await page.keyboard.press('Escape')

  /* The timeline: Friday and Saturday are its weekend. */
  await page.goto(`/${ws}/${s.slug}/tasks?view=timeline`)
  await expect(page.locator('[data-weekend]').first()).toHaveAttribute('data-weekend', '5,6')
  const friday = page.locator('[data-day-head][data-off]').first()
  await expect(friday).toBeVisible()
  const off = await page
    .locator('[data-day-head][data-off]')
    .evaluateAll((els) => els.map((el) => new Date(`${el.getAttribute('data-day-head')}T12:00:00Z`).getUTCDay()))
  expect(new Set(off)).toEqual(new Set([5, 6]))
})
