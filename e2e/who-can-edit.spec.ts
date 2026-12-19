import { test, expect, type Page, type Locator } from '@playwright/test'
import { login, openProject, drawnWhole } from './helpers.js'

/**
 * Who can edit a document. Who may, on every
 * path, is asked of the server in `server/test/who-can-edit.test.ts`; this
 * is the walk: the choice in the panel that says who sees it, chosen people
 * picked in the same list, a document for agents starting as its author's,
 * and what a reader who may not edit is shown.
 */
const SHOTS = process.env.SHOTS_DIR ?? ''
async function shot(page: Page, name: string, target?: Locator) {
  if (!SHOTS) return
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(150)
    const path = `${SHOTS}/${name}-${scheme}.png`
    await (target ? target.screenshot({ path }) : page.screenshot({ path }))
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

async function newDocument(page: Page, project: string, title: string) {
  await login(page)
  await openProject(page, project)
  await page.getByTestId('tool-files').click()
  await expect(page.getByTestId('docs-add')).toBeVisible({ timeout: 15_000 })
  await page.getByTestId('docs-add').click()
  await page.getByTestId('create-new-document').click()
  const name = page.getByTestId('file-name')
  await expect(name).toBeVisible({ timeout: 15_000 })
  const renamed = page.waitForResponse((r) => r.url().includes('/api/files/') && r.request().method() === 'PATCH')
  await name.fill(title)
  await name.evaluate((el) => (el as HTMLElement).blur())
  await renamed
}

/** The file as the server keeps it, read as this page's person. */
async function kept(page: Page, project: string, title: string) {
  return page.evaluate(
    async ({ project, title }) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const headers = { 'x-api-version': '1', authorization: `Bearer ${s.access_token}` }
      const get = async <T>(path: string) => (await (await fetch(path, { headers })).json()) as T
      const { projects } = await get<{ projects: { id: string; name: string }[] }>('/api/projects')
      const p = projects.find((x) => x.name === project)!
      const { files } = await get<{ files: { id: string; name: string }[] }>(`/api/projects/${p.id}/files`)
      const f = files.find((x) => x.name === title)!
      const { file } = await get<{ file: { editors: string; editor_ids: string[] } }>(`/api/files/${f.id}`)
      const { members } = await get<{ members: { actor_id: string; name: string }[] }>(`/api/projects/${p.id}/members`)
      return { editors: file.editors, editors_named: file.editor_ids.map((id) => members.find((m) => m.actor_id === id)?.name) }
    },
    { project, title },
  )
}

