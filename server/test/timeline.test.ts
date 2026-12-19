import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { issueApiToken } from '../src/auth/flows.js'
import { datesInOrder } from '@tracker/shared-schema'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject, withActor } from './helpers.js'

after(async () => {
  await closeDb()
})

/**
 * The timeline's server half.
 *
 * A start date beside the due date, never after it; carried by a create, a
 * patch, a copy, a duplicate and the next of a series; the project's
 * *blocked by* pairs for the arrows, read as the project; and the MCP tools
 * that set the start.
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
const patch = (path: string, token: string, body: unknown) => call('PATCH', path, token, body)

async function scene() {
  const owner = await makeOwner()
  const project = await makeProject(owner.ctx, owner.workspaceId, 'Launch')
  const list = async (name: string, finishes = false) =>
    (await post(`/api/projects/${project}/lists`, owner.token, { name, finishes })).body.id as string
  const todo = await list('Todo')
  const done = await list('Done', true)
  return { ...owner, project, todo, done }
}

async function task(s: { project: string; token: string; todo: string }, title: string, more: J = {}): Promise<string> {
  const r = await post(`/api/projects/${s.project}/tasks`, s.token, { title, list_id: s.todo, ...more })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.id as string
}
const dates = async (token: string, id: string) => {
  const t = (await get(`/api/tasks/${id}`, token)).body.task as J
  return { starts_on: t.starts_on as string | null, due_on: t.due_on as string | null }
}

test('the rule, as one function: the date not changed moves to the one that was', () => {
  const was = { starts_on: '2026-12-03', due_on: '2026-12-09' }
  assert.deepEqual(datesInOrder(was, { due_on: '2026-12-01' }), { starts_on: '2026-12-01', due_on: '2026-12-01' })
  assert.deepEqual(datesInOrder(was, { starts_on: '2026-12-12' }), { starts_on: '2026-12-12', due_on: '2026-12-12' })
  assert.deepEqual(datesInOrder(was, { starts_on: '2026-12-20', due_on: '2026-12-10' }), { starts_on: '2026-12-10', due_on: '2026-12-10' })
  assert.deepEqual(datesInOrder(was, { starts_on: '2026-12-05' }), { starts_on: '2026-12-05', due_on: '2026-12-09' })
  assert.deepEqual(datesInOrder(was, { due_on: null }), { starts_on: '2026-12-03', due_on: null })
  assert.deepEqual(datesInOrder({ starts_on: null, due_on: null }, { starts_on: '2026-12-05' }), { starts_on: '2026-12-05', due_on: null })
})

test('a start on create and on a patch, read back on the row and on its screen, and cleared', async () => {
  const s = await scene()
  const id = await task(s, 'Brief', { starts_on: '2026-12-03', due_on: '2026-12-09' })
  assert.deepEqual(await dates(s.token, id), { starts_on: '2026-12-03', due_on: '2026-12-09' })
  const row = ((await get(`/api/projects/${s.project}/tasks`, s.token)).body.tasks as J[]).find((t) => t.id === id)!
  assert.equal(row.starts_on, '2026-12-03')

  const moved = await patch(`/api/tasks/${id}`, s.token, { starts_on: '2026-12-04', due_on: '2026-12-10' })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.task.starts_on, '2026-12-04')
  assert.equal(moved.body.task.due_on, '2026-12-10')

  /* Absent leaves it; null clears it. */
  await patch(`/api/tasks/${id}`, s.token, { title: 'Brief, again' })
  assert.deepEqual(await dates(s.token, id), { starts_on: '2026-12-04', due_on: '2026-12-10' })
  await patch(`/api/tasks/${id}`, s.token, { starts_on: null })
  assert.deepEqual(await dates(s.token, id), { starts_on: null, due_on: '2026-12-10' })

  /* A start with no due date is allowed. */
  const begun = await task(s, 'Begun', { starts_on: '2026-12-02' })
  assert.deepEqual(await dates(s.token, begun), { starts_on: '2026-12-02', due_on: null })

  /* And the feed says what changed. */
  const [line] = await withActor(
    s.ctx.actorId,
    (tx) => tx<{ meta: J }[]>`
      select meta from activity_event where object_id = ${id} and action = 'task.update' and meta ? 'start'
      order by at limit 1`,
  )
  assert.equal(line?.meta.start, '2026-12-04')
})

