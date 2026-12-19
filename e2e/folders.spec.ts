import { test, expect, type Page } from '@playwright/test'
import { add, drawnWhole, login, openProject, pickType } from './helpers.js'

/**
 * Folders in a project's Files:
 * made from the plus, the first
 * rows of the one list, filled through Move to… or by dragging, opened at
 * their own address with the path at the head, and emptied again.
 */
const SHOTS = process.env.SHOTS_DIR ?? ''
async function openFiles(page: Page) {
  await login(page)
  await openProject(page, 'Website')
  await page.getByTestId('tool-files').click()
  await expect(page.getByTestId('docs-add')).toBeVisible({ timeout: 15_000 })
}

/** The heights or tops an element had, frame by frame, over a second. */
async function tops(page: Page, selector: string): Promise<number[]> {
  return page.evaluate(
    (sel) =>
      new Promise<number[]>((done) => {
        const seen: number[] = []
        const start = performance.now()
        const look = () => {
          const el = document.querySelector(sel)
          if (el) {
            const top = Math.round(el.getBoundingClientRect().top)
            if (seen[seen.length - 1] !== top) seen.push(top)
          }
          if (performance.now() - start < 1000) requestAnimationFrame(look)
          else done(seen)
        }
        requestAnimationFrame(look)
      }),
    selector,
  )
}

async function rowMenu(page: Page, name: string) {
  const row = page.locator('[data-file]').filter({ hasText: name })
  await expect(row.getByTestId('file-row-menu')).toBeVisible({ timeout: 15_000 })
  await row.hover()
  await row.getByTestId('file-row-menu').click()
  return row
}

test('a folder is made, filled through Move to…, opened with its path, and emptied', async ({ page }) => {
  await openFiles(page)
  const folder = `Specs ${Date.now()}`
  const doc = `Brief ${Date.now()}`
  await add(page, 'new-document', doc)

  /* New folder, from the one plus; its window is drawn whole. */
  await page.getByTestId('docs-add').click()
  const naming = await drawnWhole(page, '[data-testid="folder-name"]', () => page.getByTestId('create-new-folder').click())
  expect(naming).toHaveLength(1)
  await page.getByTestId('folder-name-field').fill(folder)
  const made = page.waitForResponse((r) => /\/api\/projects\/[^/]+\/files$/.test(r.url()) && r.request().method() === 'POST')
  await page.getByTestId('folder-name-done').click()
  expect((await made).status()).toBe(201)
  /* A row of the list, above the files. */
  const tile = page.locator('[data-folder]').filter({ hasText: folder })
  await expect(tile).toBeVisible()
  const folderTop = (await tile.boundingBox())!.y
  expect(folderTop).toBeLessThan((await page.locator('[data-file]').filter({ hasText: doc }).boundingBox())!.y)

  /* Into it, from the row's menu: the window is drawn whole and narrows by name. */
  await rowMenu(page, doc)
  const picking = await drawnWhole(page, '[data-testid="move-file"]', () => page.getByTestId('move-file-row').click())
  expect(picking).toHaveLength(1)
  await page.getByTestId('move-find').fill(folder)
  const moved = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await page.getByTestId('move-target').filter({ hasText: folder }).click()
  expect((await moved).status()).toBe(200)
  /* Said, and offered back. */
  await expect(page.locator('[data-undo-toast]')).toContainText(`Moved to ${folder}`)
  /* Gone from the top level; a type lists the whole project, and says
     where it is filed. */
  const listed = page.locator('[data-file]').filter({ hasText: doc })
  await expect(listed).toHaveCount(0)
  await pickType(page, 'docs')
  await expect(listed.locator('[data-file-folder]')).toHaveText(folder)
  await expect(tile).toHaveCount(0)
  await pickType(page, 'all')

  /* Opened: its own address, the path at the head, the document inside —
     and nothing moving under the reader while it settles. */
  await tile.locator('[data-open-folder]').click()
  await expect(page).toHaveURL(/\/files\/folder\/\d+$/)
  const path = page.getByTestId('folder-path')
  await expect(path).toContainText('Files')
  await expect(path.locator('[data-crumb-here]')).toHaveText(folder)
  await expect(page.getByTestId('files-type').locator('[data-type="all"]')).toBeVisible()
  const inside = page.locator('[data-file]').filter({ hasText: doc })
  await expect(inside).toBeVisible()
  expect(await tops(page, '[data-testid="folder-path"]')).toHaveLength(1)
  expect(await tops(page, `[data-file-id]`)).toHaveLength(1)

  /* A reload opens on the same place, drawn from what was held. */
  await page.reload()
  await expect(page.getByTestId('folder-path').locator('[data-crumb-here]')).toHaveText(folder, { timeout: 15_000 })
  await expect(page.locator('[data-file]').filter({ hasText: doc })).toBeVisible()

  /* Out again, to the top level. */
  await rowMenu(page, doc)
  await page.getByTestId('move-file-row').click()
  const out = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await page.locator('[data-testid="move-target"][data-folder-id="top"]').click()
  expect((await out).status()).toBe(200)
  await expect(page.locator('[data-file]').filter({ hasText: doc })).toHaveCount(0)
  await expect(page.getByTestId('folder-empty')).toBeVisible()

  /* The path's first step is Files: the top level, the row back on it. */
  await page.getByTestId('folder-path').locator('[data-crumb="top"]').click()
  await expect(page).toHaveURL(/\/files$/)
  await expect(page.locator('[data-file]').filter({ hasText: doc })).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator('[data-file]').filter({ hasText: doc }).locator('[data-file-folder]')).toHaveCount(0)

  /* Deleted from its row's menu, and taken back with Undo. */
  await tile.hover()
  await tile.getByTestId('folder-menu').click()
  const gone = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'DELETE')
  await page.getByTestId('delete-folder').click()
  expect((await gone).status()).toBe(200)
  await expect(tile).toHaveCount(0)
  await page.getByTestId('undo-delete').click()
  await expect(page.locator('[data-folder]').filter({ hasText: folder })).toBeVisible({ timeout: 15_000 })
})

