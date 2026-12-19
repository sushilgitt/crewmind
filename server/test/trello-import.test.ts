import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { addPerson, closeDb, makeOwner } from './helpers.js'
/* The browser's own reader, loaded as it is: it lives in the web app, and
   the server's program does not compile it. */
type Issue = { origin: string; parentOrigin?: string | null; number?: number; body: string; [k: string]: unknown }
type Plan = {
  team: { id: string; key: string; name: string }
  states: unknown[]
  several: boolean
  reserve?: number
  issues: Issue[]
  left: Record<string, number>
}
type Read = { ok: true; plan: Plan } | { ok: false }
const web = (file: string) => import(new URL(`../../web/src/data/${file}`, import.meta.url).href)
const { readBoard } = (await web('trello.ts')) as { readBoard: (raw: unknown, o?: { archived?: boolean }) => Read }
const { pagesOf } = (await web('importPlan.ts')) as { pagesOf: <T>(items: T[]) => T[][] }

/*
 * A Trello board brought across from its JSON export.
 * The board is read as the browser reads it (`web/src/data/trello.ts`)
 * and sent through the import doors with the owner's own session, as
 * `web/src/data/fileImport.ts` sends it; nothing here asks Trello anything.
 */
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
after(async () => {
  await owner.end()
  await closeDb()
})

const board = () =>
  JSON.parse(readFileSync(new URL('../../e2e/fixtures/trello-board.json', import.meta.url), 'utf8')) as Record<string, unknown>
const ANA = '5a1b2c3d4e5f60718293a4b5'
const FINGER = 'c'.repeat(64)

