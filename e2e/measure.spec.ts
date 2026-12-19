import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { test, expect, type Page } from '@playwright/test'
import { add, login, openProject } from './helpers.js'

/*
 * One right edge — `docs/specs/task-screen.md`, "The column is the measure".
 *
 * The words were held to seventy characters on their own while everything
 * else on a task or a document ran on to a column of 800, so a callout, a
 * picture, the GitHub card and the comments stood out past the text. The
 * column is the reading measure now and every block in it takes the whole
 * of it: their right edges are one edge.
 */
const require = createRequire(new URL('../server/package.json', import.meta.url))
const postgres = require('postgres') as typeof import('postgres').default

/* A small PNG; the picture is drawn at the size its node records, which is
   wider than the column, so it is drawn the column's width. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAATklEQVR4nO3PAQ3AIADAMEAO5hCMmbv4k71VsM197viT9XXA2wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmuM1z3AL/zAcRgtCDyAAAAAElFTkSuQmCC',
  'base64',
)

const LONG =
  'A paragraph long enough to run to the end of its line and wrap, so that its box is the width of the column it stands in rather than the width of its words, which is what is being measured here.'
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const body = (picture: string) => ({
  type: 'doc',
  content: [
    para(LONG),
    { type: 'attachment', attrs: { fileId: picture, name: 'wide.png', kind: 'image', pixelWidth: 1600, pixelHeight: 600 } },
    { type: 'callout', attrs: { emoji: '💡', tone: 'grey' }, content: [para('A callout under the picture.')] },
    para(LONG),
  ],
})

async function headers(page: Page) {
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('session')!).access_token as string)
  return { authorization: `Bearer ${token}`, 'x-api-version': '1' }
}

async function website(page: Page, h: Record<string, string>) {
  return page.evaluate(async (hh) => {
    const me = (await (await fetch('/api/me', { headers: hh })).json()) as { workspace: { slug: string } }
    const { projects } = (await (await fetch('/api/projects', { headers: hh })).json()) as {
      projects: { id: string; slug: string; name: string }[]
    }
    const p = projects.find((x) => x.name === 'Website')!
    return { ws: me.workspace.slug, id: p.id, slug: p.slug }
  }, h)
}

async function upload(page: Page, h: Record<string, string>, project: string): Promise<string> {
  const up = await page.request.post(`/api/projects/${project}/uploads`, {
    headers: h,
    multipart: { file: { name: 'wide.png', mimeType: 'image/png', buffer: PNG } },
  })
  expect(up.ok()).toBe(true)
  return ((await up.json()) as { id: string }).id
}

/** The right edge of each thing that has to meet the column's, rounded. */
async function rightEdges(page: Page, body: string, column: string) {
  return page.evaluate(
    ({ body, column }) => {
      const right = (el: Element | null | undefined) => (el ? Math.round(el.getBoundingClientRect().right * 10) / 10 : null)
      const b = document.querySelector(`[data-testid="${body}"]`)
      return {
        column: right(document.querySelector(column)),
        paragraph: right(b?.querySelector('.ProseMirror > p')),
        picture: right(b?.querySelector('[data-attachment-box]')),
        callout: right(b?.querySelector('[data-callout]')),
        github: right(document.querySelector('[data-testid="task-pulls"]')),
        composer: right(document.querySelector('[data-testid="new-comment"]')?.parentElement),
        width: Math.round(document.querySelector(column)?.getBoundingClientRect().width ?? 0),
        left: Math.round(document.querySelector(column)?.getBoundingClientRect().left ?? 0),
      }
    },
    { body, column },
  )
}

function oneEdge(edges: Record<string, number | null>, want: string[]) {
  const at = edges.column!
  for (const k of want) {
    expect(edges[k], `${k} is drawn`).not.toBeNull()
    expect(Math.abs(edges[k]! - at), `${k} ends where the column does`).toBeLessThanOrEqual(1)
  }
}