test('a row dragged onto a folder is moved there, said in a toast, and Undo puts it back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFiles(page)
  const stamp = Date.now()
  const folder = `Brand ${stamp}`
  const doc = `Logo brief ${stamp}`
  await add(page, 'new-document', doc)
  await page.getByTestId('docs-add').click()
  await page.getByTestId('create-new-folder').click()
  await page.getByTestId('folder-name-field').fill(folder)
  await page.getByTestId('folder-name-done').click()
  const target = page.locator('[data-folder]').filter({ hasText: folder })
  await expect(target).toBeVisible({ timeout: 15_000 })
  await expect(target).not.toHaveAttribute('data-folder-id', /^pending:/, { timeout: 15_000 })
  const row = page.locator('[data-file][data-row]').filter({ hasText: doc })

  /* The grip comes up under the pointer: it can be picked up. */
  await row.hover()
  await expect(row.locator('[data-grip]')).toHaveCSS('opacity', '1')

  /* Picked up: every folder is a target, the one under the pointer filled,
     and the card in the hand says where it would go. */
  const from = (await row.boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + 200, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 220, from.y + from.height / 2 - 8, { steps: 4 })
  await page.mouse.move(to.x + 200, to.y + to.height / 2, { steps: 8 })
  /* A browser says dragover again and again while the hand is still; the
     test's drag says it only on a move. */
  await page.waitForTimeout(100)
  await page.mouse.move(to.x + 240, to.y + to.height / 2 + 4, { steps: 3 })
  await expect(target).toHaveAttribute('data-drop', 'over')
  await expect(page.locator('[data-drag-card]')).toContainText(`Move to ${folder}`)
  await expect(row).toHaveAttribute('data-dragging', 'true')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tuf480/drag-over-folder.png` })
  const moved = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await page.mouse.up()
  const answer = await moved
  expect(answer.status()).toBe(200)
  expect(answer.request().postDataJSON()).toEqual({ folder_id: await target.getAttribute('data-folder-id') })

  /* Gone from the top level, the hand empty, and the toast says where. */
  await expect(row).toHaveCount(0)
  await expect(page.locator('[data-drag-card]')).toHaveCount(0)
  const toast = page.locator('[data-undo-toast]')
  await expect(toast).toContainText(`Moved to ${folder}`)

  /* Undo: the move the other way, and the row back where it was. */
  const back = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await toast.getByTestId('undo-delete').click()
  const backAnswer = await back
  expect(backAnswer.status()).toBe(200)
  expect(backAnswer.request().postDataJSON()).toEqual({ folder_id: null })
  await expect(page.locator('[data-file]').filter({ hasText: doc })).toHaveCount(1, { timeout: 15_000 })

  /* Emptied, for the next run. */
  await target.hover()
  await target.getByTestId('folder-menu').click()
  await page.getByTestId('delete-folder').click()
  await expect(target).toHaveCount(0)
})

/** A folder made from the plus, at the top level; its row. */
async function newFolder(page: Page, name: string) {
  await page.getByTestId('docs-add').click()
  await page.getByTestId('create-new-folder').click()
  await page.getByTestId('folder-name-field').fill(name)
  const made = page.waitForResponse((r) => /\/api\/projects\/[^/]+\/files$/.test(r.url()) && r.request().method() === 'POST')
  await page.getByTestId('folder-name-done').click()
  expect((await made).status()).toBe(201)
  const row = page.locator('[data-folder]').filter({ hasText: name })
  await expect(row).toBeVisible()
  /* Under its real id, so its menu and its pin are there. */
  await expect(row).not.toHaveAttribute('data-folder-id', /^pending:/, { timeout: 15_000 })
  return row
}

/** What a colour token computes to in this theme. */
const computed = (page: Page, token: string) =>
  page.evaluate((t) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${t})`
    document.body.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
  }, token)

