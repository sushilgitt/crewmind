import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { RUNNER } from '../src/http/runner.js'
import { closeRealtime } from '../src/realtime.js'
import { withActor } from '../src/db.js'
import { startSession } from '../src/auth/flows.js'
import { addManager, addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

/*
 * A project's monthly AI budget.
 * Off until whoever runs the project sets one; told at 80% and at 100%,
 * once a month each, to the owner and the project's managers; at 100% a
 * runner takes no new run there until it is raised.
 */
RUNNER.wait = 100
RUNNER.poll = 30

after(async () => {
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

async function aProject() {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, 'Site')
  const manager = await addManager(boss.ctx, boss.workspaceId, [project])
  const member = await addPerson(boss.ctx, boss.workspaceId, 'member', [project])
  const managerT = await bearerFor(manager.actorId, boss.workspaceId)
  const memberT = await bearerFor(member.actorId, boss.workspaceId)
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Spend here' })
  assert.equal(t.status, 201)
  return { boss, project, manager, managerT, member, memberT, task: t.body.id as string }
}

const notes = async (project: string) => [
  ...(await asTableOwner()<{ actor_id: string; kind: string }[]>`
    select actor_id, kind from notification where object_id = ${project} and kind like 'ai_budget%' order by created_at, actor_id`),
]

test('off by default; set by whoever runs the project or the owner, in person only', async () => {
  const p = await aProject()
  const read = await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)
  assert.equal(read.status, 200, JSON.stringify(read.body))
  assert.equal(read.body.budget, null)
  assert.equal(read.body.used, null)
  assert.equal(read.body.reached, false)
  assert.equal(read.body.can_change, false)
  assert.equal((await send('GET', `/api/projects/${p.project}/ai-budget`, p.managerT)).body.can_change, true)

  // A member without `manage`: refused, and nothing is set.
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.memberT, { tokens: 1000, cost_usd: null })).status, 403)
  // A token, the owner's own included: refused — an agent does not lift its own ceiling.
  const own = (await send('POST', '/api/tokens', p.boss.token, { name: 'Mine' })).body.token as string
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, own, { tokens: 1000, cost_usd: null })).status, 403)
  // An agent on the project, through its own token: refused.
  const agent = await send('POST', '/api/agents', p.boss.token, { name: 'Bot', project_ids: [p.project], reach: 'mcp' })
  assert.equal(agent.status, 201)
  assert.equal(
    (await send('PUT', `/api/projects/${p.project}/ai-budget`, agent.body.token as string, { tokens: 1000, cost_usd: null })).status,
    403,
  )
  // Somebody not on it: as not there.
  const stranger = await addPerson(p.boss.ctx, p.boss.workspaceId, 'member', [])
  const strangerT = await bearerFor(stranger.actorId, p.boss.workspaceId)
  assert.equal((await send('GET', `/api/projects/${p.project}/ai-budget`, strangerT)).status, 404)
  // Another workspace's owner: as not there.
  const other = await makeOwner()
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, other.token, { tokens: 1000, cost_usd: null })).status, 404)
  assert.equal((await send('GET', `/api/projects/${p.project}/ai-budget`, other.token)).status, 404)
  const [none] = await asTableOwner()<{ n: number }[]>`select count(*)::int as n from project_ai_budget where project_id = ${p.project}`
  assert.equal(none?.n, 0)
  // Neither figure, or nonsense: 400.
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: 0, cost_usd: null })).status, 400)
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, {})).status, 400)

  // The manager sets it, the owner changes it, and taking it off is both null.
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: 5000, cost_usd: null })).status, 200)
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.boss.token, { tokens: 5000, cost_usd: 12.345 })).status, 200)
  const set = (await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body
  assert.deepEqual(set.budget, { tokens: 5000, cost_usd: 12.35 })
  assert.equal(set.used, 0)
  const [line] = await asTableOwner()<{ n: number }[]>`
    select count(*)::int as n from activity_event where project_id = ${p.project} and action = 'project.ai_budget'`
  assert.equal(line?.n, 2)
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: null, cost_usd: null })).status, 200)
  assert.equal((await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body.budget, null)
})

