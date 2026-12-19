import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject, severalOn } from './helpers.js'

/*
 * An agent starts by itself when its task is unblocked,
 * The last open
 * blocker finished, each agent on the blocked task is given it again, as
 * whoever finished it: a person's is 0, an agent's a hand-off; never from
 * somebody it takes no work from, never past a person's Stop, never by
 * somebody who cannot read the task.
 */

const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })

after(async () => {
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
  ...(await owner<{ event: string; chain: string | null; what: string | null }[]>`
    select d.event, d.payload->>'chain' as chain, d.payload->>'what' as what
    from webhook_delivery d join webhook w on w.id = d.webhook_id
    where w.agent_id = ${agent} and d.payload->>'object_id' = ${task} order by d.created_at, d.id`),
]
const notes = async (actor: string, task: string) => [
  ...(await owner<{ reason: string; kind: string | null }[]>`
    select reason::text, kind from notification where actor_id = ${actor} and object_id = ${task} order by created_at`),
]

async function setUp(name: string) {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, name)
  await severalOn(project)
  const made = await send('POST', '/api/agents', boss.token, { name: 'Tester', project_ids: [project], reach: 'webhook', url: HOOK })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const agent = { id: made.body.agent_id as string, token: made.body.token as string }
  const task = async (title: string, assignees: string[] = [], where = project, token = boss.token) => {
    const r = await send('POST', `/api/projects/${where}/tasks`, token, { title, assignee_ids: assignees })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body.id as string
  }
  const block = async (waits: string, on: string) =>
    assert.ok((await send('POST', `/api/tasks/${waits}/blocked-by`, boss.token, { task_id: on })).status < 300)
  return { boss, project, agent, task, block }
}

test('a person finishing the last blocker gives the agent its task again, at 0, with the line; the first of two wakes nothing; the person on it hears as before', async () => {
  const { boss, project, agent, task, block } = await setUp('Unblock')
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], ['task.create', 'edit.any'])
  const waits = await task('Write the tests', [agent.id, bob.actorId])
  const first = await task('Build the export')
  const second = await task('Agree the format')
  await block(waits, first)
  await block(waits, second)
  const before = (await wakes(agent.id, waits)).length

  assert.equal((await send('PATCH', `/api/tasks/${first}`, boss.token, { completed: true })).status, 200)
  assert.equal((await wakes(agent.id, waits)).length, before, 'one still open: not yet')

  assert.equal((await send('PATCH', `/api/tasks/${second}`, boss.token, { completed: true })).status, 200)
  const got = (await wakes(agent.id, waits)).slice(before)
  assert.equal(got.length, 1)
  assert.equal(got[0]!.event, 'agent.assigned')
  assert.equal(got[0]!.chain, '0')
  assert.match(got[0]!.what ?? '', /is done — you can start/)
  // The agent hears the wake, not a second note beside it; the person the note.
  assert.deepEqual((await notes(agent.id, waits)).map((n) => [n.reason, n.kind]).slice(-1), [['assigned', 'unblocked']])
  assert.ok((await notes(bob.actorId, waits)).some((n) => n.reason === 'unblocked'))

  // Finished and reopened and finished again: news again.
  assert.equal((await send('PATCH', `/api/tasks/${second}`, boss.token, { completed: false })).status, 200)
  assert.equal((await send('PATCH', `/api/tasks/${second}`, boss.token, { completed: true })).status, 200)
  assert.equal((await wakes(agent.id, waits)).length, before + 2)
})

