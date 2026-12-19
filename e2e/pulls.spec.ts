import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { test, expect, type Page } from '@playwright/test'
import { add, drawnWhole, login, openProject } from './helpers.js'

/*
 * A pull request's state on a task, the way GitHub draws it,
 * The tinted logo and a grey tail of
 * words said nothing anybody could read at a glance; each row is GitHub's
 * glyph for the state in GitHub's colour, the state as a word in a pill, and
 * the checks as a mark of their own.
 *
 * Nothing talks to GitHub here: the rows the webhook would have written are
 * written straight in, as the tables' owner, and taken out again after.
 */
const require = createRequire(new URL('../server/package.json', import.meta.url))
const postgres = require('postgres') as typeof import('postgres').default

/* Pictures for the task, light and dark, when asked for: `SHOTS_DIR=…`. */
const shot = async (page: Page, name: string) => {
  if (!process.env.SHOTS_DIR) return
  const pulls = page.getByTestId('task-pulls')
  await pulls.screenshot({ path: `${process.env.SHOTS_DIR}/${name}-light.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await pulls.screenshot({ path: `${process.env.SHOTS_DIR}/${name}-dark.png` })
  await page.emulateMedia({ colorScheme: 'light' })
}

const PULLS = [
  {
    number: 41,
    title: 'Sign-in errors say what went wrong',
    state: 'open',
    draft: false,
    review: 'approved',
    checks: 'success',
    closes: true,
  },
  {
    number: 38,
    title: 'Move the session check into one place',
    state: 'merged',
    draft: false,
    review: 'approved',
    checks: 'success',
    closes: false,
  },
  {
    number: 35,
    title: 'Try a second cookie for the refresh token',
    state: 'closed',
    draft: false,
    review: null,
    checks: 'failure',
    closes: false,
  },
  {
    number: 44,
    title: 'Remember the last workspace on this device',
    state: 'open',
    draft: true,
    review: null,
    checks: 'pending',
    closes: false,
  },
] as const

test('each pull request on a task shows its state as GitHub does: glyph, colour, a word in a pill, and its checks', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  const title = `Pulls ${Date.now()}`
  await add(page, 'new-task', title)

  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  const made: { install?: string; link?: string; pulls: string[] } = { pulls: [] }
  try {
    const [task] = await sql<{ id: string; workspace_id: string; project_id: string; author_id: string }[]>`
      select id, workspace_id, project_id, author_id from task where title = ${title} and deleted_at is null`
    expect(task).toBeTruthy()
    const t = task!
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
    for (const [i, p] of PULLS.entries()) {
      const id = randomUUID()
      made.pulls.push(id)
      await sql`
        insert into github_pull (id, workspace_id, project_id, link_id, number, title, url, author_login, state, draft, review, checks, updated_at)
        values (${id}, ${t.workspace_id}, ${t.project_id}, ${link}, ${made.link ? p.number : 10_000 + Math.floor(Math.random() * 80_000)}, ${p.title},
                ${`https://github.com/studio/website/pull/${p.number}`}, 'yuri', ${p.state}, ${p.draft}, ${p.review}, ${p.checks},
                now() - ${`${i} minutes`}::interval)`
      await sql`
        insert into github_pull_task (workspace_id, project_id, pull_id, task_id, closes)
        values (${t.workspace_id}, ${t.project_id}, ${id}, ${t.id}, ${p.closes})`
    }

    await page.locator('[data-open-task]').filter({ hasText: title }).click()
    await expect(page.getByTestId('task-title')).toHaveValue(title, { timeout: 15_000 })
    await page.reload()
    const section = page.getByTestId('task-pulls')
    await expect(section).toBeVisible({ timeout: 15_000 })
    const rows = section.locator('a[data-pull]')
    await expect(rows).toHaveCount(4)

    const row = (n: number) => rows.nth(n)
    // Open, approved, checks passing, and it closes the task.
    await expect(row(0).locator('[data-pull-state]')).toHaveText('Open')
    await expect(row(0).locator('[data-pull-state]')).toHaveAttribute('data-pull-state', 'open')
    await expect(row(0)).toContainText('Approved')
    await expect(row(0).getByRole('img', { name: 'Checks passed' })).toBeVisible()
    await expect(row(0)).toContainText('Closes it')
    // Merged and closed: the reviewers and the checks are over, so not said.
    await expect(row(1).locator('[data-pull-state]')).toHaveText('Merged')
    await expect(row(1)).not.toContainText('Approved')
    await expect(row(1).locator('[data-checks]')).toHaveCount(0)
    await expect(row(2).locator('[data-pull-state]')).toHaveText('Closed')
    await expect(row(2).locator('[data-checks]')).toHaveCount(0)
    // A draft is a draft before it is open, and its checks are running.
    await expect(row(3).locator('[data-pull-state]')).toHaveText('Draft')
    await expect(row(3).getByRole('img', { name: 'Checks running' })).toBeVisible()

    // Each opens on GitHub, every row is one height, and nothing is wider than the row.
    await expect(row(0)).toHaveAttribute('href', 'https://github.com/studio/website/pull/41')
    for (let i = 0; i < 4; i++) {
      const box = (await row(i).boundingBox())!
      expect(box.height).toBe(48)
      const over = await row(i).evaluate((a) => {
        const edge = a.getBoundingClientRect().right
        return [...a.querySelectorAll('*')].some((el) => el.getBoundingClientRect().right > edge + 0.5)
      })
      expect(over).toBe(false)
      // The pill is never shortened.
      const pill = row(i).locator('[data-pull-state]')
      expect(await pill.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await shot(page, 'pulls-desktop')

    // On a phone the title gives way, the pill does not, and "Closes it" goes.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(rows).toHaveCount(4)
    await expect(row(0).getByText('Closes it')).toBeHidden()
    await expect(row(0).locator('[data-pull-state]')).toHaveText('Open')
    for (let i = 0; i < 4; i++) {
      const over = await row(i).evaluate((a) => {
        const edge = a.getBoundingClientRect().right
        return [...a.querySelectorAll('*')].some((el) => el.getBoundingClientRect().right > edge + 0.5)
      })
      expect(over).toBe(false)
      const pill = row(i).locator('[data-pull-state]')
      expect(await pill.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await shot(page, 'pulls-phone')
  } finally {
    if (made.pulls.length) await sql`delete from github_pull where id in ${sql(made.pulls)}`
    if (made.link) await sql`delete from github_link where id = ${made.link}`
    if (made.install) await sql`delete from github_install where id = ${made.install}`
    await sql.end()
  }
})

/*
 * Approve & merge. The row says how
 * big a pull request is and whether it conflicts, who merged it, and offers
 * the merge only while it can be had; the window opens whole and says what
 * stops it. Nothing here merges: no GitHub answers in a browser test, so the
 * window's read is refused (no linked GitHub, or GitHub not reached) and
 * its Merge stays off.
 */
test('a pull request says its size and conflicts, offers Approve & merge when it can, and its window opens whole', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  const title = `Merge ${Date.now()}`
  await add(page, 'new-task', title)

  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  const made: { install?: string; link?: string; pulls: string[] } = { pulls: [] }
  try {
    const [task] = await sql<{ id: string; workspace_id: string; project_id: string; author_id: string }[]>`
      select id, workspace_id, project_id, author_id from task where title = ${title} and deleted_at is null`
    const t = task!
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
    const rows = [
      { title: 'Ready to go in', state: 'open', mergeable: true, merged_login: null, label: 'studio:tuf-1-ready', fork: false },
      { title: 'Fights with main', state: 'open', mergeable: false, merged_login: null, label: null, fork: false },
      { title: 'Went in on GitHub', state: 'merged', mergeable: null, merged_login: 'yuri', label: null, fork: false },
      /* A stranger's fork naming the task: whose it is, and never offered. */
      { title: 'From a fork', state: 'open', mergeable: true, merged_login: null, label: 'stranger:tuf-12-fix', fork: true },
    ]
    const numbers: number[] = []
    for (const [i, p] of rows.entries()) {
      const id = randomUUID()
      const n = 20_000 + Math.floor(Math.random() * 70_000)
      numbers.push(n)
      made.pulls.push(id)
      await sql`
        insert into github_pull (id, workspace_id, project_id, link_id, number, title, url, author_login, head_ref, head_sha,
                                 state, draft, checks, base_ref, additions, deletions, changed_files, mergeable, merged_login,
                                 head_label, from_fork, updated_at)
        values (${id}, ${t.workspace_id}, ${t.project_id}, ${link}, ${n}, ${p.title}, ${`https://github.com/studio/website/pull/${n}`},
                'yuri', 'tuf-1-ready', ${'a'.repeat(40)}, ${p.state}, false, 'success', 'main', 120, 14, 6, ${p.mergeable},
                ${p.merged_login}, ${p.label}, ${p.fork}, now() - ${`${i} minutes`}::interval)`
      await sql`
        insert into github_pull_task (workspace_id, project_id, pull_id, task_id, closes)
        values (${t.workspace_id}, ${t.project_id}, ${id}, ${t.id}, false)`
    }

    await page.locator('[data-open-task]').filter({ hasText: title }).click()
    await expect(page.getByTestId('task-title')).toHaveValue(title, { timeout: 15_000 })
    await page.reload()
    const section = page.getByTestId('task-pulls')
    await expect(section).toBeVisible({ timeout: 15_000 })
    const row = (n: number) => section.locator(`a[data-pull="${n}"]`)
    await expect(row(numbers[0]!)).toContainText('+120')
    await expect(row(numbers[0]!)).toContainText('−14')
    await expect(row(numbers[0]!)).toContainText('6 files')
    await expect(row(numbers[1]!)).toContainText('Conflicts')
    await expect(row(numbers[2]!)).toContainText('Merged by @yuri')
    await expect(row(numbers[0]!).locator('[data-whose]')).toHaveText('@yuri · studio:tuf-1-ready')
    await expect(row(numbers[3]!).locator('[data-whose]')).toHaveText('@yuri · stranger:tuf-12-fix')
    // Offered once: not on the one that conflicts, the merged one, nor the fork's.
    const button = section.getByTestId('approve-merge')
    await expect(button).toHaveCount(1)
    for (const n of numbers) expect((await row(n).boundingBox())!.height).toBe(48)

    const heights = await drawnWhole(page, '[data-testid="merge-dialog"]', () => button.click())
    expect(heights.length, `the window changed height: ${heights.join(' → ')}`).toBe(1)
    const dialog = page.getByTestId('merge-dialog')
    await expect(dialog).toContainText('Ready to go in')
    // GitHub is not there to say yes: the window says why, and Merge stays off.
    await expect(page.getByTestId('merge-refusal')).not.toBeEmpty()
    await expect(page.getByTestId('merge-go')).toBeDisabled()
    await shot(page, 'pulls-merge')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  } finally {
    if (made.pulls.length) await sql`delete from github_pull where id in ${sql(made.pulls)}`
    if (made.link) await sql`delete from github_link where id = ${made.link}`
    if (made.install) await sql`delete from github_install where id = ${made.install}`
    await sql.end()
  }
})

/*
 * After the merge. A merged pull
 * request's row says where GitHub reported it deployed: an amber dot while
 * it deploys, GitHub's tick deployed with a link to the environment, a red
 * cross failed with a link to its log. The rows the deploy events would
 * have written are written straight in, as above.
 */
test('a merged pull request says where it was deployed, or that the deploy failed, each opening its own address', async ({ page }) => {
  await login(page)
  await openProject(page, 'Website')
  const title = `Deploys ${Date.now()}`
  await add(page, 'new-task', title)

  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  const made: { install?: string; link?: string; pulls: string[]; deploys: string[] } = { pulls: [], deploys: [] }
  try {
    const [task] = await sql<{ id: string; workspace_id: string; project_id: string; author_id: string }[]>`
      select id, workspace_id, project_id, author_id from task where title = ${title} and deleted_at is null`
    const t = task!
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
    const rows = [
      { title: 'Sign-in errors say what went wrong', state: 'deployed', url: 'https://website.example.com/' },
      { title: 'Move the session check into one place', state: 'failed', url: 'https://railway.app/project/logs/1' },
      { title: 'Remember the last workspace', state: 'deploying', url: null },
    ] as const
    const numbers: number[] = []
    for (const [i, p] of rows.entries()) {
      const id = randomUUID()
      const n = 20_000 + Math.floor(Math.random() * 70_000)
      const merge = randomUUID().replace(/-/g, '').padEnd(40, '0').slice(0, 40)
      numbers.push(n)
      made.pulls.push(id)
      await sql`
        insert into github_pull (id, workspace_id, project_id, link_id, number, title, url, author_login, head_ref, head_sha,
                                 state, draft, checks, base_ref, merged_login, merged_at, merge_sha, updated_at)
        values (${id}, ${t.workspace_id}, ${t.project_id}, ${link}, ${n}, ${p.title}, ${`https://github.com/studio/website/pull/${n}`},
                'yuri', 'tuf-1', ${'a'.repeat(40)}, 'merged', false, 'success', 'main', 'yuri', now(), ${merge},
                now() - ${`${i} minutes`}::interval)`
      await sql`
        insert into github_pull_task (workspace_id, project_id, pull_id, task_id, closes)
        values (${t.workspace_id}, ${t.project_id}, ${id}, ${t.id}, false)`
      const d = randomUUID()
      made.deploys.push(d)
      await sql`
        insert into github_deploy (id, workspace_id, project_id, link_id, deployment_id, sha, environment, state, url, status_id)
        values (${d}, ${t.workspace_id}, ${t.project_id}, ${link}, ${1_000_000 + Math.floor(Math.random() * 1e9)}, ${merge},
                'production', ${p.state}, ${p.url}, 1)`
      await sql`
        insert into github_deploy_pull (workspace_id, project_id, deploy_id, pull_id)
        values (${t.workspace_id}, ${t.project_id}, ${d}, ${id})`
    }

    await page.locator('[data-open-task]').filter({ hasText: title }).click()
    await expect(page.getByTestId('task-title')).toHaveValue(title, { timeout: 15_000 })
    await page.reload()
    const section = page.getByTestId('task-pulls')
    await expect(section).toBeVisible({ timeout: 15_000 })
    const rowOf = (n: number) => section.locator(`a[data-pull="${n}"]`).locator('xpath=..')
    const deployed = rowOf(numbers[0]!).locator('[data-deploy]')
    await expect(deployed).toHaveText('Deployed to production', { useInnerText: true })
    await expect(deployed).toHaveAttribute('data-deploy', 'deployed')
    await expect(deployed).toHaveAttribute('href', 'https://website.example.com/')
    // The tooltip says where the link goes before it is pressed.
    await expect(deployed).toHaveAttribute('title', 'Deployed to production — website.example.com')
    const failed = rowOf(numbers[1]!).locator('[data-deploy]')
    await expect(failed).toHaveText('Deploy to production failed', { useInnerText: true })
    await expect(failed).toHaveAttribute('href', 'https://railway.app/project/logs/1')
    // Deploying, with no address yet: said, and nothing to open.
    const deploying = rowOf(numbers[2]!).locator('[data-deploy]')
    await expect(deploying).toHaveText('Deploying to production', { useInnerText: true })
    expect(await deploying.evaluate((el) => el.tagName)).toBe('SPAN')
    // The rows keep their height, and the merge is still said.
    for (const n of numbers) {
      expect((await section.locator(`a[data-pull="${n}"]`).boundingBox())!.height).toBe(48)
      await expect(section.locator(`a[data-pull="${n}"]`)).toContainText('Merged by @yuri')
    }
    await shot(page, 'pulls-deploys')

    // On a phone the word alone, and nothing past the row's edge.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(rowOf(numbers[0]!).locator('[data-deploy]')).toHaveText('Deployed', { useInnerText: true })
    for (const n of numbers) {
      const over = await rowOf(n).evaluate((row) => {
        const edge = row.getBoundingClientRect().right
        return [...row.querySelectorAll('*')].some((el) => el.getBoundingClientRect().right > edge + 0.5)
      })
      expect(over).toBe(false)
    }
  } finally {
    if (made.deploys.length) await sql`delete from github_deploy where id in ${sql(made.deploys)}`
    if (made.pulls.length) await sql`delete from github_pull where id in ${sql(made.pulls)}`
    if (made.link) await sql`delete from github_link where id = ${made.link}`
    if (made.install) await sql`delete from github_install where id = ${made.install}`
    await sql.end()
  }
})