test('80% and 100% are each said once a month, to the owner and the managers and nobody else', async () => {
  const p = await aProject()
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: 1000, cost_usd: null })).status, 200)
  const spend = (token: string, tokens: number, session?: string) =>
    send('POST', `/api/tasks/${p.task}/spend`, token, { client: 'Claude Code', tokens, ...(session ? { session } : {}) })

  assert.equal((await spend(p.memberT, 500)).status, 201)
  assert.deepEqual(await notes(p.project), [])
  // 800 of 1000: the warning, to the owner and the manager.
  assert.equal((await spend(p.memberT, 300)).status, 201)
  const warned = await notes(p.project)
  assert.deepEqual(new Set(warned.map((n) => n.actor_id)), new Set([p.boss.ctx.actorId, p.manager.actorId]))
  assert.ok(warned.every((n) => n.kind === 'ai_budget_warned'))
  // More under the limit: not again.
  assert.equal((await spend(p.memberT, 50)).status, 201)
  assert.equal((await notes(p.project)).length, 2)
  // Over: reached, once.
  assert.equal((await spend(p.boss.token, 200)).status, 201)
  const reached = (await notes(p.project)).filter((n) => n.kind === 'ai_budget_reached')
  assert.deepEqual(new Set(reached.map((n) => n.actor_id)), new Set([p.boss.ctx.actorId, p.manager.actorId]))
  assert.equal((await spend(p.memberT, 10)).status, 201)
  assert.equal((await notes(p.project)).length, 4)
  const read = (await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body as {
    reached: boolean
    spent: { tokens: number }
    by_actor: { actor_id: string; tokens: number }[]
    by_client: { client: string; tokens: number }[]
  }
  assert.equal(read.reached, true)
  assert.equal(read.spent.tokens, 1060)
  assert.equal(read.by_actor.find((r) => r.actor_id === p.member.actorId)!.tokens, 860)
  assert.deepEqual(read.by_client, [{ client: 'Claude Code', tokens: 1060, cost_usd: null }])

  // Raised past the month's spend: unmarked, so reaching it again says so again.
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: 10_000, cost_usd: null })).status, 200)
  assert.equal((await spend(p.memberT, 7000)).status, 201)
  assert.equal((await notes(p.project)).filter((n) => n.kind === 'ai_budget_warned').length, 4)
})

test('a budget set below what is spent tells nobody what they just set', async () => {
  const p = await aProject()
  await send('POST', `/api/tasks/${p.task}/spend`, p.memberT, { client: 'Codex', tokens: 900, cost_usd: 9 })
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: null, cost_usd: 5 })).status, 200)
  await send('POST', `/api/tasks/${p.task}/spend`, p.memberT, { client: 'Codex', tokens: 10, cost_usd: 0.1 })
  assert.deepEqual(await notes(p.project), [])
  assert.equal((await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body.reached, true)
})

