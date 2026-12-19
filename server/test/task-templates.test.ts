import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeDb, withActor, makeOwner, makeProject, addPerson, bearerFor } from './helpers.js'

after(async () => {
  await closeDb()
})

/**
 * A task kept as a template.
 *
 * What saving copies and leaves, that a template is out of sight wherever
 * a task is read, who may save, see, rename, use and delete one, and that
 * starting from one makes its subtasks.
 */

async function call(method: string, path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> }
}
const post = (path: string, token: string, body: unknown = {}) => call('POST', path, token, body)
const get = (path: string, token: string) => call('GET', path, token)

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

async function scene() {
  const owner = await makeOwner()
  const { ctx, workspaceId, token } = owner
  const project = await makeProject(ctx, workspaceId, 'Website')
  const other = await makeProject(ctx, workspaceId, 'Mobile')
  const todo = await post(`/api/projects/${project}/lists`, token, { name: 'Todo' })
  const doing = await post(`/api/projects/${project}/lists`, token, { name: 'Doing' })
  const label = await post(`/api/projects/${project}/labels`, token, { name: 'Release' })
  const member = await addPerson(ctx, workspaceId, 'member', [project])
  /* On the project, and not given the right to make tasks there. */
  const reader = await addPerson(ctx, workspaceId, 'member', [project], [])
  /* Not on the project at all. */
  const stranger = await addPerson(ctx, workspaceId, 'member', [other])
  return {
    ...owner,
    project,
    other,
    todo: todo.body.id as string,
    doing: doing.body.id as string,
    label: label.body.id as string,
    member: { ...member, token: await bearerFor(member.actorId, workspaceId) },
    reader: { ...reader, token: await bearerFor(reader.actorId, workspaceId) },
    stranger: { ...stranger, token: await bearerFor(stranger.actorId, workspaceId) },
  }
}

/** A task with everything a template leaves behind, and two steps. */
async function release(s: Awaited<ReturnType<typeof scene>>) {
  const made = await post(`/api/projects/${s.project}/tasks`, s.token, {
    title: 'Release 1.4',
    body: doc('Ship it on Thursday.'),
    list_id: s.doing,
    labels: [s.label],
    priority: 'high',
    assignee_ids: [s.member.actorId],
    due_on: '2026-12-20',
    starts_on: '2026-12-14',
  })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const id = made.body.id as string
  const first = await post(`/api/tasks/${id}/steps`, s.token, { title: 'Tag the build' })
  await post(`/api/tasks/${id}/steps`, s.token, { title: 'Write the notes' })
  assert.equal((await call('PATCH', `/api/steps/${first.body.id}`, s.token, { done: true })).status, 200)
  return { id, number: made.body.number as number }
}

test('saving makes a copy of the plan, out of sight; the original stays as it was', async () => {
  const s = await scene()
  const task = await release(s)
  const before = await get(`/api/tasks/${task.id}`, s.token)

  const saved = await post(`/api/tasks/${task.id}/template`, s.member.token)
  assert.equal(saved.status, 201, JSON.stringify(saved.body))
  const t = saved.body
  assert.notEqual(t.id, task.id)
  assert.equal(t.project_id, s.project)
  assert.equal(t.title, 'Release 1.4')
  assert.deepEqual(t.body, doc('Ship it on Thursday.'))
  assert.equal(t.priority, 'high')
  assert.equal(t.list_id, s.doing)
  assert.deepEqual(
    t.labels.map((l: { name: string }) => l.name),
    ['Release'],
  )
  assert.deepEqual(t.subtasks, [{ title: 'Tag the build' }, { title: 'Write the notes' }])
  assert.equal(typeof t.number, 'number', 'it takes a number, as a task does')

  /* The plan only: nobody on it, no dates — in the row itself. */
  const [row] = await withActor(s.ctx.actorId, async (tx) => {
    await tx`select set_config('app.templates', 'on', true)`
    return tx<{ assignee_ids: string[]; due_on: string | null; starts_on: string | null; template_at: string | null }[]>`
      select assignee_ids, due_on, starts_on, template_at from task where id = ${t.id}`
  })
  assert.deepEqual(row?.assignee_ids, [])
  assert.equal(row?.due_on, null)
  assert.equal(row?.starts_on, null)
  assert.ok(row?.template_at)

  /* The original as it was. */
  const after = await get(`/api/tasks/${task.id}`, s.token)
  assert.equal(after.status, 200)
  assert.equal(after.body.task.title, before.body.task.title)
  assert.deepEqual(after.body.task.assignee_ids, before.body.task.assignee_ids)
  assert.equal(after.body.task.due_on, before.body.task.due_on)
  assert.equal(after.body.task.due_on, '2026-12-20')

  /* Named on the way in, when asked. */
  const named = await post(`/api/tasks/${task.id}/template`, s.token, { title: 'Release checklist' })
  assert.equal(named.status, 201)
  assert.equal(named.body.title, 'Release checklist')
})

