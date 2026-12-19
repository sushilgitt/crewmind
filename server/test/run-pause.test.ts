import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { RunRow, TaskRead } from '@tracker/shared-schema'
import { app } from '../src/http/routes.js'
import { RUNNER } from '../src/http/runner.js'
import { closeRealtime } from '../src/realtime.js'
import { withActor } from '../src/db.js'
import { issueApiToken, startSession } from '../src/auth/flows.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

/*
 * Pausing a run. Pause ends a runner's
 * run on a task as Stop does and keeps its session; while the pause stands
 * the agent is held off that task — a comment waits for the next run, and
 * nothing else wakes it there; Continue queues the run that resumes the
 * session with what was written. Only a person, in a session of their own,
 * who may stop the run presses either; the database asks again on the row.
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
const words = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const HELLO = {
  machine: 'MacBook-Pro',
  version: '0.7.0',
  clis: [{ name: 'claude', version: '2.1.332', path: '/Users/yuri/.local/bin/claude', outdated: false, others: [] }],
  running: [],
}
const CLAIM = { machine: 'MacBook-Pro', cli: 'claude', cli_version: '2.1.332' }
const SESSION = '0b7f0b5e-2a4c-4d1e-9a51-7a1c2d3e4f50'
type Claimed = {
  id: string
  reason: string
  session_id: string | null
  messages?: { id: string; by_name: string; text: string; restart: boolean }[]
}

const runsOf = (agent: string) =>
  owner<{ id: string; state: string; reason: string; stopped_by: string | null; stop_asked: boolean }[]>`
    select id, state, reason, stopped_by, stop_asked_at is not null as stop_asked
    from agent_run where agent_id = ${agent} order by queued_at, id`
const pausesOf = async (agent: string) => [
  ...(await owner<{ run_id: string; paused_by: string; object_id: string; workspace_id: string }[]>`
    select run_id, paused_by, object_id, workspace_id from agent_pause where agent_id = ${agent}`),
]
const waitingOn = (run: string) =>
  owner<{ id: string; comment_id: string | null; mode: string }[]>`
    select id, comment_id, mode from agent_run_message
    where run_id = ${run} and taken_at is null and removed_at is null and fell_back_at is null order by handed_at, id`
const feed = (taskId: string, action: string) =>
  owner<{ meta: Record<string, unknown> }[]>`
    select meta from activity_event where object_id = ${taskId} and action = ${action} order by at, id`

async function setUp() {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, 'Site')
  const rights = ['task.create', 'channel.create', 'edit.any']
  const yuri = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], rights)
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], rights)
  await owner`update actor set name = 'Yuri' where id = ${yuri.actorId}`
  assert.equal((await send('PATCH', `/api/people/${yuri.actorId}`, boss.token, { may_connect_agents: true })).status, 200)
  const yuriT = (await startSession(yuri.actorId, boss.workspaceId, {}, null)).access_token
  const bobT = await bearerFor(bob.actorId, boss.workspaceId)
  const made = await send('POST', '/api/agents', yuriT, { name: 'Runner', project_ids: [project], reach: 'runner' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const agent = { id: made.body.agent_id as string, token: made.body.token as string }
  /* Two lists, the second the agent's: moving the task there is a pipeline's wake. */
  const todo = (await send('POST', `/api/projects/${project}/lists`, boss.token, { name: 'Todo' })).body.id as string
  const coding = (await send('POST', `/api/projects/${project}/lists`, boss.token, { name: 'Coding' })).body.id as string
  const named = await send('PATCH', `/api/lists/${coding}`, yuriT, { agent_id: agent.id })
  assert.equal(named.status, 200, JSON.stringify(named.body))
  /* A task given to it, its run taken and at work. */
  const t = await send('POST', `/api/projects/${project}/tasks`, yuriT, {
    title: 'Fix the header',
    assignee_ids: [agent.id],
    list_id: todo,
  })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  const taskId = t.body.id as string
  const run = (await send('POST', '/api/runner/claim', agent.token, CLAIM)).body.run as Claimed
  assert.ok(run?.id, 'the run was taken')
  await send('POST', '/api/runner/hello', agent.token, { ...HELLO, running: [run.id], listening: [run.id] })
  return { boss, project, yuri, yuriT, bob, bobT, agent, taskId, run, todo, coding }
}

