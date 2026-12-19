import { test, expect, type Page } from '@playwright/test'
import { login, drawnWhole } from './helpers.js'

/**
 * A list into tasks. A Markdown or text
 * list dropped on a project's tasks, or pasted into a new task's title, is
 * read as tasks — each item a task, the items under it its subtasks, the
 * ticked ones done — and nothing is made until the window it opens is
 * answered with the press that says how many.
 */

type Row = { id: string; title: string; parent_id: string | null; list_id: string | null }

/** A project of its own, so its tasks are only what this test makes. */
async function stage(page: Page, n: number) {
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const made = await page.evaluate(async (n) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const p = (await (
      await fetch('/api/projects', { method: 'POST', headers: h, body: JSON.stringify({ name: `From a list ${n}` }) })
    ).json()) as {
      id: string
      slug: string
    }
    const { lists } = (await (await fetch(`/api/projects/${p.id}/lists`, { headers: h })).json()) as {
      lists: { id: string; name: string; finishes: boolean; icon: string; intake?: boolean }[]
    }
    return {
      id: p.id,
      slug: p.slug,
      first: lists.find((l) => !l.intake && !l.finishes)!,
      done: lists.find((l) => l.finishes && l.icon === 'done')!,
    }
  }, n)
  return { ws, ...made }
}

/** Every task of the project, parts too, as the server has them. */
async function tasksOf(page: Page, projectId: string): Promise<Row[]> {
  return page.evaluate(async (projectId) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const r = await fetch(`/api/projects/${projectId}/tasks?limit=200`, {
      headers: { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1' },
    })
    const { tasks } = (await r.json()) as { tasks: Row[] }
    return tasks
  }, projectId)
}

/** A file let go on the screen, as a browser hands one over. */
async function dropFile(page: Page, selector: string, name: string, text: string) {
  await page.evaluate(
    ([selector, name, text]) => {
      const target = document.querySelector(selector)!
      const data = new DataTransfer()
      data.items.add(new File([text], name, { type: '' }))
      for (const type of ['dragenter', 'dragover', 'drop'])
        target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
    },
    [selector, name, text] as const,
  )
}

/** Text pasted into the focused field, as the clipboard hands it over. */
async function paste(page: Page, text: string) {
  await page.evaluate((text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
}

const PLAN = [
  '# Launch plan',
  '',
  'What has to happen, in order:',
  '',
  '- [x] Write the brief',
  '- Build the page',
  '  - [ ] Header',
  '  - [x] Footer',
  '- Ship it',
  '',
].join('\n')

test('a list file dropped on the tasks asks first, then makes its items tasks, its nested items subtasks and its ticks done', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await login(page)
  const s = await stage(page, Date.now())
  await page.goto(`/${s.ws}/${s.slug}/tasks`)
  await expect(page.locator('[data-list-drop]')).toBeVisible({ timeout: 15_000 })

  /* The window opens whole, saying how many and where; nothing is made yet. */
  const heights = await drawnWhole(page, '[data-testid="from-list"]', () => dropFile(page, '[data-list-drop]', 'plan.md', PLAN))
  expect(heights.length, `the window's heights: ${heights.join(', ')}`).toBe(1)
  const dialog = page.getByTestId('from-list')
  await expect(dialog).toContainText('Make 3 tasks?')
  await expect(dialog.locator('[data-from-list-sum]')).toHaveText(
    `3 tasks and 2 subtasks, in ${s.first.name}. Ticked items go in ${s.done.name}.`,
  )
  await expect(dialog.locator('[data-from-list-item="task"]')).toHaveText(['Write the brief', 'Build the page', 'Ship it'])
  await expect(dialog.locator('[data-from-list-item="part"]')).toHaveText(['Header', 'Footer'])
  await expect(dialog.locator('[data-from-list-item][data-done]')).toHaveCount(2)
  await expect(page.getByTestId('from-list-make')).toHaveText('Make 3 tasks')
  expect(await tasksOf(page, s.id)).toHaveLength(0)

  /* Cancel makes nothing. */
  await page.getByTestId('from-list-cancel').click()
  await expect(dialog).toHaveCount(0)
  expect(await tasksOf(page, s.id)).toHaveLength(0)

  /* Asked again and answered: three tasks, two parts, the ticked ones done. */
  await dropFile(page, '[data-list-drop]', 'plan.md', PLAN)
  await page.getByTestId('from-list-make').click()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('[data-task]').filter({ hasText: 'Ship it' })).toHaveCount(1, { timeout: 15_000 })
  const rows = await tasksOf(page, s.id)
  const by = (title: string) => rows.find((r) => r.title === title)!
  expect(rows.map((r) => r.title).sort()).toEqual(['Build the page', 'Footer', 'Header', 'Ship it', 'Write the brief'])
  expect(by('Write the brief').list_id).toBe(s.done.id)
  expect(by('Build the page').list_id).toBe(s.first.id)
  expect(by('Header').parent_id).toBe(by('Build the page').id)
  expect(by('Footer').parent_id).toBe(by('Build the page').id)
  expect(by('Footer').list_id).toBe(s.done.id)
  expect(by('Ship it').parent_id).toBeNull()

  /* Something that is not a list is not taken. */
  await dropFile(page, '[data-list-drop]', 'photo.png', 'not a list')
  await page.waitForTimeout(300)
  await expect(dialog).toHaveCount(0)

  /* A list longer than a press should start says so, and offers no way to start it. */
  await dropFile(page, '[data-list-drop]', 'long.txt', Array.from({ length: 101 }, (_, i) => `Line ${i + 1}`).join('\n'))
  await expect(dialog.locator('[data-from-list-sum]')).toHaveText('This list has 101 items. Up to 100 can be made at once.')
  await expect(page.getByTestId('from-list-make')).toBeDisabled()
  await page.getByTestId('from-list-cancel').click()
})

test('several lines pasted into a new task’s title are asked about: pasted as one, or made a task each', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await login(page)
  const s = await stage(page, Date.now())
  await page.goto(`/${s.ws}/${s.slug}/tasks`)
  await page.getByTestId('create-new-task').first().click()
  const title = page.getByTestId('new-title')
  await expect(title).toBeFocused({ timeout: 15_000 })

  /* One line pastes as it always did. */
  await paste(page, 'Just one title')
  await expect(page.getByTestId('from-list')).toHaveCount(0)

  /* Several are a list, and asked about. Paste as one puts them in the title, the old way. */
  await title.fill('')
  await paste(page, 'Call the printer\nBook the room\n')
  await expect(page.getByTestId('from-list')).toContainText('Make 2 tasks?')
  await page.getByTestId('from-list-as-one').click()
  await expect(title).toHaveValue('Call the printer Book the room')

  /* Made a task each, on the project's tasks, and the window that was writing one is gone. */
  await title.fill('')
  await title.focus()
  await paste(page, '- Call the printer\n- Book the room\n  - Ask for the big one')
  await expect(page.getByTestId('from-list')).toContainText('2 tasks and 1 subtask')
  await page.getByTestId('from-list-make').click()
  await expect(page.getByTestId('from-list')).toHaveCount(0, { timeout: 15_000 })
  await expect(title).toHaveCount(0)
  await expect
    .poll(async () => (await tasksOf(page, s.id)).map((r) => r.title).sort(), { timeout: 15_000 })
    .toEqual(['Ask for the big one', 'Book the room', 'Call the printer'])
  await expect(page).toHaveURL(new RegExp(`/${s.slug}/tasks`))
})
