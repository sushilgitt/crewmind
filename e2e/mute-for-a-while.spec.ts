import { test, expect } from '@playwright/test'
import { drawnWhole, login, openProject } from './helpers.js'

/**
 * A room muted for a while.
 * The hour going by, and what reaches whom while it runs, are
 * `mute-for-a-while.test.ts`; this is the bell's menu, the words beside it
 * and in the column, and turning it back on.
 */
test('a room is muted for an hour from its bell, says until when, and is turned back on', async ({ page }) => {
  await login(page)
  await openProject(page, 'Acme rebrand')
  await page.getByTestId('tool-messages').click()
  await expect(page.getByLabel('Message').first()).toBeVisible({ timeout: 30_000 })
  const bell = page.getByTestId('room-notify').first()
  const face = bell.locator('[data-level]')
  const menu = page.locator('[data-popover]')

  // From a loud room, whatever an earlier run left.
  if ((await face.getAttribute('data-level')) !== 'all') {
    await bell.click()
    await menu.locator('[data-notify="all"]').click()
    await expect(face).toHaveAttribute('data-level', 'all')
  }

  // The menu opens whole: two levels, Mute and its four whiles, nothing to turn back on.
  const heights = await drawnWhole(page, '[data-popover]', () => bell.click())
  expect(heights).toHaveLength(1)
  await expect(menu.locator('[data-notify]')).toHaveCount(2)
  await expect(menu.locator('[data-mute-head]')).toContainText('Mute')
  await expect(menu.locator('[data-mute="hour"]')).toContainText('For 1 hour')
  await expect(menu.locator('[data-mute="tomorrow"]')).toContainText('Until tomorrow')
  await expect(menu.locator('[data-mute="ever"]')).toHaveText('Until I turn it back on')
  await expect(menu.locator('[data-mute="off"]')).toHaveCount(0)

  const put = page.waitForResponse((r) => /\/api\/conversations\/[^/]+\/notify$/.test(r.url()) && r.request().method() === 'PUT')
  await menu.locator('[data-mute="hour"]').click()
  await expect(menu).toHaveCount(0)
  const answer = await put
  expect(answer.status()).toBe(200)
  const sent = JSON.parse(answer.request().postData() ?? '{}') as { notify: string; until: string }
  expect(sent.notify).toBe('none')
  const ahead = Date.parse(sent.until) - Date.now()
  expect(ahead).toBeGreaterThan(55 * 60_000)
  expect(ahead).toBeLessThanOrEqual(60 * 60_000)

  // Said at once beside the bell, and in the column's tooltip when the room is listed there.
  await expect(face).toHaveAttribute('data-level', 'none')
  await expect(page.locator('[data-muted-until]').first()).toHaveText(/^Muted until (tomorrow at )?\d/)
  const id = /conversations\/([^/]+)\/notify/.exec(answer.url())![1]!
  const row = page.locator(`aside [data-room][data-order="${id}"]`)
  const listed = (await row.count()) > 0
  if (listed) await expect(row).toHaveAttribute('title', /Muted until (tomorrow at )?\d/)

  // The server has it: read again, still muted, until the same moment.
  await page.reload()
  await expect(page.getByLabel('Message').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('[data-muted-until]').first()).toHaveText(/^Muted until (tomorrow at )?\d/)

  // Turned back on from the menu, whose head says until when.
  await page.getByTestId('room-notify').first().click()
  await expect(menu.locator('[data-mute-head]')).toContainText(/Muted until (tomorrow at )?\d/)
  const off = page.waitForResponse((r) => /\/api\/conversations\/[^/]+\/notify$/.test(r.url()) && r.request().method() === 'PUT')
  await menu.locator('[data-mute="off"]').click()
  await expect(menu).toHaveCount(0)
  expect(JSON.parse((await off).request().postData() ?? '{}')).toEqual({ notify: 'all' })
  await expect(page.getByTestId('room-notify').first().locator('[data-level]')).toHaveAttribute('data-level', 'all')
  await expect(page.locator('[data-muted-until]')).toHaveCount(0)
  if (listed) await expect(row).not.toHaveAttribute('title', /Muted/)
})