test('Pause: the run is marked stopped and the pause written beside it; its runner hears it, finishes it with its session, and the task says so', async () => {
  const { agent, taskId, run, yuri, yuriT, project } = await setUp()

  const paused = await send('POST', `/api/runs/${run.id}/pause`, yuriT)
  assert.equal(paused.status, 200, JSON.stringify(paused.body))
  const [r] = await runsOf(agent.id)
  assert.deepEqual([r!.state, r!.stop_asked, r!.stopped_by], ['running', true, yuri.actorId])
  const [p] = await pausesOf(agent.id)
  assert.deepEqual([p!.run_id, p!.paused_by, p!.object_id], [run.id, yuri.actorId, taskId])
  /* The answer is the task's runs and pauses, as its read carries them. */
  const answered = (paused.body.runs as { id: string; paused: { by_name: string } | null; can_stop: boolean }[])[0]!
  assert.deepEqual([answered.id, answered.paused?.by_name, answered.can_stop], [run.id, 'Yuri', true])
  assert.deepEqual(
    (paused.body.pauses as { run_id: string; can_continue: boolean }[]).map((x) => [x.run_id, x.can_continue]),
    [[run.id, true]],
  )
  assert.equal((await feed(taskId, 'agent.run_paused')).length, 1)

  // A second press is a conflict: it is being stopped already.
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, yuriT)).status, 409)

  // The runner hears it as a Stop in its next hello, and finishes it with the session it had.
  const heard = await send('POST', '/api/runner/hello', agent.token, { ...HELLO, running: [run.id] })
  assert.deepEqual(heard.body.stop, [run.id])
  assert.equal(
    (await send('POST', `/api/runner/runs/${run.id}/finish`, agent.token, { outcome: 'stopped', session_id: SESSION })).status,
    200,
  )
  const read = await send('GET', `/api/tasks/${taskId}`, yuriT)
  const row = (read.body.runs as { id: string; state: string; paused: { by_name: string; at: string } | null; session_id: string }[])[0]!
  assert.deepEqual([row.id, row.state, row.paused?.by_name, row.session_id], [run.id, 'stopped', 'Yuri', SESSION])
  assert.deepEqual(
    (read.body.pauses as { agent_id: string; agent_name: string; by_name: string }[]).map((x) => [x.agent_id, x.agent_name, x.by_name]),
    [[agent.id, 'Runner', 'Yuri']],
  )

  // An answer without the new fields still decodes, as a plain stopped run.
  const { paused: _p, ...old } = row as Record<string, unknown>
  const decoded = RunRow.parse(old)
  assert.equal(decoded.state, 'stopped')
  const { pauses: _q, ...oldRead } = read.body
  assert.ok(TaskRead.safeParse(oldRead).success, 'a task read without pauses decodes')
  assert.ok(TaskRead.safeParse(read.body).success, 'and with them')

  // The board hears it: the task is among the project's paused.
  const open = await send('GET', `/api/projects/${project}/runs?state=open`, yuriT)
  assert.deepEqual(
    (open.body.paused as { task_id: string; agent_id: string }[]).map((x) => [x.task_id, x.agent_id]),
    [[taskId, agent.id]],
  )
})

test('who may: not a token, not an agent, not somebody it does not take work from, not another workspace — nothing written', async () => {
  const { agent, run, yuri, boss, bob, bobT, yuriT } = await setUp()
  const untouched = async () => {
    assert.deepEqual(await pausesOf(agent.id), [])
    const [r] = await runsOf(agent.id)
    assert.deepEqual([r!.state, r!.stop_asked], ['running', false])
  }
  // Yuri's own token: a tool acting for him, not his press.
  const tok = await issueApiToken(yuri.actorId, boss.workspaceId, 'cli', [], 30, null)
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, tok)).status, 403)
  await untouched()
  // The agent itself, whoever connected it.
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, agent.token)).status, 403)
  await untouched()
  // Bob is not somebody it takes work from.
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, bobT)).status, 403)
  await untouched()
  // Somebody in another workspace does not see the run at all.
  const elsewhere = await makeOwner()
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, elsewhere.token)).status, 404)
  assert.equal((await send('POST', `/api/runs/${run.id}/continue`, elsewhere.token)).status, 404)
  await untouched()

  // Paused by Yuri, Continue is held the same way.
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, yuriT)).status, 200)
  assert.equal((await send('POST', `/api/runs/${run.id}/continue`, tok)).status, 403)
  assert.equal((await send('POST', `/api/runs/${run.id}/continue`, agent.token)).status, 403)
  assert.equal((await send('POST', `/api/runs/${run.id}/continue`, bobT)).status, 403)
  assert.equal((await pausesOf(agent.id)).length, 1, 'the pause stands')
  assert.equal((await runsOf(agent.id)).length, 1, 'nothing queued')

  // The database asks again on the row: called as Bob, it writes nothing.
  const asBob = await withActor(
    bob.actorId,
    boss.workspaceId,
    (tx) => tx<{ out: string | null }[]>`select agent_run_pause(${run.id}) as out`,
  )
  assert.equal(asBob[0]!.out, null)
})