test('a template is in no list, count, search, address or feed', async () => {
  const s = await scene()
  const task = await release(s)
  const saved = await post(`/api/tasks/${task.id}/template`, s.token, { title: 'Hidden shape zebra' })
  assert.equal(saved.status, 201)
  const t = saved.body

  const tasks = await get(`/api/projects/${s.project}/tasks`, s.token)
  assert.equal(tasks.status, 200)
  const ids = (tasks.body.tasks as { id: string }[]).map((x) => x.id)
  assert.ok(ids.includes(task.id))
  assert.ok(!ids.includes(t.id), 'not in the project’s tasks')
  assert.equal(ids.length, 3, 'the task and its two steps, and no template parts')

  const lists = await get(`/api/projects/${s.project}/lists`, s.token)
  const doing = (lists.body.lists as { id: string; tasks: number }[]).find((l) => l.id === s.doing)
  assert.equal(doing?.tasks, 3, 'the task and its steps, and none of the template')

  assert.equal((await get(`/api/tasks/${t.id}`, s.token)).status, 404, 'not opened at its id')
  assert.equal((await get(`/api/projects/${s.project}/at/${t.number}`, s.token)).status, 404, 'nor at its number')
  assert.equal((await post(`/api/tasks/${t.id}/comments`, s.token, { body: doc('hi') })).status, 404, 'nor commented on')
  assert.equal(
    (await call('PATCH', `/api/tasks/${t.id}`, s.token, { assignee_ids: [s.member.actorId] })).status,
    404,
    'nor given to anybody',
  )

  const found = await get(`/api/search?q=${encodeURIComponent('zebra')}`, s.token)
  assert.equal(found.status, 200)
  assert.equal(found.body.results.length, 0, 'not found by search')

  const feed = await get(`/api/activity?project=${s.project}`, s.token)
  assert.equal(feed.status, 200, JSON.stringify(feed.body))
  const events = feed.body.events as { object_id?: string }[]
  assert.ok(events.length > 0)
  assert.ok(!events.some((e) => e.object_id === t.id), 'saving it says nothing in the feed')

  /* The database holds the plan: nobody can be put on one by any road. */
  await assert.rejects(
    withActor(s.ctx.actorId, async (tx) => {
      await tx`select set_config('app.templates', 'on', true)`
      await tx`update task set assignee_ids = array[${s.member.actorId}]::uuid[] where id = ${t.id}`
    }),
    /task_template_is_a_plan/,
  )
  /* And a task is never turned into one, nor a step put under one unasked. */
  await assert.rejects(
    withActor(s.ctx.actorId, (tx) => tx`update task set template_at = now() where id = ${task.id}`),
    /not made a template/,
  )
  assert.equal((await post(`/api/tasks/${t.id}/steps`, s.token, { title: 'Sneak' })).status, 404)
})

