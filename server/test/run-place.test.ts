import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { withActor } from '../src/db.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

/*
 * A run waiting says its place in line. Queued behind as many runs as its agent may run at once,
 * it was *will start soon* for as long as that took.
 */
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
after(async () => {
  await owner.end()
  await closeRealtime()
  await closeDb()
})
async function send(method: string, path: string, token: string | null, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}
type Run = { id: string; state: string; place?: number | null }
const runOf = async (task: string, token: string) => ((await send('GET', `/api/tasks/${task}/runs`, token)).body.runs as Run[])[0]!

test('a queued run behind a full agent says its place, counted over runs the reader cannot see too; null while there is room', async () => {
  const boss = await makeOwner()
  const seen = await makeProject(boss.ctx, boss.workspaceId, 'PlaceSeen')
  const hidden = await makeProject(boss.ctx, boss.workspaceId, 'PlaceHidden')
  const made = await send('POST', '/api/agents', boss.token, { name: 'Runner', project_ids: [seen, hidden], reach: 'runner' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const agent = made.body.agent_id as string
  await owner`update agent set concurrency = 1 where actor_id = ${agent}`
  const given = async (project: string, title: string) => {
    const r = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title, assignee_ids: [agent] })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body.id as string
  }
  const first = await given(seen, 'First')
  const elsewhere = await given(hidden, 'Elsewhere')
  const third = await given(seen, 'Third')

  // Nothing running yet: room for one, so nobody is in line.
  assert.equal((await runOf(first, boss.token)).place, null)

  // The first is taken: the agent is full, the others wait in order.
  await owner`update agent_run set state = 'running', started_at = now() where agent_id = ${agent} and object_id = ${first}`
  assert.equal((await runOf(first, boss.token)).place, null, 'a running run has no place')
  assert.equal((await runOf(elsewhere, boss.token)).place, 1)
  assert.equal((await runOf(third, boss.token)).place, 2)

  // Somebody on the first project alone still reads 2nd: the run ahead is in the same line.
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [seen], ['task.create'])
  const bobT = await bearerFor(bob.actorId, boss.workspaceId)
  assert.equal((await runOf(third, bobT)).place, 2)
  assert.equal((await send('GET', `/api/tasks/${elsewhere}/runs`, bobT)).status, 404)
  // Asked directly about the run he cannot see, the count says nothing (migration 399).
  const [hiddenRun] = await owner<{ id: string }[]>`select id from agent_run where agent_id = ${agent} and object_id = ${elsewhere}`
  const [asked] = await withActor(
    bob.actorId,
    boss.workspaceId,
    (tx) => tx<{ place: number | null }[]>`select agent_run_place(${hiddenRun!.id}) as place`,
  )
  assert.equal(asked!.place, null)

  // Room for more: nobody waits in line.
  await owner`update agent set concurrency = 8 where actor_id = ${agent}`
  assert.equal((await runOf(third, boss.token)).place, null)
})