test('a spent budget holds a runner’s new runs on the project, and raising it lets them go', async () => {
  const p = await aProject()
  assert.equal((await send('PATCH', `/api/people/${p.manager.actorId}`, p.boss.token, { may_connect_agents: true })).status, 200)
  const own = (await startSession(p.manager.actorId, p.boss.workspaceId, {}, null)).access_token
  const made = await send('POST', '/api/agents', own, { name: 'Runner', project_ids: [p.project], reach: 'runner' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const agent = { id: made.body.agent_id as string, token: made.body.token as string }
  const CLAIM = { machine: 'MacBook-Pro', cli: 'claude', cli_version: '2.1.332' }
  await send('POST', '/api/runner/hello', agent.token, {
    machine: 'MacBook-Pro',
    version: '0.1.0',
    clis: [{ name: 'claude', version: '2.1.332', path: '/usr/local/bin/claude', outdated: false, others: [] }],
    running: [],
  })

  // Spent: 100 of 100.
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: 100, cost_usd: null })).status, 200)
  await send('POST', `/api/tasks/${p.task}/spend`, p.memberT, { client: 'Claude Code', tokens: 100 })

  // Given a task: queued, held, and the claim does not take it.
  const given = await send('POST', `/api/projects/${p.project}/tasks`, own, { title: 'Fix the build', assignee_ids: [agent.id] })
  assert.equal(given.status, 201)
  const taskId = given.body.id as string
  const [queued] = await asTableOwner()<{ id: string; state: string }[]>`select id, state from agent_run where agent_id = ${agent.id}`
  assert.equal(queued?.state, 'queued')
  assert.equal((await send('POST', '/api/runner/claim', agent.token, CLAIM)).status, 204)
  const runs = (await send('GET', `/api/tasks/${taskId}/runs`, own)).body.runs as { id: string; held: string | null }[]
  assert.equal(runs[0]!.held, 'budget')

  // Raised: taken at the next claim, and no longer held.
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: 1000, cost_usd: null })).status, 200)
  const took = await send('POST', '/api/runner/claim', agent.token, CLAIM)
  assert.equal(took.status, 200, JSON.stringify(took.body))
  assert.equal((took.body.run as { id: string }).id, queued!.id)
  const after = (await send('GET', `/api/tasks/${taskId}/runs`, own)).body.runs as { held: string | null }[]
  assert.equal(after[0]!.held, null)

  // A run already going finishes past the limit, and its spend is still written and told.
  const done = await send('POST', `/api/runner/runs/${queued!.id}/finish`, agent.token, {
    outcome: 'done',
    tokens: { input: 900, output: 100 },
  })
  assert.equal(done.status, 200, JSON.stringify(done.body))
  const read = (await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body as {
    reached: boolean
    spent: { tokens: number }
  }
  assert.equal(read.spent.tokens, 1100)
  assert.equal(read.reached, true)
  assert.ok((await notes(p.project)).some((n) => n.kind === 'ai_budget_reached'))
})

/** A runner agent on the project, with a run on a task it was given, claimed and going. */
async function aRunGoing(p: Awaited<ReturnType<typeof aProject>>) {
  assert.equal((await send('PATCH', `/api/people/${p.manager.actorId}`, p.boss.token, { may_connect_agents: true })).status, 200)
  const own = (await startSession(p.manager.actorId, p.boss.workspaceId, {}, null)).access_token
  const made = await send('POST', '/api/agents', own, { name: 'Runner', project_ids: [p.project], reach: 'runner' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const agent = { id: made.body.agent_id as string, token: made.body.token as string }
  await send('POST', '/api/runner/hello', agent.token, {
    machine: 'MacBook-Pro',
    version: '0.1.0',
    clis: [{ name: 'claude', version: '2.1.332', path: '/usr/local/bin/claude', outdated: false, others: [] }],
    running: [],
  })
  const given = await send('POST', `/api/projects/${p.project}/tasks`, own, { title: 'Fix the build', assignee_ids: [agent.id] })
  assert.equal(given.status, 201)
  const took = await send('POST', '/api/runner/claim', agent.token, { machine: 'MacBook-Pro', cli: 'claude', cli_version: '2.1.332' })
  assert.equal(took.status, 200, JSON.stringify(took.body))
  return { agent, task: given.body.id as string, run: (took.body.run as { id: string }).id }
}

test('an agent cannot replace the spend line its runner measured, and so cannot lift a spent budget', async () => {
  const p = await aProject()
  const { agent, task, run } = await aRunGoing(p)
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: 1_000_000, cost_usd: null })).status, 200)
  const done = await send('POST', `/api/runner/runs/${run}/finish`, agent.token, {
    outcome: 'done',
    tokens: { input: 900_000, output: 100_000 },
  })
  assert.equal(done.status, 200, JSON.stringify(done.body))
  type Read = { reached: boolean; spent: { tokens: number } }
  const before = (await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body as Read
  assert.equal(before.spent.tokens, 1_000_000)
  assert.equal(before.reached, true)

  // The agent reports under the run's old key, as its client could: refused, in words.
  for (const session of [`run:${run}`, `RUN:${run}`, ` run:${run}`]) {
    const w = await send('POST', `/api/tasks/${task}/spend`, agent.token, { client: 'Claude Code', tokens: 1, session })
    assert.equal(w.status, 400, `${session}: ${JSON.stringify(w.body)}`)
    assert.match((w.body.error as { message: string }).message, /run:/)
  }
  // A report under any other session is a line of its own, never the run's.
  const other = await send('POST', `/api/tasks/${task}/spend`, agent.token, { client: 'Claude Code', tokens: 1, session: run })
  assert.equal(other.status, 201)

  const after = (await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body as Read
  assert.equal(after.spent.tokens, 1_000_001)
  assert.equal(after.reached, true)

  // The run's line is keyed by the run in a column of its own, and has no session to be found by.
  const lines = await asTableOwner()<{ run_id: string | null; session: string | null; tokens: string }[]>`
    select run_id, session, tokens::text from task_spend where task_id = ${task} and deleted_at is null order by created_at`
  assert.deepEqual(
    lines.map((l) => ({ ...l })),
    [
      { run_id: run, session: null, tokens: '1000000' },
      { run_id: null, session: run, tokens: '1' },
    ],
  )
})

