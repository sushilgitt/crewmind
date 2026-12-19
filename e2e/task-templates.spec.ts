import { test, expect } from '@playwright/test'
import { add, login, make, openProject, drawnWhole } from './helpers.js'

/**
 * A task saved as a template from its menu, picked in the new-task window,
 * renamed and deleted where it is picked.
 */
test('a task is saved as a template, and a new task starts from it', async ({ page }) => {
  await login(page)
  const stamp = Date.now()
  await add(page, 'new-project', `Shapes ${stamp}`)
  await openProject(page, `Shapes ${stamp}`)
  await page.getByTestId('tool-tasks').click()
  await make(page, page.getByTestId('create-new-task'), `Release ${stamp}`)
  await page
    .locator('[data-open-task]')
    .filter({ hasText: `Release ${stamp}` })
    .first()
    .click()
  await expect(page.getByTestId('task-title')).toHaveValue(`Release ${stamp}`, { timeout: 15_000 })

  // From the task's own menu; the task stays where it is.
  await page.getByTestId('task-menu').click()
  await page.getByTestId('save-as-template').click()
  await expect(page.locator('[data-copied]')).toHaveText('Saved as a template', { timeout: 15_000 })
  await expect(page.getByTestId('task-title')).toHaveValue(`Release ${stamp}`)

  // The new-task window: the head's "New task ▾" opens whole, the template in it.
  await page.getByTestId('new-anything').click()
  await expect(page.getByTestId('new-title')).toBeVisible({ timeout: 15_000 })
  const pick = page.getByTestId('new-template-pick')
  await expect(pick).toHaveText('New task')
  const heights = await drawnWhole(page, '[data-template-menu]', () => pick.click())
  expect(heights).toHaveLength(1)
  const option = page.getByTestId('template-option').filter({ hasText: `Release ${stamp}` })
  await expect(option).toHaveCount(1)
  await option.click()

  // Filled from it, and still the person's to change.
  await expect(page.getByTestId('new-title')).toHaveValue(`Release ${stamp}`)
  await expect(pick).toHaveText(`Release ${stamp}`)
  await page.getByTestId('new-title').fill(`Release next ${stamp}`)
  await page.getByTestId('make').click()
  await expect(page.getByTestId('task-title')).toHaveValue(`Release next ${stamp}`, { timeout: 15_000 })

  // The template is in no list: only the two tasks are.
  await page.getByTestId('tool-tasks').click()
  await expect(page.locator('[data-open-task]').filter({ hasText: String(stamp) })).toHaveCount(2, { timeout: 15_000 })

  // Renamed, then deleted, from its own ⋯ in the menu.
  await page.getByTestId('new-anything').click()
  await pick.click()
  await page.locator('[data-template-menu]').getByTestId('template-more').first().click()
  await page.getByTestId('template-rename').click()
  await page.getByTestId('template-name').fill(`Weekly release ${stamp}`)
  await page.getByTestId('template-name').press('Enter')
  await expect(page.getByTestId('template-option').filter({ hasText: `Weekly release ${stamp}` })).toHaveCount(1, {
    timeout: 15_000,
  })
  await page.locator('[data-template-menu]').getByTestId('template-more').first().click()
  await page.getByTestId('template-delete').click()
  await expect(page.getByTestId('no-templates')).toBeVisible({ timeout: 15_000 })
})