test('who may: making tasks there is saving, seeing, renaming and deleting', async () => {
  const s = await scene()
  const task = await release(s)

  /* Somebody on the project without the right to make tasks. */
  assert.equal((await post(`/api/tasks/${task.id}/template`, s.reader.token)).status, 403)
  /* Somebody not on it does not see the task at all. */
  assert.equal((await post(`/api/tasks/${task.id}/template`, s.stranger.token)).status, 404)

  const saved = await post(`/api/tasks/${task.id}/template`, s.member.token)
  assert.equal(saved.status, 201)
  const t = saved.body

  const listed = await get(`/api/projects/${s.project}/task-templates`, s.member.token)
  assert.equal(listed.status, 200)
  assert.deepEqual(
    (listed.body.templates as { id: string }[]).map((x) => x.id),
    [t.id],
  )
  assert.equal((await get(`/api/projects/${s.project}/task-templates`, s.reader.token)).status, 403)
  assert.equal((await get(`/api/projects/${s.project}/task-templates`, s.stranger.token)).status, 404)

  /* Renamed where it is picked; nobody without the right, nobody outside. */
  assert.equal((await call('PATCH', `/api/task-templates/${t.id}`, s.reader.token, { title: 'Nope' })).status, 403)
  assert.equal((await call('PATCH', `/api/task-templates/${t.id}`, s.stranger.token, { title: 'Nope' })).status, 404)
  assert.equal((await call('PATCH', `/api/task-templates/${task.id}`, s.token, { title: 'Nope' })).status, 404, 'a task is not one')
  const renamed = await call('PATCH', `/api/task-templates/${t.id}`, s.member.token, { title: 'Weekly release' })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.title, 'Weekly release')
  assert.equal((await get(`/api/tasks/${task.id}`, s.token)).body.task.title, 'Release 1.4', 'the original keeps its name')

  /* A step is saved with its task, not alone. */
  const steps = await get(`/api/projects/${s.project}/tasks`, s.token)
  const step = (steps.body.tasks as { id: string; parent_id: string | null }[]).find((x) => x.parent_id === task.id)
  assert.equal((await post(`/api/tasks/${step!.id}/template`, s.token)).status, 400)

  /* Deleted through the delete every task has. */
  assert.equal((await call('DELETE', `/api/tasks/${t.id}`, s.reader.token)).status, 403)
  assert.equal((await call('DELETE', `/api/tasks/${t.id}`, s.stranger.token)).status, 404)
  assert.equal((await call('DELETE', `/api/tasks/${t.id}`, s.member.token)).status, 200)
  const gone = await get(`/api/projects/${s.project}/task-templates`, s.member.token)
  assert.deepEqual(gone.body.templates, [])
  /* Not back through a task's Undo. */
  assert.equal((await post(`/api/tasks/${t.id}/restore`, s.token)).status, 404)
})

test('a task made from a template gets its subtasks; what else it carries is what was sent', async () => {
  const s = await scene()
  const task = await release(s)
  const t = (await post(`/api/tasks/${task.id}/template`, s.token)).body

  const made = await post(`/api/projects/${s.project}/tasks`, s.member.token, {
    title: 'Release 1.5',
    body: t.body,
    list_id: s.todo,
    labels: [s.label],
    priority: 'low',
    template_id: t.id,
  })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const read = await get(`/api/tasks/${made.body.id}`, s.member.token)
  assert.equal(read.body.task.title, 'Release 1.5')
  assert.equal(read.body.task.priority, 'low', 'changed in the window, as sent')
  assert.equal(read.body.task.list_id, s.todo)

  const rows = await get(`/api/projects/${s.project}/tasks`, s.token)
  const parts = (rows.body.tasks as { title: string; parent_id: string | null; completed_at: string | null; list_id: string }[]).filter(
    (x) => x.parent_id === made.body.id,
  )
  assert.deepEqual(
    parts.map((p) => p.title),
    ['Tag the build', 'Write the notes'],
  )
  assert.ok(
    parts.every((p) => p.completed_at === null && p.list_id === s.todo),
    'open, in the task’s list',
  )

  /* A template of another project, or none, is not found. */
  const otherTask = await post(`/api/projects/${s.other}/tasks`, s.token, { title: 'Elsewhere' })
  const otherT = (await post(`/api/tasks/${otherTask.body.id}/template`, s.token)).body
  assert.equal((await post(`/api/projects/${s.project}/tasks`, s.token, { title: 'X', template_id: otherT.id })).status, 404)
  assert.equal(
    (await post(`/api/projects/${s.project}/tasks`, s.token, { title: 'X', template_id: task.id })).status,
    404,
    'a task is not a template',
  )
  /* And the template is still there, to be used again. */
  const still = await get(`/api/projects/${s.project}/task-templates`, s.token)
  assert.equal(still.body.templates.length, 1)
})