test('a folder takes a colour from its menu, on its row and its path, and keeps it over a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFiles(page)
  const folder = `Contracts ${Date.now()}`
  const row = await newFolder(page, folder)
  await expect(row.locator('[data-folder-tint]')).toHaveAttribute('data-folder-tint', 'own')

  /* Colour, from the row's menu: the swatches open whole, Default first. */
  await row.hover()
  await row.getByTestId('folder-menu').click()
  const opening = await drawnWhole(page, '[data-testid="folder-colours"]', () => page.getByTestId('colour-folder').click())
  expect(opening).toHaveLength(1)
  const swatches = page.getByTestId('folder-colours')
  await expect(swatches.locator('[data-tint-pick]')).toHaveCount(11)
  await expect(swatches.locator('[data-tint-pick]').first()).toHaveAttribute('data-tint-pick', 'hashed')
  await expect(swatches.locator('[data-tint-pick="hashed"]')).toHaveAttribute('aria-checked', 'true')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/colour-picker.png` })

  /* A press is the change: on the row at once, the panel shut. */
  const saved = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await swatches.locator('[data-tint-pick="5"]').click()
  await expect(row.locator('[data-folder-tint]')).toHaveAttribute('data-folder-tint', '5')
  await expect(swatches).toHaveCount(0)
  const answer = await saved
  expect(answer.status()).toBe(200)
  expect(answer.request().postDataJSON()).toEqual({ mark_tint: 5 })
  /* Drawn in the theme's blue, not the folder's own orange. */
  expect(await row.locator('[data-folder-tint] svg').evaluate((el) => getComputedStyle(el).color)).toBe(await computed(page, '--tint-5'))

  /* After a reload, on the row and on the path inside it. */
  await page.reload()
  const again = page.locator('[data-folder]').filter({ hasText: folder })
  await expect(again.locator('[data-folder-tint]')).toHaveAttribute('data-folder-tint', '5', { timeout: 15_000 })
  await again.locator('[data-open-folder]').click()
  await expect(page).toHaveURL(/\/files\/folder\/\d+$/)
  const here = page.getByTestId('folder-path').locator('[data-crumb-here]')
  await expect(here).toHaveText(folder)
  await expect(here).toHaveAttribute('data-folder-tint', '5')
  await page.reload()
  await expect(page.getByTestId('folder-path').locator('[data-crumb-here]')).toHaveAttribute('data-folder-tint', '5', {
    timeout: 15_000,
  })
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/inside-coloured-folder.png` })

  /* Default gives it its own back; then gone, for the next run. */
  await page.getByTestId('folder-path').locator('[data-crumb="top"]').click()
  const back = page.locator('[data-folder]').filter({ hasText: folder })
  await back.hover()
  await back.getByTestId('folder-menu').click()
  await page.getByTestId('colour-folder').click()
  const reset = page.waitForResponse((r) => /\/api\/files\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH')
  await page.getByTestId('folder-colours').locator('[data-tint-pick="hashed"]').click()
  expect((await reset).request().postDataJSON()).toEqual({ mark_tint: null })
  await expect(back.locator('[data-folder-tint]')).toHaveAttribute('data-folder-tint', 'own')
  await back.hover()
  await back.getByTestId('folder-menu').click()
  await page.getByTestId('delete-folder').click()
  await expect(back).toHaveCount(0)
})