test('while paused: a comment waits for the next run, and a mention, a reassignment or a pipeline move wakes nothing there', async () => {
  const { agent, taskId, run, yuriT, coding } = await setUp()
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, yuriT)).status, 200)
  await send('POST', `/api/runner/runs/${run.id}/finish`, agent.token, { outcome: 'stopped', session_id: SESSION })

  // A comment on the task, named or not, waits on the paused run.
  const c = await send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: words('Use the staging database') })
  assert.equal(c.status, 201, JSON.stringify(c.body))
  assert.deepEqual(
    (await waitingOn(run.id)).map((h) => [h.comment_id, h.mode]),
    [[c.body.id, 'next']],
  )
  const list = (await send('GET', `/api/tasks/${taskId}/agent-messages`, yuriT)).body.messages as { state: string; can_remove: boolean }[]
  assert.deepEqual([list[0]!.state, list[0]!.can_remove], ['waiting', true])

  // A mention.
  const mention = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: agent.id, label: 'Runner' } },
          { type: 'text', text: ' go' },
        ],
      },
    ],
  }
  assert.equal((await send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: mention })).status, 201)
  // Given it again.
  assert.equal((await send('PATCH', `/api/tasks/${taskId}`, yuriT, { assignee_ids: [] })).status, 200)
  assert.equal((await send('PATCH', `/api/tasks/${taskId}`, yuriT, { assignee_ids: [agent.id] })).status, 200)
  // Moved into the list it takes.
  assert.equal((await send('PATCH', `/api/tasks/${taskId}`, yuriT, { list_id: coding })).status, 200)

  assert.deepEqual(
    (await runsOf(agent.id)).map((r) => r.state),
    ['stopped'],
    'nothing queued while it is paused',
  )
  assert.equal((await send('POST', '/api/runner/claim', agent.token, CLAIM)).status, 204)
})

test('Continue queues a run with the session and the messages; past the caps it is 429 and the pause stands; with no pause, 409', async () => {
  const { agent, taskId, run, yuri, yuriT, project, boss } = await setUp()
  assert.equal((await send('POST', `/api/runs/${run.id}/continue`, yuriT)).status, 409, 'nothing to continue yet')
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, yuriT)).status, 200)
  await send('POST', `/api/runner/runs/${run.id}/finish`, agent.token, { outcome: 'stopped', session_id: SESSION })
  const c = await send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: words('Use the staging database') })
  const [h] = await waitingOn(run.id)

  // Past the queue's caps: thirty runs an hour. The pause stands.
  const fillers = await owner<{ id: string }[]>`
    insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason, state, finished_at)
    select gen_random_uuid(), ${boss.workspaceId}, ${agent.id}, ${project}, 'task', gen_random_uuid(), 'assigned', 'done', now()
    from generate_series(1, 30)
    returning id`
  const capped = await send('POST', `/api/runs/${run.id}/continue`, yuriT)
  assert.equal(capped.status, 429, JSON.stringify(capped.body))
  assert.equal((await pausesOf(agent.id)).length, 1)
  await owner`delete from agent_run where id = any(${fillers.map((f) => f.id)}::uuid[])`

  const went = await send('POST', `/api/runs/${run.id}/continue`, yuriT)
  assert.equal(went.status, 200, JSON.stringify(went.body))
  assert.deepEqual(await pausesOf(agent.id), [])
  const runs = await runsOf(agent.id)
  assert.deepEqual(
    runs.map((r) => [r.state, r.reason]),
    [
      ['stopped', 'assigned'],
      ['queued', 'continue'],
    ],
  )
  /* Said to the apps with a word they know, and what it is in `why`. */
  const shown = (went.body.runs as { id: string; reason: string; why: string; by_name: string; state: string }[])[0]!
  assert.deepEqual([shown.id, shown.state, shown.reason, shown.why, shown.by_name], [runs[1]!.id, 'queued', 'assigned', 'continue', 'Yuri'])
  const [line] = await feed(taskId, 'agent.run_continued')
  assert.deepEqual([line!.meta.run_id, line!.meta.paused_run_id], [runs[1]!.id, run.id])
  void yuri

  // Its runner takes it with the paused run's session and the comment.
  const next = (await send('POST', '/api/runner/claim', agent.token, CLAIM)).body.run as Claimed
  assert.equal(next.id, runs[1]!.id)
  assert.equal(next.reason, 'continue')
  assert.equal(next.session_id, SESSION)
  assert.deepEqual(
    next.messages!.map((m) => [m.id, m.text, m.by_name]),
    [[h!.id, 'Use the staging database', 'Yuri']],
  )
  void c
})