test('somebody else’s template is deleted with `task.delete`, and the feed says so without its words', async () => {
  const s = await scene()
  const task = await release(s)
  /* The owner's, and the member's own. A member is given making tasks, not
     deleting other people's. */
  const theirs = (await post(`/api/tasks/${task.id}/template`, s.token)).body
  const mine = (await post(`/api/tasks/${task.id}/template`, s.member.token, { title: 'Mine' })).body

  /* The list says what each may do, so the picker offers only that. */
  const listed = await get(`/api/projects/${s.project}/task-templates`, s.member.token)
  const can = (id: string) => (listed.body.templates as { id: string; can: string[] }[]).find((x) => x.id === id)!.can
  assert.ok(can(mine.id).includes('delete') && can(mine.id).includes('rename'))
  assert.ok(!can(theirs.id).includes('delete'), 'not somebody else’s, without task.delete')

  assert.equal((await call('DELETE', `/api/tasks/${theirs.id}`, s.member.token)).status, 403)
  /* Renaming somebody else's is editing somebody else's task: as the list said. */
  const renamed = await call('PATCH', `/api/task-templates/${theirs.id}`, s.member.token, { title: 'Theirs, renamed' })
  assert.equal(renamed.status, can(theirs.id).includes('rename') ? 200 : 403)
  assert.equal((await call('DELETE', `/api/tasks/${mine.id}`, s.member.token)).status, 200, 'one’s own, always')
  assert.equal((await call('DELETE', `/api/tasks/${theirs.id}`, s.token)).status, 200)

  /* A line each in the project's feed, named as it was, and no body. */
  const feed = await get(`/api/activity?project=${s.project}`, s.token)
  const gone = (feed.body.events as { action: string; object_id: string; object_title: string; meta: Record<string, unknown> }[]).filter(
    (e) => e.action === 'task.delete' && (e.object_id === theirs.id || e.object_id === mine.id),
  )
  assert.equal(gone.length, 2)
  assert.ok(gone.every((e) => e.meta.template === true && !('body' in e.meta)))
  assert.ok(gone.some((e) => e.object_title === 'Mine'))
  assert.ok(!JSON.stringify(gone).includes('Ship it on Thursday'), 'none of its words')
})

test('a template follows its list when the list is deleted, and one whose list is gone still makes a task', async () => {
  const s = await scene()
  const task = await release(s)
  const t = (await post(`/api/tasks/${task.id}/template`, s.token)).body
  assert.equal(t.list_id, s.doing)

  /* Doing goes, its tasks into Todo: the template with them. */
  assert.equal((await call('DELETE', `/api/lists/${s.doing}?into=${s.todo}`, s.token)).status, 200)
  const after = await get(`/api/projects/${s.project}/task-templates`, s.token)
  assert.equal(after.body.templates[0].list_id, s.todo)

  /* A window that still held the old list sends it: the task goes where a
     task goes rather than being refused. */
  const made = await post(`/api/projects/${s.project}/tasks`, s.token, { title: 'Release 1.6', list_id: s.doing, template_id: t.id })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const read = await get(`/api/tasks/${made.body.id}`, s.token)
  assert.notEqual(read.body.task.list_id, s.doing)
  assert.ok(read.body.task.list_id)
})
