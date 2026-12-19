import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { SETTLE } from '../src/notify.js'
import { releaseSettled } from '../src/settle.js'
import { withActor } from '../src/db.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

/*
 * An agent wakes when its task is written, not on the first word,
 * A person's
 * giving waits until the task has gone a while without a change, and never
 * past a most; the worker wakes it then, as that person. The tests set the
 * wait to a second and move a held wake's time back rather than wait on a
 * clock.
 */

const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })

beforeEach(() => {
  SETTLE.quiet = 60
  SETTLE.most = 180
})
after(async () => {
  SETTLE.quiet = 0
  await owner.end()
  await closeRealtime()
  await closeDb()
})

async function send(method: string, path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}
const HOOK = 'https://93.184.215.14/tuff'
const wakes = async (agent: string, task: string) => [
  ...(await owner<{ event: string; chain: string | null }[]>`
    select d.event, d.payload->>'chain' as chain
    from webhook_delivery d join webhook w on w.id = d.webhook_id
    where w.agent_id = ${agent} and d.payload->>'object_id' = ${task} order by d.created_at, d.id`),
]
const held = async (task: string) => [
  ...(await owner<
    { agent_id: string; due_at: Date; until_at: Date }[]
  >`select agent_id, due_at, until_at from agent_wake_wait where task_id = ${task}`),
]
/* Its minute up, without waiting a minute. */
const quietNow = (task: string) => owner`update agent_wake_wait set due_at = now() - interval '1 second' where task_id = ${task}`
const doc = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })

async function setUp(name: string) {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, name)
  const made = await send('POST', '/api/agents', boss.token, { name: 'Writer', project_ids: [project], reach: 'webhook', url: HOOK })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  return { boss, project, agent: { id: made.body.agent_id as string, token: made.body.token as string } }
}

test('a task a person makes with an agent on it wakes the agent only once it is quiet: no wake, no note and not in its tasks until then, and the task says when', async () => {
  const { boss, project, agent } = await setUp('Settle')
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Fix the', assignee_ids: [agent.id] })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  const task = t.body.id as string

  assert.deepEqual(await wakes(agent.id, task), [])
  const [note] = await owner`select 1 from notification where actor_id = ${agent.id} and object_id = ${task}`
  assert.equal(note, undefined, 'nothing in its inbox')
  const mine = (await send('GET', '/api/my/tasks', agent.token)).body.tasks as { id: string }[]
  assert.ok(!mine.some((x) => x.id === task), 'left out of its tasks')
  const read = (await send('GET', `/api/tasks/${task}`, boss.token)).body
  const waking = read.waking as { agent_id: string; at: string }[]
  assert.equal(waking.length, 1)
  assert.equal(waking[0]!.agent_id, agent.id)

  // Not yet: the worker lets nothing go before its time.
  await releaseSettled()
  assert.deepEqual(await wakes(agent.id, task), [])

  // Its time up: woken as the person who gave it, at 0.
  await quietNow(task)
  assert.ok((await releaseSettled()) >= 1)
  assert.deepEqual(
    (await wakes(agent.id, task)).map((w) => [w.event, w.chain]),
    [['agent.assigned', '0']],
  )
  assert.deepEqual(await held(task), [])
  assert.deepEqual((await send('GET', `/api/tasks/${task}`, boss.token)).body.waking, [])
  assert.ok(((await send('GET', '/api/my/tasks', agent.token)).body.tasks as { id: string }[]).some((x) => x.id === task))
  // And once: a second pass finds nothing.
  await releaseSettled()
  assert.equal((await wakes(agent.id, task)).length, 1)
})