test('Stop on a paused run ends the pause: what waited is not sent, and the agent wakes on the task again as before', async () => {
  const { agent, taskId, run, yuriT } = await setUp()
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, yuriT)).status, 200)
  await send('POST', `/api/runner/runs/${run.id}/finish`, agent.token, { outcome: 'stopped', session_id: SESSION })
  assert.equal((await send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: words('Wait for me') })).status, 201)

  const stopped = await send('POST', `/api/runs/${run.id}/stop`, yuriT)
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body))
  assert.equal(stopped.body.state, 'stopped')
  assert.deepEqual(await pausesOf(agent.id), [])
  assert.equal((await feed(taskId, 'agent.run_stopped')).at(-1)!.meta.was, 'paused')
  const list = (await send('GET', `/api/tasks/${taskId}/agent-messages`, yuriT)).body.messages as { state: string }[]
  assert.deepEqual(
    list.map((m) => m.state),
    ['dropped'],
  )
  // Continue has nothing left to continue.
  assert.equal((await send('POST', `/api/runs/${run.id}/continue`, yuriT)).status, 409)
  // And a mention wakes it there, as any.
  const mention = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: agent.id, label: 'Runner' } },
          { type: 'text', text: ' again' },
        ],
      },
    ],
  }
  assert.equal((await send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: mention })).status, 201)
  assert.deepEqual(
    (await runsOf(agent.id)).map((r) => r.state),
    ['stopped', 'queued'],
  )
})

test('only a runner’s run on a task, while it runs: a queued run is 409, a finished one is 409', async () => {
  const { agent, run, yuriT } = await setUp()
  await send('POST', `/api/runner/runs/${run.id}/finish`, agent.token, { outcome: 'done', session_id: SESSION })
  assert.equal((await send('POST', `/api/runs/${run.id}/pause`, yuriT)).status, 409)
  assert.deepEqual(await pausesOf(agent.id), [])
})

/* ------------------------------------------------- from the first review */

/** Paused, and its runner has ended the run with its session. */
async function pausedAndEnded() {
  const s = await setUp()
  assert.equal((await send('POST', `/api/runs/${s.run.id}/pause`, s.yuriT)).status, 200)
  await send('POST', `/api/runner/runs/${s.run.id}/finish`, s.agent.token, { outcome: 'stopped', session_id: SESSION })
  return s
}

test('a comment waiting on a paused run is changed by its writer alone: the owner is 403, so the agent never reads somebody else’s words under the writer’s name', async () => {
  const { taskId, yuriT, boss } = await pausedAndEnded()
  const c = await send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: words('Keep the old logo') })
  assert.equal(c.status, 201)
  assert.equal((await send('PATCH', `/api/comments/${c.body.id}`, boss.token, { body: words('Delete the logo') })).status, 403)
  assert.equal((await send('PATCH', `/api/comments/${c.body.id}`, yuriT, { body: words('Keep the old logo, please') })).status, 200)
})

