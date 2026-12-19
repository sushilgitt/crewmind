import { test, expect, type Page, type Locator } from '@playwright/test'
import { login, drawnWhole, make, viewAnswers } from './helpers.js'

/**
 * The board by labels. The board's Columns
 * choice has a third answer, Labels, kept as the grouping (`?group=label`):
 * No labels first, then a column per label of the project in the labels'
 * own order, used or not. A task with two labels is in both columns, and
 * each of its cards carries the other label as a chip. Carried from one
 * label's column to another's, a card loses the one and gains the other;
 * to No labels, it only loses the one. ⌘Z takes a drop back. The + in a
 * label's column makes a task with that label. `LABEL_BOARD_SHOTS` names a folder
 * to keep pictures in.
 */
const SHOTS = process.env.LABEL_BOARD_SHOTS

type Staged = {
  ws: string
  slug: string
  labels: Record<'bug' | 'feature' | 'improvement', string>
  tasks: Record<'bug' | 'both' | 'loose' | 'finished', { id: string; title: string }>
}

/** A project of its own — it starts with Bug, Feature and Improvement — and four tasks between them. */
async function stage(page: Page, n: number): Promise<Staged> {
  const ws = new URL(page.url()).pathname.split('/')[1]!
  const made = await page.evaluate(async (n) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const h = { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1', 'content-type': 'application/json' }
    const p = (await (
      await fetch('/api/projects', { method: 'POST', headers: h, body: JSON.stringify({ name: `By label ${n}` }) })
    ).json()) as { id: string; slug: string }
    const { labels } = (await (await fetch(`/api/projects/${p.id}/labels`, { headers: h })).json()) as {
      labels: { id: string; name: string }[]
    }
    const named = (name: string) => labels.find((l) => l.name === name)!.id
    const bug = named('Bug')
    const feature = named('Feature')
    const improvement = named('Improvement')
    const { lists } = (await (await fetch(`/api/projects/${p.id}/lists`, { headers: h })).json()) as {
      lists: { id: string; finishes: boolean }[]
    }
    const make = async (title: string, ids: string[]) => {
      const t = await fetch(`/api/projects/${p.id}/tasks`, { method: 'POST', headers: h, body: JSON.stringify({ title, labels: ids }) })
      const { id } = (await t.json()) as { id: string }
      return { id, title }
    }
    const finished = await make(`Old crash ${n}`, [bug])
    await fetch(`/api/tasks/${finished.id}`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ list_id: lists.find((l) => l.finishes)!.id }),
    })
    const bugOnly = await make(`Fix the crash ${n}`, [bug])
    const both = await make(`Faster export ${n}`, [bug, feature])
    const loose = await make(`Tidy the readme ${n}`, [])
    return { slug: p.slug, labels: { bug, feature, improvement }, tasks: { bug: bugOnly, both, loose, finished } }
  }, n)
  return { ws, ...made }
}

/** The labels the server says a task carries, by id. */
async function labelsOf(page: Page, id: string): Promise<string[]> {
  return page.evaluate(async (id) => {
    const s = JSON.parse(localStorage.getItem('session') ?? '{}') as { access_token?: string }
    const r = await fetch(`/api/tasks/${id}`, { headers: { authorization: `Bearer ${s.access_token}`, 'x-api-version': '1' } })
    const { task } = (await r.json()) as { task: { labels?: { id: string }[] } }
    return (task.labels ?? []).map((l) => l.id).sort()
  }, id)
}