test('one spend line says at most a billion tokens and $10,000, a read-only token’s too, and that one still counts', async () => {
  const p = await aProject()
  assert.equal((await send('PUT', `/api/projects/${p.project}/ai-budget`, p.managerT, { tokens: null, cost_usd: 500 })).status, 200)
  const made = await send('POST', '/api/tokens', p.memberT, { name: 'Reader', read_only: true })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const reader = made.body.token as string
  type Read = { reached: boolean; spent: { tokens: number; cost_usd: number } }

  // One made-up number does not spend the month.
  for (const said of [
    { client: 'x', tokens: Number.MAX_SAFE_INTEGER, cost_usd: 99_999_999 },
    { client: 'x', tokens: 1_000_000_001 },
    { client: 'x', tokens: 1, cost_usd: 10_000.01 },
  ]) {
    const w = await send('POST', `/api/tasks/${p.task}/spend`, reader, said)
    assert.equal(w.status, 400, JSON.stringify(said))
  }
  let read = (await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body as Read
  assert.deepEqual(read.spent, { tokens: 0, cost_usd: 0 })
  assert.equal(read.reached, false)

  // What a read-only connection's client spent is counted like anybody's, up to the cap.
  assert.equal(
    (await send('POST', `/api/tasks/${p.task}/spend`, reader, { client: 'Claude Code', tokens: 1200, cost_usd: 1.5 })).status,
    201,
  )
  assert.equal((await send('POST', `/api/tasks/${p.task}/spend`, reader, { client: 'Claude Code', tokens: 1_000_000_000 })).status, 201)
  read = (await send('GET', `/api/projects/${p.project}/ai-budget`, p.memberT)).body as Read
  assert.deepEqual(read.spent, { tokens: 1_000_001_200, cost_usd: 1.5 })
  assert.equal(read.reached, false)

  // The database asks the same of a line written round the endpoint.
  await assert.rejects(
    asTableOwner()`insert into task_spend (id, workspace_id, project_id, task_id, actor_id, client, tokens)
      values (gen_random_uuid(), ${p.boss.workspaceId}, ${p.project}, ${p.task}, ${p.member.actorId}, 'x', 2000000000)`,
    (e: { code?: string }) => e.code === '23514',
  )
})

test('whom a crossed line is told to is answered only for a project the caller can see', async () => {
  const p = await aProject()
  const elsewhere = await makeProject(p.boss.ctx, p.boss.workspaceId, 'Not theirs')
  const ask = (actor: string, project: string) =>
    withActor(actor, p.boss.workspaceId, (tx) => tx<{ id: string }[]>`select ai_budget_told(${project}) as id`)
  assert.ok((await ask(p.member.actorId, p.project)).some((r) => r.id === p.boss.ctx.actorId))
  assert.deepEqual([...(await ask(p.member.actorId, elsewhere))], [])
})
