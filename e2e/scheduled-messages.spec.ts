import { test, expect } from '@playwright/test'
import { drawnWhole, login, openProject } from './helpers.js'

/**
 * Scheduled messages. The
 * rules the server keeps — whose, sent once, asked again when it goes —
 * are `scheduled-messages.test.ts`; this is the chevron beside the arrow,
 * the row over the line, Send now, and the message in the history.
 */

test('a message is scheduled from the chevron, waits over the line, and Send now puts it in the history', async ({ page }) => {
  await login(page)
  await openProject(page, 'Acme rebrand')
  await page.getByTestId('tool-messages').click()
  const line = page.locator('[data-chat-composer]').first().getByLabel('Message')
  await expect(line).toBeVisible({ timeout: 30_000 })
  const words = `Good morning, Lisbon ${Date.now()}`
  await line.fill(words)

  // The menu, opened whole beside the arrow.
  const heights = await drawnWhole(page, '[data-schedule-menu]', () => page.getByTestId('schedule-message').first().click())
  expect(heights).toHaveLength(1)
  const menu = page.locator('[data-schedule-menu]')
  await expect(menu.locator('[data-remind-now]')).toHaveText('Schedule message')
  await expect(menu.locator('[data-remind-pick="tomorrow"]')).toHaveText(/^Tomorrow at /)
  await expect(menu.locator('[data-remind-pick="monday"]')).toHaveText(/^Monday at /)
  await expect(menu.locator('[data-remind-pick="remove"]')).toHaveCount(0)

  const made = page.waitForResponse(
    (r) => /\/api\/conversations\/[^/]+\/scheduled-messages$/.test(r.url()) && r.request().method() === 'POST',
  )
  await menu.locator('[data-remind-pick="tomorrow"]').click()
  await expect(menu).toHaveCount(0)
  // The line is empty again, and the message waits over it — not in the history.
  await expect(line).toHaveText('')
  const row = page.locator('[data-scheduled-over-line] [data-scheduled-row]').filter({ hasText: words })
  await expect(row).toBeVisible()
  await expect(row.getByTestId('scheduled-when')).toHaveText(/^Sends Tomorrow, /)
  expect((await made).status()).toBe(201)
  await expect(page.locator('[data-history] [data-message]').filter({ hasText: words })).toHaveCount(0)

  // Still there after a reload: the server keeps it.
  await page.reload()
  await expect(page.locator('[data-scheduled-over-line] [data-scheduled-row]').filter({ hasText: words })).toBeVisible({ timeout: 30_000 })

  // Sent now: off the line, into the history.
  const again = page.locator('[data-scheduled-over-line] [data-scheduled-row]').filter({ hasText: words })
  const sent = page.waitForResponse((r) => /\/api\/scheduled-messages\/[^/]+\/send$/.test(r.url()))
  await again.getByTestId('scheduled-send-now').click()
  expect((await sent).status()).toBe(201)
  await expect(again).toHaveCount(0)
  await expect(page.locator('[data-history] [data-message]').filter({ hasText: words })).toBeVisible({ timeout: 15_000 })
})

test('a scheduled message is moved, edited and deleted from its row, and listed on the Chat page', async ({ page }) => {
  await login(page)
  await openProject(page, 'Acme rebrand')
  await page.getByTestId('tool-messages').click()
  const line = page.locator('[data-chat-composer]').first().getByLabel('Message')
  await expect(line).toBeVisible({ timeout: 30_000 })
  const words = `Before the stand-up ${Date.now()}`
  await line.fill(words)
  await page.getByTestId('schedule-message').first().click()
  await page.locator('[data-schedule-menu] [data-remind-pick="tomorrow"]').click()
  const row = page.locator('[data-scheduled-over-line] [data-scheduled-row]').filter({ hasText: words })
  await expect(row).toBeVisible()

  // Moved: the same menu, from its time.
  const moved = page.waitForResponse((r) => /\/api\/scheduled-messages\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await row.getByTestId('scheduled-when').click()
  await page.locator('[data-schedule-menu] [data-remind-pick="monday"]').click()
  expect((await moved).status()).toBe(200)
  await expect(row.getByTestId('scheduled-when')).not.toHaveText(/^Sends Tomorrow, /)

  // Edited in place.
  await row.getByTestId('scheduled-edit').click()
  const editor = page.locator('[data-scheduled-editor]')
  await expect(editor).toBeVisible()
  const field = editor.getByLabel('Message')
  await field.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' — edited')
  const saved = page.waitForResponse((r) => /\/api\/scheduled-messages\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await editor.getByTestId('save-message').click()
  expect((await saved).status()).toBe(200)
  const edited = page.locator('[data-scheduled-over-line] [data-scheduled-row]').filter({ hasText: `${words} — edited` })
  await expect(edited).toBeVisible()

  // On the Chat page, with its room.
  const ws = new URL(page.url()).pathname.split('/')[1]
  await page.goto(`/${ws}/chat`)
  const listed = page.locator('[data-scheduled-chats] [data-scheduled-row]').filter({ hasText: `${words} — edited` })
  await expect(listed).toBeVisible({ timeout: 30_000 })

  // Deleted: gone from the page, and nothing was said.
  const gone = page.waitForResponse((r) => /\/api\/scheduled-messages\/[^/]+$/.test(r.url()) && r.request().method() === 'DELETE')
  await listed.getByTestId('scheduled-delete').click()
  expect((await gone).status()).toBe(200)
  await expect(listed).toHaveCount(0)
})
