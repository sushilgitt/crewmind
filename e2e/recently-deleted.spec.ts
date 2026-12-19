import { test, expect, type Page } from '@playwright/test'
import { add, login, openProject, pickType } from './helpers.js'

/**
 * A project's Recently Deleted, and Files' places and Type filter at their
 * addresses.
 */
const SHOTS = process.env.SHOTS_DIR ?? ''
const shot = async (page: Page, name: string, target?: ReturnType<Page['locator']>) => {
  if (!SHOTS) return
  const path = `${SHOTS}/${name}.png`
  await (target ? target.screenshot({ path }) : page.screenshot({ path }))
}

async function openFiles(page: Page) {
  await login(page)
  await openProject(page, 'Website')
  await page.getByTestId('tool-files').click()
  await expect(page.getByTestId('docs-add')).toBeVisible({ timeout: 15_000 })
}

/* Everybody's, whatever an earlier test left chosen. */
async function everybodys(page: Page) {
  await page.getByTestId('docs-whose').click()
  await page.locator('[data-docs-whose="recent"]').click()
}

async function deleteRow(page: Page, name: string) {
  const row = page.locator('[data-file]').filter({ hasText: name })
  await expect(row.getByTestId('file-row-menu')).toBeVisible({ timeout: 15_000 })
  await row.hover()
  await row.getByTestId('file-row-menu').click()
  const deleted = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'DELETE')
  await page.getByTestId('delete-file-row').click()
  expect((await deleted).status()).toBe(200)
  await expect(row).toHaveCount(0)
}

test('a deleted document waits in Recently Deleted, comes back, and another goes forever', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await openFiles(page)
  const keep = `Keep me ${Date.now()}`
  const lose = `Lose me ${Date.now()}`
  await add(page, 'new-document', keep)
  await add(page, 'new-document', lose)
  await everybodys(page)
  await deleteRow(page, keep)

  /* At the foot of the whose menu, under a hairline. */
  await page.getByTestId('docs-whose').click()
  const door = page.getByTestId('open-bin')
  await expect(door).toHaveText('Recently Deleted')
  await shot(page, 'menu-dark', page.locator('main'))
  await door.click()

  /* Its own address, its path at the head, and every type at once: the
     filters stand down. */
  await expect(page).toHaveURL(/\/files\/deleted$/)
  await expect(page.getByTestId('folder-path').locator('[data-crumb-here]')).toHaveText('Recently Deleted')
  await expect(page.getByTestId('docs-filter')).toHaveCount(0)
  const kept = page.locator('[data-bin-row]').filter({ hasText: keep })
  await expect(kept).toHaveCount(1, { timeout: 15_000 })
  await expect(kept).toContainText('Deleted by you')
  await expect(kept.locator('[data-days-left]')).toHaveText('30 days left')

  /* Restored: out of the bin at once, and back among the Docs. */
  const restored = page.waitForResponse((r) => r.url().includes('/restore') && r.request().method() === 'POST')
  await kept.getByTestId('bin-restore').click()
  await expect(kept).toHaveCount(0)
  expect((await restored).status()).toBe(200)
  await page.getByTestId('folder-path').locator('[data-crumb="top"]').click()
  await expect(page).toHaveURL(/\/files$/)
  await expect(page.locator('[data-file]').filter({ hasText: keep })).toHaveCount(1, { timeout: 15_000 })

  /* Another, for good: asked first, by name, then gone and 404. */
  await deleteRow(page, lose)
  await page.goto(page.url().replace(/\/files$/, '/files/deleted'))
  const lost = page.locator('[data-bin-row]').filter({ hasText: lose })
  await expect(lost).toHaveCount(1, { timeout: 15_000 })
  await shot(page, 'bin-dark', page.locator('main'))
  await lost.getByTestId('bin-delete-forever').click()
  const dialog = page.getByTestId('purge-file')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(`Delete “${lose}” forever?`)
  await expect(dialog).toContainText('can’t be undone')
  await shot(page, 'confirm-dark')
  const purged = page.waitForResponse((r) => r.url().includes('/forever') && r.request().method() === 'DELETE')
  await page.getByTestId('purge-file-confirm').click()
  const answer = await purged
  expect(answer.status()).toBe(200)
  expect(answer.request().postDataJSON()).toHaveProperty('confirm')
  await expect(lost).toHaveCount(0)
  await expect(dialog).toHaveCount(0)

  /* Gone on the server, not only from the screen. */
  const id = /\/api\/files\/([^/]+)\/forever/.exec(answer.url())![1]!
  const status = await page.evaluate(async (fileId) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}` }
    return (await fetch(`/api/files/${fileId}`, { headers })).status
  }, id)
  expect(status).toBe(404)
  await page.reload()
  await expect(page.locator('[data-bin]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-bin-row]').filter({ hasText: lose })).toHaveCount(0)

  /* A bare /files is the top level, never the bin. */
  await page.goto(page.url().replace(/\/files\/deleted$/, '/files'))
  await expect(page.getByTestId('docs-filter')).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(/\/files$/)
})

test('a type is a step in the address, back walks back through it, and a file closes back to it', async ({ page }) => {
  await openFiles(page)
  await add(page, 'new-document', `Walk ${Date.now()}`)
  await pickType(page, 'docs')
  await expect(page).toHaveURL(/\/files\?type=docs$/)
  await pickType(page, 'images')
  await expect(page).toHaveURL(/\/files\?type=images$/)
  await pickType(page, 'links')
  await expect(page).toHaveURL(/\/files\?type=links$/)

  await page.goBack()
  await expect(page).toHaveURL(/\/files\?type=images$/)
  await expect(page.getByTestId('files-type').locator('[data-type="images"]')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/files\?type=docs$/)
  await expect(page.getByTestId('files-type').locator('[data-type="docs"]')).toBeVisible()

  /* Loaded straight from its address. */
  await page.goto(page.url().replace(/\?type=docs$/, '?type=uploads'))
  await expect(page.getByTestId('files-type').locator('[data-type="uploads"]')).toBeVisible({ timeout: 15_000 })

  /* A document opened under Docs: back is Docs, and so is its ×. */
  await pickType(page, 'docs')
  await everybodys(page)
  await page.locator('[data-open-file]').first().click()
  await expect(page.getByTestId('file-name')).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(/\/files\/\d+$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/files\?type=docs$/)
  await page.locator('[data-open-file]').first().click()
  await expect(page.getByTestId('file-name')).toBeVisible({ timeout: 15_000 })
  await page.getByTestId('close-file').click()
  await expect(page).toHaveURL(/\/files\?type=docs$/)
  await expect(page.getByTestId('files-type').locator('[data-type="docs"]')).toBeVisible()
})