test('a task and a document stand at the reading measure, with one right edge for words, pictures, callouts, the GitHub card and the comments', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page)
  await openProject(page, 'Website')
  const title = `Measure ${Date.now()}`
  await add(page, 'new-task', title)

  const h = await headers(page)
  const where = await website(page, h)
  const picture = await upload(page, h, where.id)

  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  const made: { install?: string; link?: string; pulls: string[] } = { pulls: [] }
  let taskLeft = 0
  try {
    const [task] = await sql<{ id: string; workspace_id: string; project_id: string; author_id: string; number: number }[]>`
      select id, workspace_id, project_id, author_id, number from task where title = ${title} and deleted_at is null`
    const t = task!
    const said = await page.request.patch(`/api/tasks/${t.id}`, {
      headers: { ...h, 'content-type': 'application/json' },
      data: { body: body(picture) },
    })
    expect(said.ok()).toBe(true)

    /* A pull request on it, so its "On GitHub" card is drawn — written in
       as the webhook would have, and taken out after (as `pulls.spec.ts`). */
    const [had] = await sql<{ id: string }[]>`
      select id from github_install where workspace_id = ${t.workspace_id} and deleted_at is null`
    let install = had?.id
    if (!install) {
      install = randomUUID()
      await sql`
        insert into github_install (id, workspace_id, installation_id, account_login, account_type, installed_by)
        values (${install}, ${t.workspace_id}, ${900_000_000 + Math.floor(Math.random() * 99_999_999)}, 'studio', 'Organization', ${t.author_id})`
      made.install = install
    }
    const [linked] = await sql<{ id: string }[]>`
      select id from github_link where project_id = ${t.project_id} and deleted_at is null`
    let link = linked?.id
    if (!link) {
      link = randomUUID()
      await sql`
        insert into github_link (id, workspace_id, project_id, install_id, repo_id, repo_name, private, linked_by)
        values (${link}, ${t.workspace_id}, ${t.project_id}, ${install}, ${900_000_000 + Math.floor(Math.random() * 99_999_999)},
                'studio/website', true, ${t.author_id})`
      made.link = link
    }
    const pull = randomUUID()
    made.pulls.push(pull)
    await sql`
      insert into github_pull (id, workspace_id, project_id, link_id, number, title, url, author_login, state, draft, review, checks, updated_at)
      values (${pull}, ${t.workspace_id}, ${t.project_id}, ${link}, ${10_000 + Math.floor(Math.random() * 80_000)}, 'Hold the page to one edge',
              'https://github.com/studio/website/pull/1', 'yuri', 'open', false, null, 'success', now())`
    await sql`
      insert into github_pull_task (workspace_id, project_id, pull_id, task_id, closes)
      values (${t.workspace_id}, ${t.project_id}, ${pull}, ${t.id}, true)`

    await page.goto(`/${where.ws}/${where.slug}/tasks/${t.number}`)
    await expect(page.getByTestId('task-title')).toHaveValue(title, { timeout: 15_000 })
    await expect(page.getByTestId('task-pulls')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('task-body').locator('[data-attachment-box]')).toBeVisible()
    await expect(page.getByTestId('task-body').locator('[data-callout]')).toBeVisible()

    const task_ = await rightEdges(page, 'task-body', '[data-task-column]')
    expect(task_.width).toBe(660)
    oneEdge(task_, ['paragraph', 'picture', 'callout', 'github', 'composer'])
    taskLeft = task_.left
  } finally {
    if (made.pulls.length) await sql`delete from github_pull where id in ${sql(made.pulls)}`
    if (made.link) await sql`delete from github_link where id = ${made.link}`
    if (made.install) await sql`delete from github_install where id = ${made.install}`
    await sql.end()
  }

  /* A document: the same column and the same edge. */
  const name = `Measure ${Date.now()}`
  const number = await page.evaluate(
    async ({ hh, project, name, body }) => {
      const { id } = (await (
        await fetch(`/api/projects/${project}/files`, {
          method: 'POST',
          headers: { ...hh, 'content-type': 'application/json' },
          body: JSON.stringify({ name, body }),
        })
      ).json()) as { id: string }
      const { file } = (await (await fetch(`/api/files/${id}`, { headers: hh })).json()) as { file: { number: number } }
      return file.number
    },
    { hh: h, project: where.id, name, body: body(picture) },
  )
  await page.goto(`/${where.ws}/${where.slug}/files/${number}`)
  await expect(page.getByTestId('file-name')).toHaveValue(name, { timeout: 15_000 })
  await expect(page.getByTestId('file-body').locator('[data-attachment-box]')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('file-body').locator('[data-callout]')).toBeVisible()
  await expect(page.getByTestId('new-comment')).toBeVisible()

  const doc = await rightEdges(page, 'file-body', '[data-document]')
  expect(doc.width).toBe(660)
  oneEdge(doc, ['paragraph', 'picture', 'callout', 'composer'])
  /* And it stands where the task's column stood: one column for both. */
  expect(Math.abs(doc.left - taskLeft)).toBeLessThanOrEqual(1)
})