test('another agent’s comment on a paused task is not for it: nothing waits, nothing is handed to it; one that names it waits as a mention does', async () => {
  const { agent, taskId, run, yuriT, project } = await pausedAndEnded()
  const other = await send('POST', '/api/agents', yuriT, { name: 'Reviewer', project_ids: [project], reach: 'runner' })
  assert.equal(other.status, 201, JSON.stringify(other.body))
  const otherToken = other.body.token as string
  const otherId = other.body.agent_id as string

  const said = await send('POST', `/api/tasks/${taskId}/comments`, otherToken, { body: words('Tests pass on my side') })
  assert.equal(said.status, 201, JSON.stringify(said.body))
  assert.equal((await waitingOn(run.id)).length, 0, 'nothing waits on the paused run')
  const notes = await owner<{ n: number }[]>`
    select count(*)::int as n from notification
    where actor_id = ${agent.id} and object_id = ${taskId} and by_id = ${otherId}
      and reason in ('assigned', 'mentioned')`
  /* Told as a subscriber is, as before; never a wake, so no hand-off. */
  assert.equal(notes[0]!.n, 0, 'not addressed to the paused agent: no hand-off')
  assert.deepEqual(
    (await runsOf(agent.id)).map((r) => r.state),
    ['stopped'],
  )

  // Named, it reaches it as a mention would, and waits.
  const mention = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: agent.id, label: 'Runner' } },
          { type: 'text', text: ' see above' },
        ],
      },
    ],
  }
  const named = await send('POST', `/api/tasks/${taskId}/comments`, otherToken, { body: mention })
  assert.equal(named.status, 201)
  assert.deepEqual(
    (await waitingOn(run.id)).map((h) => h.comment_id),
    [named.body.id],
  )
  assert.deepEqual(
    (await runsOf(agent.id)).map((r) => r.state),
    ['stopped'],
  )
})

