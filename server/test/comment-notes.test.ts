import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { RUNNER } from '../src/http/runner.js'
import { closeRealtime } from '../src/realtime.js'
import { addPerson, closeDb, makeOwner, makeProject } from './helpers.js'

/*
 * A comment marked as a note wakes no agent,
 * Not by runner, not by webhook, not through MCP's inbox; and
 * every person who would hear of the comment still does.
 */

RUNNER.wait = 100
RUNNER.poll = 30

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
const naming = (...who: { id: string; label: string }[]) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        ...who.flatMap((w) => [
          { type: 'mention', attrs: w },
          { type: 'text', text: ' ' },
        ]),
        { type: 'text', text: 'for later' },
      ],
    },
  ],
})
const notesTo = async (actor: string, object: string) =>
  (await owner<{ n: number }[]>`select count(*)::int as n from notification where actor_id = ${actor} and object_id = ${object}`)[0]!.n
const runsOf = async (agent: string, object: string) =>
  (await owner<{ n: number }[]>`select count(*)::int as n from agent_run where agent_id = ${agent} and object_id = ${object}`)[0]!.n
const sentTo = async (agent: string, object: string) =>
  (
    await owner<{ n: number }[]>`
      select count(*)::int as n from webhook_delivery d join webhook w on w.id = d.webhook_id
      where w.agent_id = ${agent} and d.payload->>'object_id' = ${object}`
  )[0]!.n

async function setUp() {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, 'Notes')
  const sam = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], ['task.create'])
  const runner = await send('POST', '/api/agents', boss.token, { name: 'Helper', project_ids: [project], reach: 'runner' })
  assert.equal(runner.status, 201, JSON.stringify(runner.body))
  const hooked = await send('POST', '/api/agents', boss.token, {
    name: 'Reviewer',
    project_ids: [project],
    reach: 'webhook',
    url: 'https://93.184.215.14/tuff',
  })
  assert.equal(hooked.status, 201, JSON.stringify(hooked.body))
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Think it over' })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  return {
    boss,
    project,
    sam,
    task: t.body.id as string,
    helper: runner.body.agent_id as string,
    reviewer: hooked.body.agent_id as string,
  }
}

test('a note names agents and a person: the person is told, no agent is', async () => {
  const { boss, sam, task, helper, reviewer } = await setUp()
  const said = await send('POST', `/api/tasks/${task}/comments`, boss.token, {
    body: naming({ id: helper, label: 'Helper' }, { id: reviewer, label: 'Reviewer' }, { id: sam.actorId, label: 'Sam' }),
    note: true,
  })
  assert.equal(said.status, 201, JSON.stringify(said.body))
  assert.equal(await notesTo(helper, task), 0, 'no note for the runner’s agent')
  assert.equal(await runsOf(helper, task), 0, 'so no run')
  assert.equal(await notesTo(reviewer, task), 0, 'nor for the webhook’s')
  assert.equal(await sentTo(reviewer, task), 0, 'so nothing sent')
  assert.equal(await notesTo(sam.actorId, task), 1, 'the person named is told, as of any comment')

  // It says it is a note, to everybody reading it — the agent too.
  const read = await send('GET', `/api/tasks/${task}`, boss.token)
  const c = (read.body.comments as { id: string; note?: boolean }[]).find((x) => x.id === said.body.id)
  assert.equal(c?.note, true)

  // A name added to it by an edit wakes nobody either.
  const helperOnly = naming({ id: helper, label: 'Helper' })
  assert.equal((await send('PATCH', `/api/comments/${said.body.id as string}`, boss.token, { body: naming() })).status, 200)
  assert.equal((await send('PATCH', `/api/comments/${said.body.id as string}`, boss.token, { body: helperOnly })).status, 200)
  assert.equal(await notesTo(helper, task), 0)

  // The same words as a comment wake them: the note is what held them back.
  const plain = await send('POST', `/api/tasks/${task}/comments`, boss.token, { body: helperOnly })
  assert.equal(plain.status, 201)
  assert.equal(await notesTo(helper, task), 1)
  assert.equal(await runsOf(helper, task), 1)
  const listed = await send('GET', `/api/tasks/${task}`, boss.token)
  assert.equal((listed.body.comments as { id: string; note?: boolean }[]).find((x) => x.id === plain.body.id)?.note, false)
})

test('a note is not sent to an agent at work nor asked as a question', async () => {
  const { boss, task } = await setUp()
  const both = await send('POST', `/api/tasks/${task}/comments`, boss.token, {
    body: naming(),
    note: true,
    agent_delivery: 'next',
  })
  assert.equal(both.status, 400)
})

test('a note on an announcement wakes no agent either', async () => {
  const { boss, project, helper } = await setUp()
  const post = await send('POST', `/api/projects/${project}/posts`, boss.token, {
    title: 'Plan',
    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Plan' }] }] },
  })
  assert.ok(post.status === 201 || post.status === 200, JSON.stringify(post.body))
  const id = post.body.id as string
  /* The announcement itself may tell everybody on the project; the note adds nothing to it. */
  const before = await notesTo(helper, id)
  const said = await send('POST', `/api/posts/${id}/comments`, boss.token, { body: naming({ id: helper, label: 'Helper' }), note: true })
  assert.equal(said.status, 201, JSON.stringify(said.body))
  assert.equal(await notesTo(helper, id), before, 'no note for the agent named')
  assert.equal(await runsOf(helper, id), 0, 'so no run')
})