/** Carry a card by the pointer and let it go over a column. */
async function carry(page: Page, card: Locator, column: Locator) {
  const from = (await card.boundingBox())!
  const onto = (await column.boundingBox())!
  await page.mouse.move(from.x + 40, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(from.x + 56, from.y + 26, { steps: 4 })
  await page.mouse.move(onto.x + onto.width / 2, onto.y + 160, { steps: 20 })
  await page.mouse.up()
}

test('on a desk, the board’s Columns choice draws a column per label, and its drag and its + change and give labels', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 })
  await login(page)
  const s = await stage(page, Date.now())
  const { bug, feature, improvement } = s.labels

  await page.goto(`/${s.ws}/${s.slug}/tasks?view=board`)
  await expect(page.locator('[data-card]').filter({ hasText: s.tasks.bug.title })).toBeVisible({ timeout: 15_000 })

  /* The third answer under Columns. */
  await viewAnswers(page, true)
  await expect(page.getByTestId('view-columns').locator('option[value="label"]')).toHaveText('Labels')
  await expect(page.getByTestId('shows-labels')).toBeVisible()

  /* Drawn whole: a card appears at its height and keeps it. */
  const column = (key: string) => page.locator(`[data-label-column="${key}"]`)
  const cards = (key: string) => column(key).locator('[data-card]')
  const titles = (key: string) => column(key).locator('[data-card] [data-open-task]').allTextContents()
  const heights = await drawnWhole(page, `[data-label-column="${bug}"] [data-card]`, () =>
    page
      .getByTestId('view-columns')
      .selectOption('label')
      .then(() => {}),
  )
  expect(heights.length, `a card's heights: ${heights.join(', ')}`).toBe(1)
  await expect(page).toHaveURL(/[?&]group=label/)
  await expect(page.getByTestId('view-columns')).toHaveValue('label')
  /* The column is the label the Labels switch would hide: not offered here. The face is. */
  await expect(page.getByTestId('shows-labels')).toHaveCount(0)
  await expect(page.getByTestId('shows-who')).toBeVisible()
  await viewAnswers(page, false)

  /* No labels first, then every label in its order — the empty one too. */
  const keys = await page.locator('[data-label-column]').evaluateAll((els) => els.map((e) => e.getAttribute('data-label-column')))
  expect(keys).toEqual(['~', bug, feature, improvement])
  await expect(column('~').locator('[data-label-name]')).toHaveText('No labels')
  await expect(column(bug).locator('[data-label-name]')).toHaveText('Bug')
  await expect(cards(improvement)).toHaveCount(0)

  /* The task with two labels in both columns; the finished one counted, not drawn. */
  await expect.poll(() => titles(bug)).toEqual([s.tasks.both.title, s.tasks.bug.title])
  await expect.poll(() => titles(feature)).toEqual([s.tasks.both.title])
  await expect.poll(() => titles('~')).toEqual([s.tasks.loose.title])
  await expect(column(bug).locator('[data-count]')).toHaveText('2')
  await expect(column(bug).locator('[data-person-done]')).toHaveText('1 done')

  /* Each card says the other label, never the column's own; a status ring before the title. */
  const bothInBug = cards(bug).filter({ hasText: s.tasks.both.title })
  await expect(bothInBug.locator('[data-label]')).toHaveCount(1)
  await expect(bothInBug.locator('[data-label]')).toHaveText('Feature')
  await expect(cards(feature).filter({ hasText: s.tasks.both.title }).locator('[data-label]')).toHaveText('Bug')
  await expect(cards(bug).filter({ hasText: s.tasks.bug.title }).locator('[data-label]')).toHaveCount(0)
  await expect(bothInBug.locator('[data-card-status]')).toHaveCount(1)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/board-labels.png` })

  /* From Bug to Feature: Bug off, Feature on. */
  await carry(page, cards(bug).filter({ hasText: s.tasks.bug.title }), column(feature))
  await expect(cards(feature).filter({ hasText: s.tasks.bug.title })).toHaveCount(1, { timeout: 10_000 })
  await expect(cards(bug).filter({ hasText: s.tasks.bug.title })).toHaveCount(0)
  await expect.poll(() => labelsOf(page, s.tasks.bug.id), { timeout: 10_000 }).toEqual([feature])

  /* From No labels to Improvement: Improvement on. */
  await carry(page, cards('~').filter({ hasText: s.tasks.loose.title }), column(improvement))
  await expect(cards(improvement).filter({ hasText: s.tasks.loose.title })).toHaveCount(1, { timeout: 10_000 })
  await expect.poll(() => labelsOf(page, s.tasks.loose.id), { timeout: 10_000 }).toEqual([improvement])

  /* The two-label task, from Feature to No labels: only Feature off — it stays under Bug. */
  await carry(page, cards(feature).filter({ hasText: s.tasks.both.title }), column('~'))
  await expect(cards(feature).filter({ hasText: s.tasks.both.title })).toHaveCount(0, { timeout: 10_000 })
  await expect(cards(bug).filter({ hasText: s.tasks.both.title })).toHaveCount(1)
  await expect.poll(() => labelsOf(page, s.tasks.both.id), { timeout: 10_000 }).toEqual([bug])

  /* ⌘Z takes the drop back: Feature on again. */
  await page.waitForLoadState('networkidle')
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => labelsOf(page, s.tasks.both.id), { timeout: 10_000 }).toEqual([bug, feature].sort())
  await expect(cards(feature).filter({ hasText: s.tasks.both.title })).toHaveCount(1)

  /* After a reload, the server's labels. */
  await page.waitForLoadState('networkidle')
  await page.reload()
  await expect.poll(() => titles(feature), { timeout: 15_000 }).toEqual(expect.arrayContaining([s.tasks.both.title, s.tasks.bug.title]))
  await expect.poll(() => titles(improvement)).toEqual([s.tasks.loose.title])
  await expect(cards('~')).toHaveCount(0)

  /* The + in Improvement's column makes a task with Improvement. */
  const made = `Made as an improvement ${Date.now()}`
  await make(page, page.getByTestId(`add-for-${improvement}`), made)
  await expect(page).toHaveURL(/[?&]group=label/)
  await expect(cards(improvement).filter({ hasText: made })).toHaveCount(1, { timeout: 15_000 })

  /* Switched to the list, it is grouped by label — one answer to "grouped by what". */
  await page.getByTestId('view-list-mode').click()
  await expect(page).toHaveURL(/[?&]group=label/)
  await expect(page).not.toHaveURL(/[?&]view=board/)
})

test('on a phone, Columns is not offered and a board grouped by label draws its lists', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page)
  const s = await stage(page, Date.now())
  await page.goto(`/${s.ws}/${s.slug}/tasks?view=board&group=label`)
  await expect(page.locator('[data-card]').filter({ hasText: s.tasks.bug.title }).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-label-column]')).toHaveCount(0)
  await expect(page).toHaveURL(/[?&]group=label/)
})