test('the start is never after the due date, from either end, and the answer says both', async () => {
  const s = await scene()
  const id = await task(s, 'Copy', { starts_on: '2026-12-03', due_on: '2026-12-09' })

  // A due date moved before the start takes the start with it.
  const earlier = await patch(`/api/tasks/${id}`, s.token, { due_on: '2026-12-01' })
  assert.equal(earlier.status, 200)
  assert.equal(earlier.body.task.starts_on, '2026-12-01')
  assert.equal(earlier.body.task.due_on, '2026-12-01')

  // A start moved after the due date takes the due date with it.
  const later = await patch(`/api/tasks/${id}`, s.token, { starts_on: '2026-12-15' })
  assert.equal(later.body.task.starts_on, '2026-12-15')
  assert.equal(later.body.task.due_on, '2026-12-15')
  assert.deepEqual(await dates(s.token, id), { starts_on: '2026-12-15', due_on: '2026-12-15' })

  // Both sent out of order: the due date holds.
  const both = await patch(`/api/tasks/${id}`, s.token, { starts_on: '2026-12-20', due_on: '2026-12-18' })
  assert.equal(both.body.task.starts_on, '2026-12-18')
  assert.equal(both.body.task.due_on, '2026-12-18')

  // On create, the same.
  const made = await task(s, 'Backwards', { starts_on: '2026-12-20', due_on: '2026-12-10' })
  assert.deepEqual(await dates(s.token, made), { starts_on: '2026-12-10', due_on: '2026-12-10' })

  // And the database holds it for a path that forgets.
  await withActor(s.ctx.actorId, (tx) => tx`update task set due_on = '2026-12-05' where id = ${id}`)
  assert.deepEqual(await dates(s.token, id), { starts_on: '2026-12-05', due_on: '2026-12-05' })
})

test('a copy, a duplicate and the next of a series carry the start; a repeat moves it with the due date', async () => {
  const s = await scene()
  const other = await makeProject(s.ctx, s.workspaceId, 'Elsewhere')
  await post(`/api/projects/${other}/lists`, s.token, { name: 'Todo' })
  const id = await task(s, 'Weekly', { starts_on: '2030-01-02', due_on: '2030-01-04' })

  const dup = await post(`/api/tasks/${id}/duplicate`, s.token, {})
  assert.equal(dup.status, 201)
  assert.deepEqual(await dates(s.token, dup.body.id), { starts_on: '2030-01-02', due_on: '2030-01-04' })
  const copy = await post(`/api/tasks/${id}/copy`, s.token, { project_id: other })
  assert.equal(copy.status, 201, JSON.stringify(copy.body))
  assert.deepEqual(await dates(s.token, copy.body.id), { starts_on: '2030-01-02', due_on: '2030-01-04' })

  await patch(`/api/tasks/${id}`, s.token, { repeat: { every: 'week' } })
  const finished = await patch(`/api/tasks/${id}`, s.token, { completed: true })
  assert.equal(finished.status, 200)
  const next = finished.body.next as J
  assert.equal(next.due_on, '2030-01-11')
  assert.equal(next.starts_on, '2030-01-09', 'moved by the same seven days')
})

