import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject, withActor } from './helpers.js'

after(async () => {
  await closeDb()
})

/**
 * The calendar's server half.
 *
 * A project's tasks read by the days they are on (`?from=&to=`), and My
 * tasks the same way: a task is on every day from its start to its due
 * date, one with a date at one end only on that day; parts and undated
 * tasks are not on any. In the order the days run, cursor paged, and read
 * as the reader under row-level security.
 */

type J = Record<string, any>
async function call(method: string, path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as J }
}
const post = (path: string, token: string, body: unknown = {}) => call('POST', path, token, body)
const get = (path: string, token: string) => call('GET', path, token)

async function scene() {
  const owner = await makeOwner()
  const project = await makeProject(owner.ctx, owner.workspaceId, 'Launch')
  const todo = (await post(`/api/projects/${project}/lists`, owner.token, { name: 'Todo' })).body.id as string
  return { ...owner, project, todo }
}

async function task(s: { project: string; token: string }, title: string, more: J = {}): Promise<string> {
  const r = await post(`/api/projects/${s.project}/tasks`, s.token, { title, ...more })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.id as string
}

/** Every page of a range read, by the cursor each gives. */
async function every(path: string, token: string, limit: number): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const r = await get(`${path}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, token)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    ids.push(...(r.body.tasks as J[]).map((t) => t.id as string))
    cursor = r.body.next_cursor as string | null
    pages++
  } while (cursor && pages < 50)
  return { ids, pages }
}

test('a range: every task on one of its days, in the order the days run, and nothing else', async () => {
  const s = await scene()
  const due = await task(s, 'Due in it', { due_on: '2026-12-10' })
  const started = await task(s, 'Starts in it', { starts_on: '2026-12-03' })
  const across = await task(s, 'Runs into it', { starts_on: '2026-11-25', due_on: '2026-12-02' })
  const through = await task(s, 'Runs through it', { starts_on: '2026-11-20', due_on: '2027-01-20' })
  const out = await task(s, 'Runs out of it', { starts_on: '2026-12-30', due_on: '2027-01-04' })
  await task(s, 'Before it', { starts_on: '2026-11-01', due_on: '2026-11-29' })
  await task(s, 'After it', { due_on: '2027-01-01' })
  await task(s, 'No date')
  /* A part is drawn under its task, not on the days. */
  await post(`/api/projects/${s.project}/tasks`, s.token, { title: 'Part', parent_id: due, due_on: '2026-12-11' })

  const r = await get(`/api/projects/${s.project}/tasks?from=2026-12-01&to=2026-12-31`, s.token)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  /* By the first day each is on: the start, or the due date when there is none. */
  assert.deepEqual(
    (r.body.tasks as J[]).map((t) => t.id),
    [through, across, started, due, out],
  )
  assert.equal(r.body.next_cursor, null)
  /* The rows the list draws, dates and all. */
  const row = (r.body.tasks as J[]).find((t) => t.id === across)!
  assert.equal(row.starts_on, '2026-11-25')
  assert.equal(row.due_on, '2026-12-02')

  /* A day of its own: what is on it. */
  const one = await get(`/api/projects/${s.project}/tasks?from=2026-12-02&to=2026-12-02`, s.token)
  assert.deepEqual((one.body.tasks as J[]).map((t) => t.id).sort(), [through, across].sort())
})

test('a range is paged by its cursor, each row once, and a wrong question is refused', async () => {
  const s = await scene()
  const made: string[] = []
  /* Several on one day, so a page ends inside it: the id breaks the tie. */
  for (let i = 0; i < 7; i++) made.push(await task(s, `Task ${i}`, { due_on: i < 4 ? '2026-12-05' : `2026-12-0${i + 2}` }))
  const { ids, pages } = await every(`/api/projects/${s.project}/tasks?from=2026-12-01&to=2026-12-31`, s.token, 2)
  assert.equal(pages, 4)
  assert.equal(new Set(ids).size, 7)
  assert.deepEqual([...ids].sort(), [...made].sort())

  const ask = (q: string) => get(`/api/projects/${s.project}/tasks?${q}`, s.token).then((r) => r.status)
  assert.equal(await ask('from=2026-12-31&to=2026-12-01'), 400)
  assert.equal(await ask('from=2026-12-01'), 400)
  assert.equal(await ask('from=2026-02-30&to=2026-03-02'), 400)
  assert.equal(await ask('from=2026-01-01&to=2026-12-31'), 400)
  assert.equal(await ask('from=2026-12-01&to=2026-12-31&cursor=nonsense'), 400)
  assert.equal(await ask('from=2026-12-01&to=2026-12-31&order=created'), 400)
  assert.equal(await ask('from=2026-12-01&to=2026-12-31&dated=1'), 400)
  assert.equal(await ask('from=2026-12-01&to=2026-12-31&by=list'), 400)
})

test('a range is read as the reader: nothing of a project out of their sight', async () => {
  const s = await scene()
  const mine = await task(s, 'On the project', { due_on: '2026-12-05' })
  const other = await makeProject(s.ctx, s.workspaceId, 'Elsewhere')
  const theirs = (await post(`/api/projects/${other}/tasks`, s.token, { title: 'Elsewhere', due_on: '2026-12-05' })).body.id as string

  /* On this project: its task, and nothing of the other's. */
  const member = await addPerson(s.ctx, s.workspaceId, 'member', [s.project])
  const token = await bearerFor(member.actorId, s.workspaceId)
  const seen = await get(`/api/projects/${s.project}/tasks?from=2026-12-01&to=2026-12-31`, token)
  assert.deepEqual(
    (seen.body.tasks as J[]).map((t) => t.id),
    [mine],
  )
  /* The other project, asked for by its id: nothing. */
  const asked = await get(`/api/projects/${other}/tasks?from=2026-12-01&to=2026-12-31`, token)
  assert.deepEqual(asked.body.tasks, [])

  /* Somebody on neither: nothing of either. */
  const outsider = await addPerson(s.ctx, s.workspaceId, 'member', [])
  const out = await bearerFor(outsider.actorId, s.workspaceId)
  assert.deepEqual((await get(`/api/projects/${s.project}/tasks?from=2026-12-01&to=2026-12-31`, out)).body.tasks, [])

  /* My tasks, by days: what is on me and in sight. A task in the project
     out of their sight, given to them behind the product's back, is not. */
  const given = await post(`/api/projects/${s.project}/tasks`, s.token, {
    title: 'Given',
    starts_on: '2026-12-02',
    due_on: '2026-12-04',
    assignee_ids: [member.actorId],
  })
  assert.equal(given.status, 201, JSON.stringify(given.body))
  await withActor(s.ctx.actorId, (tx) => tx`update task set assignee_ids = array[${member.actorId}]::uuid[] where id = ${theirs}`)
  const my = await get('/api/my/tasks?from=2026-12-01&to=2026-12-31', token)
  assert.equal(my.status, 200, JSON.stringify(my.body))
  assert.deepEqual(
    (my.body.tasks as J[]).map((t) => t.id),
    [given.body.id],
  )
  assert.equal(my.body.tasks[0].starts_on, '2026-12-02')
  assert.equal(my.body.next_cursor, null)
  /* And nothing is on the owner, who can see both. */
  const owners = await get('/api/my/tasks?from=2026-12-01&to=2026-12-31', s.token)
  assert.deepEqual(owners.body.tasks, [])
})

test('My tasks by days: each tab, paged, and refused for what you touched', async () => {
  const s = await scene()
  const made: string[] = []
  for (let i = 0; i < 5; i++) made.push(await task(s, `Mine ${i}`, { due_on: `2026-12-0${i + 1}`, assignee_ids: [s.ctx.actorId] }))
  await task(s, 'Not on me', { due_on: '2026-12-03' })
  await task(s, 'Mine, no date', { assignee_ids: [s.ctx.actorId] })
  const { ids, pages } = await every('/api/my/tasks?tab=assigned&from=2026-12-01&to=2026-12-31', s.token, 2)
  assert.equal(pages, 3)
  assert.deepEqual(ids, made)

  /* Created: all seven were made by the owner, and six of them have a day. */
  const created = await get('/api/my/tasks?tab=created&from=2026-12-01&to=2026-12-31', s.token)
  assert.equal((created.body.tasks as J[]).length, 6)

  const ask = (q: string) => get(`/api/my/tasks?${q}`, s.token).then((r) => r.status)
  assert.equal(await ask('tab=activity&from=2026-12-01&to=2026-12-31'), 400)
  assert.equal(await ask('from=2026-12-01'), 400)
  assert.equal(await ask('from=2026-12-01&to=2027-06-01'), 400)
  /* Without a range it is the list it always was, with each row's start. */
  const plain = await get('/api/my/tasks', s.token)
  assert.equal(plain.status, 200)
  assert.equal(plain.body.next_cursor, undefined)
  assert.ok('starts_on' in (plain.body.tasks as J[])[0]!)
})