test('every change to its words starts the wait again, inside the most; giving a task written long ago wakes at once', async () => {
  const { boss, project, agent } = await setUp('Settling')
  SETTLE.quiet = 30
  SETTLE.most = 40
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Draft', assignee_ids: [agent.id] })
  const task = t.body.id as string
  const [first] = await held(task)
  assert.ok(first)
  await owner`update agent_wake_wait set due_at = now() + interval '5 seconds' where task_id = ${task}`
  assert.equal(
    (await send('PATCH', `/api/tasks/${task}`, boss.token, { body: doc('What is wrong, and how to know it is fixed') })).status,
    200,
  )
  const [pushed] = await held(task)
  assert.ok(pushed!.due_at.getTime() > Date.now() + 20_000, 'a change starts the wait again')
  assert.ok(pushed!.due_at.getTime() <= pushed!.until_at.getTime(), 'never past the most')
  // A subtask made under it too.
  await owner`update agent_wake_wait set due_at = now() + interval '5 seconds' where task_id = ${task}`
  assert.equal((await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'A step', parent_id: task })).status, 201)
  assert.ok((await held(task))[0]!.due_at.getTime() > Date.now() + 20_000)
  // A label is no change to its words.
  await owner`update agent_wake_wait set due_at = now() + interval '5 seconds' where task_id = ${task}`
  assert.equal((await send('PATCH', `/api/tasks/${task}`, boss.token, { priority: 'high' })).status, 200)
  assert.ok((await held(task))[0]!.due_at.getTime() < Date.now() + 10_000)

  // Written long ago — quiet a second here — and given now: at once.
  SETTLE.quiet = 1
  const old = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Old and whole' })
  const oldId = old.body.id as string
  await new Promise((r) => setTimeout(r, 1_100))
  const given = await send('PATCH', `/api/tasks/${oldId}`, boss.token, { assignee_ids: [agent.id] })
  assert.equal(given.status, 200)
  assert.deepEqual(given.body.waking, [])
  assert.equal((await wakes(agent.id, oldId)).length, 1)
})

test('what does not wait: a mention in a comment, a task an agent makes, and what the wait ends with — taken off, stopped, finished', async () => {
  const { boss, project, agent } = await setUp('NoWait')

  // A comment is sent whole: its mention wakes at once.
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Look at this' })
  const task = t.body.id as string
  const said = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: agent.id, label: 'Writer' } },
          { type: 'text', text: ' please' },
        ],
      },
    ],
  }
  assert.equal((await send('POST', `/api/tasks/${task}/comments`, boss.token, { body: said })).status, 201)
  assert.equal((await wakes(agent.id, task)).length, 1)

  // A task an agent makes and gives in one request is whole too.
  const helper = await send('POST', '/api/agents', boss.token, { name: 'Helper', project_ids: [project], reach: 'webhook', url: HOOK })
  const made = await send('POST', `/api/projects/${project}/tasks`, helper.body.token as string, {
    title: 'From an agent',
    assignee_ids: [agent.id],
  })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  assert.equal((await wakes(agent.id, made.body.id as string)).length, 1)
  assert.deepEqual(await held(made.body.id as string), [])

  // Taken off while it waits: the wait goes, and nothing wakes.
  const off = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Changed my mind', assignee_ids: [agent.id] })
  const offId = off.body.id as string
  assert.equal((await held(offId)).length, 1)
  assert.equal((await send('PATCH', `/api/tasks/${offId}`, boss.token, { assignee_ids: [] })).status, 200)
  assert.deepEqual(await held(offId), [])

  // Stopped by a person while it waits: the wait goes too.
  const stop = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Hold it', assignee_ids: [agent.id] })
  const stopId = stop.body.id as string
  assert.equal((await send('POST', `/api/agents/${agent.id}/stop`, boss.token, { task_id: stopId })).status, 200)
  assert.deepEqual(await held(stopId), [])
  await releaseSettled()
  assert.equal((await wakes(agent.id, stopId)).filter((w) => w.event === 'agent.assigned').length, 0)

  // Finished before its time: let go, nobody woken.
  const fin = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Done already', assignee_ids: [agent.id] })
  const finId = fin.body.id as string
  assert.equal((await send('PATCH', `/api/tasks/${finId}`, boss.token, { completed: true })).status, 200)
  await quietNow(finId)
  await releaseSettled()
  assert.deepEqual(await held(finId), [])
  assert.equal((await wakes(agent.id, finId)).length, 0)
})