test('a folder pinned moves to the head of the folders, and its pin stays drawn', async ({ page }) => {
  /* Pinned first, then by name;
     the row slides there on a transform. */
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFiles(page)
  const stamp = Date.now()
  const first = await newFolder(page, `Aardvark ${stamp}`)
  const last = await newFolder(page, `Zebra ${stamp}`)
  expect((await first.boundingBox())!.y).toBeLessThan((await last.boundingBox())!.y)

  /* The pin is under the pointer on a computer, and not otherwise. */
  const pin = last.getByTestId('folder-pin')
  await page.mouse.move(0, 0)
  await expect(pin).toHaveCSS('opacity', '0')
  await last.hover()
  const pinned = page.waitForResponse((r) => /\/api\/files\/[^/]+\/pin$/.test(r.url()) && r.request().method() === 'PUT')
  await pin.click()
  /* Moving the moment it is pressed: an animation on transform alone. */
  const moving = await last.evaluate((el) =>
    el
      .getAnimations()
      .filter((a) => !(a instanceof CSSTransition))
      .map((a) => {
        const k = (a.effect as KeyframeEffect).getKeyframes()[0] ?? {}
        return Object.keys(k).filter((p) => !['offset', 'easing', 'composite', 'computedOffset'].includes(p))
      }),
  )
  expect(moving.length).toBeGreaterThan(0)
  expect(moving.flat().every((p) => p === 'transform' || p === 'opacity')).toBe(true)
  const answer = await pinned
  expect(answer.status()).toBe(200)
  expect(answer.request().postDataJSON()).toEqual({ pinned: true })
  /* At the head of the folders, above the one before it by name. */
  await expect.poll(async () => (await last.boundingBox())!.y < (await first.boundingBox())!.y).toBe(true)
  await expect(page.locator('[data-folder]').first()).toContainText(`Zebra ${stamp}`)
  /* Pinned, its pin stands without the pointer, in the accent. */
  await page.mouse.move(0, 0)
  await expect(pin).toHaveAttribute('aria-pressed', 'true')
  await expect(pin).toHaveCSS('opacity', '1')
  expect(await pin.evaluate((el) => getComputedStyle(el).color)).toBe(await computed(page, '--accent'))
  if (SHOTS) {
    await first.hover()
    await first.getByTestId('folder-menu').click()
    await page.getByTestId('colour-folder').click()
    await page.getByTestId('folder-colours').locator('[data-tint-pick="3"]').click()
    await page.mouse.move(0, 0)
    await page.waitForTimeout(400)
    const theme = await page.evaluate(() => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
    await page.screenshot({ path: `${SHOTS}/coloured-and-pinned-${theme}.png` })
  }

  /* After a reload, still first, and drawn still. */
  await page.reload()
  const head = page.locator('[data-folder]').first()
  await expect(head).toContainText(`Zebra ${stamp}`, { timeout: 15_000 })
  expect(await head.evaluate((el) => el.getAnimations().filter((a) => !(a instanceof CSSTransition)).length)).toBe(0)

  /* Let go, and gone, for the next run. */
  const zebra = page.locator('[data-folder]').filter({ hasText: `Zebra ${stamp}` })
  const unpinned = page.waitForResponse((r) => /\/api\/files\/[^/]+\/pin$/.test(r.url()) && r.request().method() === 'PUT')
  await zebra.getByTestId('folder-pin').click()
  expect((await unpinned).request().postDataJSON()).toEqual({ pinned: false })
  for (const name of [`Zebra ${stamp}`, `Aardvark ${stamp}`]) {
    const row = page.locator('[data-folder]').filter({ hasText: name })
    await row.hover()
    await row.getByTestId('folder-menu').click()
    await page.getByTestId('delete-folder').click()
    await expect(row).toHaveCount(0)
  }
})
