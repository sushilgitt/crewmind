import { test, expect, type Page } from '@playwright/test'
import { login, openProject, settleThenReload } from './helpers.js'

/*
 * An emoji on a comment. Who
 * may and what is kept is asked of the server in
 * `server/test/comment-reactions.test.ts`; this is the press: the face beside
 * a comment opens the picker, the pill lands, says who, comes back after a
 * reload, and the pill pressed takes it back.
 */

async function asMe<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([m, p, b]) => {
      const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
      const r = await fetch(`/api${p}`, {
        method: m,
        headers: { 'content-type': 'application/json', 'x-api-version': '1', authorization: `Bearer ${s.access_token}` },
        ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
      })
      return (await r.json()) as unknown
    },
    [method, path, body] as const,
  ) as Promise<T>
}

test('a comment on a task takes a reaction, drawn as a message’s is', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page)
  await page.goto('/')
  const stamp = Date.now()
  const { projects } = await asMe<{ projects: { id: string; name: string }[] }>(page, 'GET', '/projects')
  const onboarding = projects.find((p) => p.name === 'Onboarding')!
  await asMe(page, 'POST', `/projects/${onboarding.id}/tasks`, { title: `Review the PR ${stamp}` })

  await openProject(page, 'Onboarding')
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Review the PR ${stamp}` })
    .first()
    .click()
  await page.getByTestId('new-comment').fill(`Done, here is the PR ${stamp}`)
  await page.getByTestId('new-comment').press('Enter')
  const said = page.locator('[data-comment]').filter({ hasText: `Done, here is the PR ${stamp}` })
  await expect(said).toBeVisible({ timeout: 15_000 })
  /* Its id is the server's once the read after the write is in. */
  await expect(said).not.toHaveAttribute('data-comment-id', /^pending:/, { timeout: 15_000 })

  /* The face beside it, under the pointer, opens the picker. */
  await said.hover()
  await said.getByTestId('comment-add-reaction').click()
  await page.locator('[data-emoji]').first().click()
  const thumbs = said.locator('[data-reaction="👍"]')
  await expect(thumbs).toHaveText(/1/)
  await expect(thumbs).toHaveAttribute('aria-pressed', 'true')
  /* Who, under the pointer, as a sentence. */
  await thumbs.hover()
  await expect(said.locator('[data-reaction-who]')).toContainText('You reacted')

  /* The server's, not only the screen's. */
  await settleThenReload(page, '/reactions/')
  const again = page.locator('[data-comment]').filter({ hasText: `Done, here is the PR ${stamp}` })
  await expect(again.locator('[data-reaction="👍"]')).toHaveText(/1/, { timeout: 15_000 })

  /* Pressed, the pill takes it back. */
  await again.locator('[data-reaction="👍"]').click()
  await expect(again.locator('[data-reaction="👍"]')).toHaveCount(0)
  await settleThenReload(page, '/reactions/')
  await expect(page.locator('[data-comment]').filter({ hasText: `Done, here is the PR ${stamp}` })).toBeVisible({ timeout: 15_000 })
  await expect(
    page
      .locator('[data-comment]')
      .filter({ hasText: `Done, here is the PR ${stamp}` })
      .locator('[data-reaction]'),
  ).toHaveCount(0)
})