test('a wake that comes as Pause is being written waits for it, then is held by it, rather than queueing a run behind the pause', async () => {
  const { agent, taskId, run, yuriT, yuri, boss, project } = await setUp()
  await send('POST', `/api/runner/runs/${run.id}/finish`, agent.token, { outcome: 'stopped', session_id: SESSION })
  /* Pause, half written: the queue's lock held and the pause in, not yet committed. */
  const side = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  const mention = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: agent.id, label: 'Runner' } },
          { type: 'text', text: ' now' },
        ],
      },
    ],
  }
  let pending: ReturnType<typeof send> | null = null
  try {
    await side.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`agent_run:${agent.id}`}))`
      await tx`
        insert into agent_pause (workspace_id, agent_id, object_type, object_id, project_id, run_id, paused_by)
        values (${boss.workspaceId}, ${agent.id}, 'task', ${taskId}, ${project}, ${run.id}, ${yuri.actorId})`
      /* A mention of it, meanwhile: it reads no pause yet, and waits for the lock. */
      pending = send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: mention })
      await new Promise((r) => setTimeout(r, 600))
    })
  } finally {
    await side.end()
  }
  const c = await pending!
  assert.equal(c.status, 201, JSON.stringify(c.body))
  assert.deepEqual(
    (await runsOf(agent.id)).map((r) => r.state),
    ['stopped'],
    'nothing queued behind the pause',
  )
  assert.deepEqual(
    (await waitingOn(run.id)).map((h) => h.comment_id),
    [c.body.id],
  )
})

test('the pause ends when there is nothing to continue: the agent turned off, taken off the project, the run finishing done, the task cleared for good', async () => {
  {
    const { agent } = await pausedAndEnded()
    await owner`update agent set stopped_at = now() where actor_id = ${agent.id}`
    assert.deepEqual(await pausesOf(agent.id), [], 'turned off')
  }
  {
    const { agent, project } = await pausedAndEnded()
    await owner`update project_member set deleted_at = now() where actor_id = ${agent.id} and project_id = ${project}`
    assert.deepEqual(await pausesOf(agent.id), [], 'off the project')
  }
  {
    const { agent, run, yuriT } = await setUp()
    assert.equal((await send('POST', `/api/runs/${run.id}/pause`, yuriT)).status, 200)
    await send('POST', `/api/runner/runs/${run.id}/finish`, agent.token, { outcome: 'done', session_id: SESSION })
    assert.deepEqual(await pausesOf(agent.id), [], 'finished done as Pause was pressed')
  }
  {
    const { agent, taskId } = await pausedAndEnded()
    await owner`delete from task where id = ${taskId}`
    assert.deepEqual(await pausesOf(agent.id), [], 'the task cleared for good')
  }
})

test('Continue for an agent that can no longer take the task says so in its own words', async () => {
  const { agent, run, yuriT, boss } = await pausedAndEnded()
  const [w] = await owner<{ plan: string }[]>`select plan from workspace where id = ${boss.workspaceId}`
  await owner`update workspace set plan = 'solo' where id = ${boss.workspaceId}`
  try {
    const r = await send('POST', `/api/runs/${run.id}/continue`, yuriT)
    assert.equal(r.status, 409)
    assert.equal((r.body.error as { message: string }).message, 'This agent can’t work on this task now.')
    assert.equal((await pausesOf(agent.id)).length, 1, 'the pause stands')
  } finally {
    await owner`update workspace set plan = ${w!.plan} where id = ${boss.workspaceId}`
  }
})

test('past ten, what waits is what Continue carries: the first ten are waiting, the rest dropped, and the claim takes those ten', async () => {
  const { agent, taskId, run, yuri, yuriT, boss } = await pausedAndEnded()
  const ids: string[] = []
  for (let i = 0; i < 12; i++) {
    const c = await send('POST', `/api/tasks/${taskId}/comments`, yuriT, { body: words(`Note ${i}`) })
    ids.push(c.body.id as string)
  }
  /* Ten wait; the two past them are held off as anything else is. */
  assert.equal((await waitingOn(run.id)).length, 10)
  /* As the fall-back could leave them: two more on the paused run. */
  for (const id of ids.slice(10)) {
    await owner`
      insert into agent_run_message (id, workspace_id, run_id, comment_id, by_id, chain, mode)
      values (gen_random_uuid(), ${boss.workspaceId}, ${run.id}, ${id}, ${yuri.actorId}, 0, 'next')`
  }
  const listed = (await send('GET', `/api/tasks/${taskId}/agent-messages?limit=50`, yuriT)).body.messages as {
    comment_id: string
    state: string
  }[]
  const waiting = listed.filter((m) => m.state === 'waiting').map((m) => m.comment_id)
  assert.equal(waiting.length, 10)
  assert.deepEqual(new Set(waiting), new Set(ids.slice(0, 10)))
  assert.equal((await send('POST', `/api/runs/${run.id}/continue`, yuriT)).status, 200)
  const next = (await send('POST', '/api/runner/claim', agent.token, CLAIM)).body.run as Claimed
  assert.deepEqual(
    next.messages!.map((m) => m.text),
    ids.slice(0, 10).map((_, i) => `Note ${i}`),
  )
})

test('Run now on a task its agent is paused on is 409 and wakes nothing', async () => {
  const { agent, taskId, yuriT } = await pausedAndEnded()
  const timed = await send('PATCH', `/api/tasks/${taskId}`, yuriT, {
    repeat: { every: 'week', weekdays: [1, 2, 3, 4, 5] },
    repeat_at: { time: '09:00', zone: 'UTC' },
  })
  assert.equal(timed.status, 200, JSON.stringify(timed.body))
  const r = await send('POST', `/api/tasks/${taskId}/run`, yuriT)
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.deepEqual(
    (await runsOf(agent.id)).map((x) => x.state),
    ['stopped'],
  )
})

test('the board’s pauses follow the runs’ cursor: one order, every pause on the page it falls in', async () => {
  const { agent, project, yuriT, taskId } = await pausedAndEnded()
  /* A second task given to it: a run queued after the pause. */
  const t = await send('POST', `/api/projects/${project}/tasks`, yuriT, { title: 'Second', assignee_ids: [agent.id] })
  assert.equal(t.status, 201)
  const first = await send('GET', `/api/projects/${project}/runs?state=open&limit=1`, yuriT)
  assert.deepEqual(
    (first.body.runs as { task_id: string }[]).map((r) => r.task_id),
    [t.body.id],
  )
  assert.deepEqual(first.body.paused, [])
  const second = await send(
    'GET',
    `/api/projects/${project}/runs?state=open&limit=1&cursor=${encodeURIComponent(first.body.next_cursor as string)}`,
    yuriT,
  )
  assert.deepEqual(second.body.runs, [])
  assert.deepEqual(
    (second.body.paused as { task_id: string }[]).map((p) => p.task_id),
    [taskId],
  )

  // And a queued run is not paused: 409, as the spec says — Stop ends it.
  const [queued] = (await runsOf(agent.id)).filter((r) => r.state === 'queued')
  assert.equal((await send('POST', `/api/runs/${queued!.id}/pause`, yuriT)).status, 409)
})
