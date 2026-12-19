import { test, expect } from '@playwright/test'
import { add, login, make, openProject } from './helpers.js'

/*
 * A task opened from its list and closed with the arrow is a step back to
 * the list, not a step forward to it: Back after it used to open the same
 * task again (issue 3 on the public repository).
 */
test('closing a task opened from its list is a step back, so Back does not open it again', async ({ page }) => {
  await login(page)
  const stamp = Date.now()
  await add(page, 'new-project', `Back ${stamp}`)
  await openProject(page, `Back ${stamp}`)
  await page.getByTestId('tool-tasks').click()
  await make(page, page.getByTestId('create-new-task'), `Walk back ${stamp}`)

  const onTask = /\/tasks\/\d+$/
  /* The helper has put the list back after making it. */
  await expect(page).not.toHaveURL(onTask, { timeout: 15_000 })
  const list = new URL(page.url()).pathname
  expect(list).toMatch(/\/tasks$/)

  /* Opened from the row, and closed with the arrow. */
  await page
    .locator('[data-task]')
    .filter({ hasText: `Walk back ${stamp}` })
    .locator('[data-open-task]')
    .click()
  await expect(page).toHaveURL(onTask)
  await page.getByTestId('close-task').first().click()
  await expect(page).toHaveURL(new RegExp(`${list}$`))

  /* Forward is the task: the arrow went back, it did not push the list. */
  await page.goForward()
  await expect(page).toHaveURL(onTask)
  await expect(page.getByTestId('task-title')).toBeVisible({ timeout: 15_000 })

  /* And Escape is the same step. */
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(new RegExp(`${list}$`))
  await page.goBack()
  await expect(page).not.toHaveURL(onTask)
})