test('who may hold a wake: only a person, as themselves, for an agent of their workspace; and the giver gone from the workspace wakes nobody', async () => {
  const { boss, project, agent } = await setUp('Holding')
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], ['task.create', 'edit.any'])
  const bobT = await bearerFor(bob.actorId, boss.workspaceId)
  assert.equal((await send('PATCH', `/api/agents/${agent.id}`, boss.token, { takes_work_from: 'project' })).status, 200)

  // Bob gives it, then leaves the workspace before its time: nobody is woken.
  const t = await send('POST', `/api/projects/${project}/tasks`, bobT, { title: 'Bob’s', assignee_ids: [agent.id] })
  const task = t.body.id as string
  assert.equal((await held(task)).length, 1)
  assert.ok((await send('DELETE', `/api/people/${bob.actorId}`, boss.token)).status < 300)
  await quietNow(task)
  await releaseSettled()
  assert.equal((await wakes(agent.id, task)).length, 0)
  assert.deepEqual(await held(task), [])

  // Written only by a person, as themselves: not as an agent, nor in another's name.
  const row = (by: string) =>
    withActor(
      by === agent.id ? agent.id : boss.ctx.actorId,
      boss.workspaceId,
      (tx) => tx`
    insert into agent_wake_wait (agent_id, task_id, workspace_id, by_id, reason, quiet_s, due_at, until_at)
    values (${agent.id}, ${task}, ${boss.workspaceId}, ${by}, 'assigned', 60, now(), now())`,
    )
  await assert.rejects(row(agent.id), /row-level security/)
  await assert.rejects(row(bob.actorId), /row-level security/)

  // Another workspace's reader sees no wait on a task of this one.
  const other = await makeOwner()
  const mine = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Mine', assignee_ids: [agent.id] })
  assert.equal((await send('GET', `/api/tasks/${mine.body.id as string}`, other.token)).status, 404)
  const [seen] = await owner<{ n: number }[]>`
    select count(*)::int as n from agent_wake_wait where task_id = ${mine.body.id as string} and workspace_id = ${other.workspaceId}`
  assert.equal(seen!.n, 0)
})

/*
 * The review's second finding (migration 410): a held wake and the same
 * agent woken at once on the same task by anything else woke it twice.
 */
test('woken at once on the same task — by a mention, or a blocker finished — the held wake goes, and the agent is woken once', async () => {
  const { boss, project, agent } = await setUp('Once')
  const said = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: agent.id, label: 'Writer' } },
          { type: 'text', text: ' start with the login' },
        ],
      },
    ],
  }
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Fix the', assignee_ids: [agent.id] })
  const task = t.body.id as string
  assert.equal((await held(task)).length, 1)
  assert.equal((await send('POST', `/api/tasks/${task}/comments`, boss.token, { body: said })).status, 201)
  assert.equal((await wakes(agent.id, task)).length, 1, 'the mention wakes it')
  assert.deepEqual(await held(task), [], 'and the held wake goes with it')
  await quietNow(task)
  await releaseSettled()
  assert.equal((await wakes(agent.id, task)).length, 1, 'once')

  // Its blocker finished by a person while the wake is held: once too.
  const waits = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'After that', assignee_ids: [agent.id] })
  const waitsId = waits.body.id as string
  const blocker = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'That' })
  assert.ok((await send('POST', `/api/tasks/${waitsId}/blocked-by`, boss.token, { task_id: blocker.body.id })).status < 300)
  assert.equal((await held(waitsId)).length, 1)
  assert.equal((await send('PATCH', `/api/tasks/${blocker.body.id as string}`, boss.token, { completed: true })).status, 200)
  assert.equal((await wakes(agent.id, waitsId)).length, 1)
  assert.deepEqual(await held(waitsId), [])
  await quietNow(waitsId)
  await releaseSettled()
  assert.equal((await wakes(agent.id, waitsId)).length, 1)
})

test('a wake tried five times is given up out loud: taken away, nobody woken, and the worker’s log names the task and the agent', async () => {
  const { boss, project, agent } = await setUp('GivenUp')
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Never woken', assignee_ids: [agent.id] })
  const task = t.body.id as string
  await owner`update agent_wake_wait set tries = 5, due_at = now() - interval '1 second' where task_id = ${task}`
  const said: string[] = []
  const was = console.error
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '))
  try {
    await releaseSettled()
  } finally {
    console.error = was
  }
  assert.deepEqual(await held(task), [])
  assert.equal((await wakes(agent.id, task)).length, 0)
  assert.ok(
    said.some((l) => l.includes(task) && l.includes(agent.id) && l.includes('gave up')),
    said.join('\n'),
  )
})