test('an agent finishing the blocker hands off, counted: one more on its chain, and the agent that finished it is not woken by its own act', async () => {
  const { boss, project, agent, task, block } = await setUp('AgentUnblocks')
  const coder = await send('POST', '/api/agents', boss.token, { name: 'Coder', project_ids: [project], reach: 'webhook', url: HOOK })
  const coderId = coder.body.agent_id as string
  const coderT = coder.body.token as string
  const blocker = await task('Build it', [coderId])
  const waits = await task('Test it', [agent.id, coderId])
  await block(waits, blocker)
  const mine = (await wakes(coderId, waits)).length

  assert.equal((await send('PATCH', `/api/tasks/${blocker}`, coderT, { completed: true })).status, 200)
  const got = await wakes(agent.id, waits)
  assert.equal(got.at(-1)!.chain, '1', 'a hand-off from an agent given its work by a person')
  assert.equal((await wakes(coderId, waits)).length, mine, 'not woken by its own act')
})

test('refusals: an agent that takes no work from whoever finished it, a person’s Stop on the task, and somebody who cannot read the task wake nothing', async () => {
  const { boss, project, agent, task, block } = await setUp('Refused')

  // Bob, on the project, is not somebody this agent takes work from.
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], ['task.create', 'edit.any'])
  const bobT = await bearerFor(bob.actorId, boss.workspaceId)
  const waits = await task('Waits on Bob', [agent.id])
  const bobs = await task('Bob’s part', [], project, bobT)
  await block(waits, bobs)
  const before = (await wakes(agent.id, waits)).length
  assert.equal((await send('PATCH', `/api/tasks/${bobs}`, bobT, { completed: true })).status, 200)
  assert.equal((await wakes(agent.id, waits)).length, before)

  // Stopped on the task by a person: finishing another task lets no stop go.
  const stopped = await task('Stopped here', [agent.id])
  const blocker = await task('Its blocker')
  await block(stopped, blocker)
  assert.equal((await send('POST', `/api/agents/${agent.id}/stop`, boss.token, { task_id: stopped })).status, 200)
  const had = (await wakes(agent.id, stopped)).filter((d) => d.event === 'agent.assigned').length
  assert.equal((await send('PATCH', `/api/tasks/${blocker}`, boss.token, { completed: true })).status, 200)
  assert.equal((await wakes(agent.id, stopped)).filter((d) => d.event === 'agent.assigned').length, had)
  const [stop] = await owner`select 1 from agent_stop where agent_id = ${agent.id} and object_id = ${stopped}`
  assert.ok(stop, 'the stop holds')

  // A blocker in another project, finished by somebody who cannot read the
  // task it held up: the agent — one that takes work from anybody — is not woken.
  const elsewhere = await makeProject(boss.ctx, boss.workspaceId, 'Elsewhere')
  const both = await send('POST', '/api/agents', boss.token, {
    name: 'Both',
    project_ids: [project, elsewhere],
    reach: 'webhook',
    url: HOOK,
  })
  assert.equal(both.status, 201, JSON.stringify(both.body))
  const bothId = both.body.agent_id as string
  assert.equal((await send('PATCH', `/api/agents/${bothId}`, boss.token, { takes_work_from: 'project' })).status, 200)
  const carol = await addPerson(boss.ctx, boss.workspaceId, 'member', [elsewhere], ['task.create', 'edit.any'])
  const carolT = await bearerFor(carol.actorId, boss.workspaceId)
  const far = await task('Far blocker', [], elsewhere)
  const near = await task('Near task', [bothId])
  await block(near, far)
  const nearBefore = (await wakes(bothId, near)).length
  assert.equal((await send('PATCH', `/api/tasks/${far}`, carolT, { completed: true })).status, 200)
  assert.equal((await wakes(bothId, near)).length, nearBefore)
  // Finished by somebody who reads both, the same agent is woken.
  const far2 = await task('Far blocker two', [], elsewhere)
  const near2 = await task('Near task two', [bothId])
  await block(near2, far2)
  const near2Before = (await wakes(bothId, near2)).length
  assert.equal((await send('PATCH', `/api/tasks/${far2}`, bobT, { completed: true })).status, 404)
  assert.equal((await send('PATCH', `/api/tasks/${far2}`, boss.token, { completed: true })).status, 200)
  assert.equal((await wakes(bothId, near2)).length, near2Before + 1)
})