test('who can edit: chosen in the panel that says who sees it, people picked in its one list, and saved', async ({ page }) => {
  const title = `Release plan ${Date.now()}`
  await newDocument(page, 'Acme rebrand', title)
  const access = page.getByTestId('doc-access')
  await expect(access).toHaveText('Publish', { timeout: 15_000 })

  /* The panel opens whole, the choice and the project's people in it from its first frame. */
  await access.hover()
  const heights = await drawnWhole(page, '[data-testid="doc-access-panel"]', () => access.click())
  expect(heights.length).toBe(1)
  const panel = page.getByTestId('doc-access-panel')
  const choice = page.getByTestId('doc-editors')
  await expect(choice).toHaveValue('all')
  await expect(page.locator('[data-editors-line]')).toHaveText('Anyone who can see it can edit it.')
  await expect(page.locator('[data-can-edit]')).toHaveCount(0)
  await page.getByTestId('audience-project').click()
  await shot(page, 'who-can-edit-panel', panel)

  /* Chosen people: each row carries its own Can edit, and nothing moves. */
  const tall = (await panel.boundingBox())!.height
  await choice.selectOption('chosen')
  const sam = page.locator('[data-pick-member]').filter({ hasText: 'Sam' })
  const robin = page.locator('[data-pick-member]').filter({ hasText: 'Robin' })
  await expect(sam.locator('[data-can-edit]')).toBeVisible()
  expect((await panel.boundingBox())!.height).toBe(tall)
  await expect(page.locator('[data-editors-line]')).toHaveText('The owner and the project’s managers can always edit.')
  await sam.locator('[data-can-edit]').click()
  await expect(sam.locator('[data-can-edit]')).toHaveAttribute('aria-pressed', 'true')
  await expect(robin.locator('[data-can-edit]')).toHaveAttribute('aria-pressed', 'false')
  /* The pill's press is its own: who sees it did not change. */
  await expect(sam.locator('input[type="checkbox"]')).toBeChecked()
  await shot(page, 'who-can-edit-chosen', panel)

  const published = page.waitForResponse((r) => r.url().includes('/audience') && r.request().method() === 'PUT')
  const chosen = page.waitForResponse((r) => r.url().includes('/editors') && r.request().method() === 'PUT')
  await page.getByTestId('doc-access-save').click()
  expect((await published).status()).toBe(200)
  expect((await chosen).status()).toBe(200)
  expect(await kept(page, 'Acme rebrand', title)).toEqual({ editors: 'chosen', editors_named: ['Sam'] })

  /* Opened again, it says what was saved. */
  await access.click()
  await expect(page.getByTestId('doc-editors')).toHaveValue('chosen')
  await expect(page.locator('[data-pick-member]').filter({ hasText: 'Sam' }).locator('[data-can-edit]')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  /* Back to everyone. */
  await page.getByTestId('doc-editors').selectOption('all')
  const widened = page.waitForResponse((r) => r.url().includes('/editors') && r.request().method() === 'PUT')
  await page.getByTestId('doc-access-save').click()
  expect((await widened).status()).toBe(200)
  expect(await kept(page, 'Acme rebrand', title)).toEqual({ editors: 'all', editors_named: [] })
})

test('a document marked for agents starts as its author’s alone, and the panel says why', async ({ page }) => {
  const title = `How agents work ${Date.now()}`
  await newDocument(page, 'Website', title)
  const access = page.getByTestId('doc-access')
  await expect(access).toHaveText('Publish', { timeout: 15_000 })
  await access.hover()
  await access.click()
  await page.getByTestId('audience-project').click()
  const published = page.waitForResponse((r) => r.url().includes('/audience') && r.request().method() === 'PUT')
  await page.getByTestId('doc-access-save').click()
  expect((await published).status()).toBe(200)

  await page.getByTestId('file-menu').click()
  const marked = page.waitForResponse((r) => r.url().includes('/for-agents') && r.request().method() === 'PUT')
  await page.getByTestId('for-agents').click()
  const answer = await marked
  expect(answer.status()).toBe(200)
  expect(((await answer.json()) as { editors: string }).editors).toBe('author')
  await page.keyboard.press('Escape')

  await access.click()
  await expect(page.getByTestId('doc-editors')).toHaveValue('author')
  await expect(page.locator('[data-editors-line]')).toHaveText('Marked for agents, so it starts with only its author able to edit.')
  await shot(page, 'who-can-edit-for-agents', page.getByTestId('doc-access-panel'))
  /* Widened again, the line says what that means for agents. */
  await page.getByTestId('doc-editors').selectOption('all')
  await expect(page.locator('[data-editors-line]')).toHaveText('Agents on the project can edit it too.')
  await page.keyboard.press('Escape')
  expect((await kept(page, 'Website', title)).editors).toBe('author')
})

test('a reader who may not edit sees it read-only, with one line saying who can', async ({ page }) => {
  const title = `Sam’s notes ${Date.now()}`
  await newDocument(page, 'Acme rebrand', title)
  await page.getByTestId('close-file').click()
  /* The answer a reader who may not change it is given — Sam kept it to
     himself — drawn from the server's own read with only those fields
     said otherwise: who may is the server's (`server/test/who-can-edit.test.ts`). */
  await page.route(/\/api\/files\/[0-9a-f-]{36}$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const json = (await res.json()) as { file: Record<string, unknown> }
    json.file = { ...json.file, may_edit: false, may_share: false, may_choose_editors: false, editors: 'author', author_name: 'Sam' }
    await route.fulfill({ response: res, json })
  })
  const row = page.locator('[data-file]').filter({ hasText: title }).first()
  await row.locator('[data-open-file]').click()
  const line = page.locator('[data-who-edits]')
  await expect(line).toHaveText('Only Sam can edit', { timeout: 15_000 })
  await expect(page.getByTestId('file-name')).toBeDisabled()
  await shot(page, 'who-can-edit-read-only')
  /* Kept to some editors and not theirs to say who sees it: not put on
     the web from here. */
  await page.getByTestId('file-menu').click()
  await expect(page.getByTestId('save-as-template')).toBeVisible()
  await expect(page.getByTestId('share-to-web')).toHaveCount(0)
})