const post = (path: string, token: string, body: unknown, raw = false) =>
  app.request(`/api${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: raw ? (body as string) : JSON.stringify(body),
  })
const json = async <T>(r: Response | Promise<Response>): Promise<T> => {
  const res = await r
  assert.ok(res.ok, `${res.status} ${res.url}`)
  return (await res.json()) as T
}

/* As the browser sends a plan, a page at a time, asking first what came. */
async function send(token: string, plan: Plan, upTo = Number.POSITIVE_INFINITY) {
  const { project_id } = await json<{ project_id: string }>(
    post('/import/linear/project', token, {
      team: plan.team,
      states: plan.states,
      cycles: [],
      several: plan.several,
      reserve: plan.reserve,
    }),
  )
  const { origins } = await json<{ origins: string[] }>(
    post('/import/linear/have', token, { project_id, numbers: [], origins: plan.issues.map((i) => i.origin) }),
  )
  let written = 0
  for (const page of pagesOf(plan.issues.filter((i) => !origins.includes(i.origin)).slice(0, upTo))) {
    written += (await json<{ written: number }>(post('/import/linear/issues', token, { project_id, issues: page }))).written
  }
  return { project_id, written }
}

async function startTrello(token: string, plan: Plan, people: Record<string, string>) {
  const r = await post('/import/file', token, {
    source: 'trello',
    teams: [{ id: plan.team.id, name: plan.team.name, issues: plan.issues.filter((i) => !i.parentOrigin).length }],
    people,
    options: {},
    fingerprint: FINGER,
  })
  assert.equal(r.status, 202)
  return ((await r.json()) as { id: string }).id
}

test('a board comes across: lists, numbered cards, the people paired, labels, dates, checklists and comments', async () => {
  const me = await makeOwner()
  const ana = await addPerson(me.ctx, me.workspaceId, 'member')
  await owner`update actor set name = 'Ana Ruiz' where id = ${ana.actorId}`
  // Ben has a namesake here; nobody is matched by name, so he stays a name.
  const namesake = await addPerson(me.ctx, me.workspaceId, 'member')
  await owner`update actor set name = 'Ben Okafor' where id = ${namesake.actorId}`

  const read = readBoard(board())
  assert.ok(read.ok)
  const id = await startTrello(me.token, read.plan, { [ANA]: ana.actorId })
  const { project_id, written } = await send(me.token, read.plan)
  assert.equal(written, 5)
  await json(post('/import/linear/report', me.token, { add: read.plan.left }))
  await json(post('/import/linear/end', me.token, {}))

  const [project] = await owner<{ name: string; several_assignees: boolean; imported_from: string; import_id: string }[]>`
    select name, several_assignees, imported_from, import_id from project where id = ${project_id}`
  assert.deepEqual(project, {
    name: 'Spring launch',
    several_assignees: true,
    imported_from: 'trello:6740a1b2c3d4e5f601234567',
    import_id: id,
  })
  const lists = await owner<{ name: string; finishes: boolean }[]>`
    select name, finishes from task_list where project_id = ${project_id} and deleted_at is null order by sort_key`
  assert.deepEqual(
    lists.map((l) => [l.name, l.finishes]),
    [
      ['To Do', false],
      ['Doing', false],
      ['Done', true],
    ],
  )
  const tasks = await owner<
    {
      id: string
      number: number
      title: string
      list: string
      assignee_ids: string[]
      parent_id: string | null
      completed_at: Date | null
      due_on: string | null
      starts_on: string | null
      author_id: string
      body: unknown
    }[]
  >`
    select t.id, t.number, t.title, l.name as list, t.assignee_ids, t.parent_id, t.completed_at, t.due_on::text, t.starts_on::text, t.author_id, t.body
    from task t join task_list l on l.id = t.list_id where t.project_id = ${project_id} order by t.number`
  // Each card keeps the number in its Trello address; the checklist's items come after the board's highest.
  assert.deepEqual(
    tasks.map((t) => [t.number, t.title]),
    [
      [1, 'Write the launch brief'],
      [2, 'Book the venue'],
      [3, 'Pick a date'],
      [4, 'Draft the outline'],
      [5, 'Send it to legal'],
    ],
  )
  const [brief, venue, date, outline, legal] = tasks
  assert.equal(brief!.list, 'Doing')
  assert.equal(brief!.starts_on, '2026-03-02')
  assert.equal(brief!.due_on, '2026-03-06')
  // Ana is paired; Ben is not, and his namesake here is given nothing.
  assert.deepEqual(brief!.assignee_ids, [ana.actorId])
  assert.deepEqual(venue!.assignee_ids, [])
  assert.equal(brief!.author_id, me.ctx.actorId)
  const words = JSON.stringify(brief!.body)
  assert.match(words, /Created in Trello by Ana Ruiz/)
  assert.match(words, /Also assigned in Trello to Ben Okafor/)
  assert.match(JSON.stringify(venue!.body), /Assigned in Trello to Ben Okafor/)
  // Text is data: Trello's own `javascript:` link is its words, a web link is a link.
  assert.doesNotMatch(words, /javascript:/i)
  assert.match(words, /https:\/\/example\.com\/deck/)
  // An uploaded file is named with the card's link.
  assert.match(words, /Attached in Trello: /)
  assert.match(words, /https:\/\/trello\.com\/c\/Wb1Aa1Bb/)
  // A card in a done list is done; a checklist's items are its parts, ticked as they were.
  assert.ok(date!.completed_at)
  assert.equal(outline!.parent_id, brief!.id)
  assert.equal(legal!.parent_id, brief!.id)
  assert.ok(outline!.completed_at)
  assert.equal(legal!.completed_at, null)
  assert.deepEqual(legal!.assignee_ids, [ana.actorId])
  const labels = await owner<{ name: string }[]>`
    select l.name::text from task_label tl join label l on l.id = tl.label_id where tl.task_id = ${brief!.id} order by l.name`
  assert.deepEqual(labels.map((l) => l.name).sort(), ['Urgent', 'green'])
  // Comments are the importer's rows, under Trello's name for their writer, oldest first.
  const comments = await owner<{ said_as: string; author_id: string; origin: string }[]>`
    select said_as, author_id, origin::text from comment where object_id = ${brief!.id} order by created_at`
  assert.deepEqual(
    comments.map((c) => [c.said_as, c.author_id, c.origin]),
    [
      ['Ana Ruiz', me.ctx.actorId, 'import'],
      ['Ben Okafor', me.ctx.actorId, 'import'],
    ],
  )
  const [row] = await owner<{ state: string; report: Record<string, number> }[]>`select state, report from linear_import where id = ${id}`
  assert.equal(row!.state, 'done')
  assert.deepEqual(row!.report, { projects: 1, several: 1, tasks: 5, comments: 2, named: 2, files_withheld: 1 })
})

test('a stopped page goes on without bringing anything twice', async () => {
  const me = await makeOwner()
  const read = readBoard(board(), { archived: true })
  assert.ok(read.ok)
  await startTrello(me.token, read.plan, {})
  // Two cards, then the tab is closed.
  const first = await send(me.token, read.plan, 2)
  assert.equal(first.written, 2)
  // The same file, chosen again: what came is asked, the rest comes.
  const again = await send(me.token, read.plan)
  assert.equal(again.project_id, first.project_id)
  assert.equal(again.written, read.plan.issues.length - 2)
  const [{ n, distinct } = { n: 0, distinct: -1 }] = await owner<{ n: number; distinct: number }[]>`
    select count(*)::int as n, count(distinct number)::int as distinct from task where project_id = ${first.project_id}`
  assert.equal(n, read.plan.issues.length)
  assert.equal(distinct, n)
  // Archived cards in a done list of their own.
  const away = await owner<{ title: string }[]>`
    select t.title from task t join task_list l on l.id = t.list_id where t.project_id = ${first.project_id} and l.name = 'Archived' and l.finishes order by t.number`
  assert.deepEqual(
    away.map((t) => t.title),
    ['Put away in Trello', 'An old idea'],
  )
})

test('a page out of shape is refused whole, and a forged one does no more than the owner could by hand', async () => {
  const me = await makeOwner()
  const read = readBoard(board())
  assert.ok(read.ok)
  await startTrello(me.token, read.plan, {})
  const { project_id } = await send(me.token, read.plan, 0)
  // Not JSON, not the shape, too many on a page, too large to read.
  assert.equal((await post('/import/linear/issues', me.token, '{"project_id":', true)).status, 400)
  assert.equal((await post('/import/linear/issues', me.token, { project_id, issues: [{ title: 'x' }] })).status, 400)
  const one = read.plan.issues[1]!
  assert.equal(
    (
      await post('/import/linear/issues', me.token, {
        project_id,
        issues: Array.from({ length: 101 }, (_, i) => ({ ...one, origin: `o${i}` })),
      })
    ).status,
    400,
  )
  assert.equal(
    (await post('/import/linear/issues', me.token, { project_id, issues: [{ ...one, body: 'x'.repeat(6_000_000) }] })).status,
    413,
  )
  // A pairing smuggled in a page names nobody: only the import's own Who's who does.
  const stranger = await makeOwner()
  await json(
    post('/import/linear/issues', me.token, {
      project_id,
      issues: [{ ...one, origin: 'forged', number: 77, assignee: { key: stranger.ctx.actorId, name: 'Stranger', email: null } }],
    }),
  )
  const [forged] = await owner<{ assignee_ids: string[] }[]>`select assignee_ids from task where project_id = ${project_id} and number = 77`
  assert.deepEqual(forged!.assignee_ids, [])
  // Another member's session writes nothing, nor into a project the import did not make.
  const someone = await addPerson(me.ctx, me.workspaceId, 'member')
  const { bearerFor } = await import('./helpers.js')
  assert.equal(
    (await post('/import/linear/issues', await bearerFor(someone.actorId, me.workspaceId), { project_id, issues: [one] })).status,
    403,
  )
})