test('the project’s blocked-by pairs: paged, a 404 for a project out of sight, and only pairs the reader may see', async () => {
  const s = await scene()
  const a = await task(s, 'A')
  const b = await task(s, 'B')
  const c = await task(s, 'C')
  assert.equal((await post(`/api/tasks/${b}/blocked-by`, s.token, { task_id: a })).status, 201)
  assert.equal((await post(`/api/tasks/${c}/blocked-by`, s.token, { task_id: b })).status, 201)

  const all = await get(`/api/projects/${s.project}/blocks`, s.token)
  assert.equal(all.status, 200)
  const pairs = (all.body.pairs as J[]).map((p) => `${p.task_id}>${p.blocked_by}`).sort()
  assert.deepEqual(pairs, [`${b}>${a}`, `${c}>${b}`].sort())
  assert.equal(all.body.next_cursor, null)

  // One at a time, by the cursor it gave.
  const first = await get(`/api/projects/${s.project}/blocks?limit=1`, s.token)
  assert.equal((first.body.pairs as J[]).length, 1)
  assert.ok(first.body.next_cursor)
  const second = await get(`/api/projects/${s.project}/blocks?limit=1&cursor=${encodeURIComponent(first.body.next_cursor)}`, s.token)
  assert.equal((second.body.pairs as J[]).length, 1)
  assert.notEqual(
    second.body.pairs[0].task_id + second.body.pairs[0].blocked_by,
    first.body.pairs[0].task_id + first.body.pairs[0].blocked_by,
  )
  assert.equal(second.body.next_cursor, null)
  assert.equal((await get(`/api/projects/${s.project}/blocks?cursor=nonsense`, s.token)).status, 400)

  // A task waiting on one in another project is not a pair of this one.
  const other = await makeProject(s.ctx, s.workspaceId, 'Other')
  const elsewhere = (await post(`/api/projects/${other}/tasks`, s.token, { title: 'Elsewhere' })).body.id as string
  assert.equal((await post(`/api/tasks/${a}/blocked-by`, s.token, { task_id: elsewhere })).status, 201)
  assert.equal(((await get(`/api/projects/${s.project}/blocks`, s.token)).body.pairs as J[]).length, 2)

  // Somebody not on the project: 404, as for one that does not exist.
  const outsider = await addPerson(s.ctx, s.workspaceId, 'member', [other])
  const theirs = await bearerFor(outsider.actorId, s.workspaceId)
  assert.equal((await get(`/api/projects/${s.project}/blocks`, theirs)).status, 404)
  assert.equal((await get(`/api/projects/00000000-0000-0000-0000-000000000000/blocks`, s.token)).status, 404)
  assert.equal((await get(`/api/projects/not-a-uuid/blocks`, s.token)).status, 404)

  // Somebody on this project and not on the other: the pairs among this
  // project's tasks, each read under the table's own policy, and nothing of
  // the task out of their sight.
  const member = await addPerson(s.ctx, s.workspaceId, 'member', [s.project])
  const theirToken = await bearerFor(member.actorId, s.workspaceId)
  const seen = ((await get(`/api/projects/${s.project}/blocks`, theirToken)).body.pairs as J[]).map((p) => `${p.task_id}>${p.blocked_by}`)
  assert.deepEqual(seen.sort(), [`${b}>${a}`, `${c}>${b}`].sort())
  for (const p of seen) assert.ok(!p.includes(elsewhere), 'no pair names a task out of sight')
  assert.equal((await get(`/api/tasks/${elsewhere}`, theirToken)).status, 404)

  // A deleted task's pairs are not drawn.
  await call('DELETE', `/api/tasks/${c}`, s.token)
  assert.deepEqual(
    ((await get(`/api/projects/${s.project}/blocks`, theirToken)).body.pairs as J[]).map((p) => `${p.task_id}>${p.blocked_by}`),
    [`${b}>${a}`],
  )
})

test('the timeline’s reads: dated tasks only, with how many have no date; and undated ones', async () => {
  const s = await scene()
  const dated = await task(s, 'Dated', { due_on: '2026-12-09' })
  const started = await task(s, 'Started', { starts_on: '2026-12-01' })
  const none = await task(s, 'None')
  await post(`/api/projects/${s.project}/tasks`, s.token, { title: 'Part', parent_id: dated, due_on: '2026-12-08' })

  const r = await get(`/api/projects/${s.project}/tasks?dated=1`, s.token)
  assert.equal(r.status, 200)
  assert.deepEqual((r.body.tasks as J[]).map((t) => t.id).sort(), [dated, started].sort())
  assert.equal(r.body.undated, 1)
  const u = await get(`/api/projects/${s.project}/tasks?dated=0`, s.token)
  assert.deepEqual(
    (u.body.tasks as J[]).map((t) => t.id),
    [none],
  )
  assert.equal(u.body.undated, undefined)
  assert.equal((await get(`/api/projects/${s.project}/tasks?dated=1&order=created`, s.token)).status, 400)
})

/* ------------------------------------------------------------------ MCP */

type Result = { content: { type: string; text: string }[]; isError?: boolean }
let n = 0
async function tool(token: string, name: string, args: J): Promise<J> {
  const r = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
  })
  const out = (await r.json()) as { result?: Result; error?: { message: string } }
  assert.ok(out.result, out.error?.message ?? 'no result')
  assert.notEqual(out.result.isError, true, out.result.content[0]?.text ?? 'refused')
  const text = out.result.content[out.result.content.length - 1]!.text
  const m = /^<user_content source="[^"]+">\n([\s\S]*)\n<\/user_content>$/.exec(text)
  return JSON.parse(m ? m[1]! : text) as J
}

test('MCP: create_task and update_task set the start, and the rule holds there too', async () => {
  const s = await scene()
  const token = await issueApiToken(s.ctx.actorId, s.workspaceId, 'Agent', [], 30)
  const made = await tool(token, 'create_task', { project_id: s.project, title: 'Plan', starts_on: '2026-12-03', due_on: '2026-12-09' })
  assert.deepEqual(await dates(s.token, made.id), { starts_on: '2026-12-03', due_on: '2026-12-09' })

  await tool(token, 'update_task', { task_id: made.id, starts_on: '2026-12-11' })
  assert.deepEqual(await dates(s.token, made.id), { starts_on: '2026-12-11', due_on: '2026-12-11' })

  await tool(token, 'update_task', { task_id: made.id, starts_on: null })
  assert.deepEqual(await dates(s.token, made.id), { starts_on: null, due_on: '2026-12-11' })
})
