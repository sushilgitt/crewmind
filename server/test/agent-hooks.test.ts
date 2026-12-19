import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { withActor } from '../src/db.js'
import { STOP_WORDS } from '../src/doing.js'
import { startSession } from '../src/auth/flows.js'
import { hookBucket } from '../src/http/limits.js'
import type { AuthContext } from '../src/auth/context.js'
import { addPerson, asWorker, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

/*
 * An MCP agent's work, and a Stop that holds,
 *
 * Boss connects Claude Code through MCP and starts it in a terminal. Its
 * CLI's hooks send each tool's step with the agent's own token, under the
 * CLI's session id; the session's own `set_status` names the task, which
 * the hook sends as `bind`, and from then on its steps are a run on that
 * task — opened and closed by the server. A person's Stop, on the run or
 * on the status line, is one Stop: the run ends `stopped`, and the hook's
 * next answer says so. Every refusal below is a door somebody could try.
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

/** What the hook says after a tool: the session, the machine and the CLI, and the rest as given. */
const heard = (session: string, more: Record<string, unknown> = {}) => ({
  session,
  cli: 'claude',
  cli_version: '2.1.332',
  machine: 'Boss-MacBook',
  model: 'claude-opus-4-6',
  steps: [],
  ...more,
})
let seq = 0
const step = (title: string, more: Record<string, unknown> = {}) => ({ seq: seq++, kind: 'tool', title, ...more })

const runsOf = (agent: string) =>
  owner<
    {
      id: string
      state: string
      via: string
      reason: string
      object_id: string
      by_id: string | null
      machine: string | null
      cli: string | null
      model: string | null
      stopped_by: string | null
      tokens_input: string | null
      cost_usd: string | null
    }[]
  >`select id, state, via, reason, object_id, by_id, machine, cli, model, stopped_by, tokens_input::text, cost_usd::text
    from agent_run where agent_id = ${agent} order by queued_at, id`
const stepsOf = (run: string) => owner<{ seq: number; title: string; path: string | null }[]>`
  select seq, title, path from agent_run_step where run_id = ${run} order by seq`
const pending = (agent: string) => owner<{ n: number }[]>`
  select count(*)::int as n from agent_hook_step h join agent_hook_session s on s.id = h.session_id where s.agent_id = ${agent}`

async function setUp(name: string) {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, name)
  const other = await makeProject(boss.ctx, boss.workspaceId, `${name} Other`)
  await owner`update actor set name = 'Boss' where id = ${boss.ctx.actorId}`
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], ['task.create', 'edit.any'])
  const bobT = await bearerFor(bob.actorId, boss.workspaceId)
  const agent = async (n: string, reach: 'mcp' | 'runner', projects = [project]) => {
    const made = await send('POST', '/api/agents', boss.token, { name: n, project_ids: projects, reach })
    assert.equal(made.status, 201, JSON.stringify(made.body))
    return { id: made.body.agent_id as string, token: made.body.token as string }
  }
  const claude = await agent('Claude Code', 'mcp')
  const task = async (title: string, where = project) => {
    const t = await send('POST', `/api/projects/${where}/tasks`, boss.token, { title })
    assert.equal(t.status, 201, JSON.stringify(t.body))
    return { id: t.body.id as string, number: t.body.number as number }
  }
  return { boss, project, other, bob, bobT, agent, claude, task }
}

test('only an agent’s own token, of an agent not reached by runner, sends its hooks’ steps', async () => {
  const { boss, bob, bobT, agent, claude } = await setUp('HookDoors')
  const runner = await agent('Runner', 'runner')
  const said = heard('s-doors')
  // An agent through MCP: yes.
  assert.equal((await send('POST', '/api/hooks/steps', claude.token, said)).status, 200)
  assert.deepEqual((await send('GET', '/api/hooks/stop?session=s-doors', claude.token)).body, { stop: false })
  // A runner agent: its work already has its window.
  assert.equal((await send('POST', '/api/hooks/steps', runner.token, said)).status, 403)
  assert.equal((await send('GET', '/api/hooks/stop?session=s-doors', runner.token)).status, 403)
  // A person in a session, or through a token of their own.
  assert.equal((await send('POST', '/api/hooks/steps', boss.token, said)).status, 403)
  assert.equal((await send('POST', '/api/hooks/steps', bobT, said)).status, 403)
  const tool = (await send('POST', '/api/tokens', boss.token, { name: 'Script' })).body.token as string
  assert.equal((await send('POST', '/api/hooks/steps', tool, said)).status, 403)
  assert.equal((await send('GET', '/api/hooks/stop?session=s-doors', tool)).status, 403)
  // A session id a shell would read as more, a body past its caps: refused, nothing kept.
  assert.equal((await send('POST', '/api/hooks/steps', claude.token, heard('a b; rm -rf'))).status, 400)
  assert.equal((await send('GET', '/api/hooks/stop?session=a%20b', claude.token)).status, 400)
  assert.equal(
    (
      await send(
        'POST',
        '/api/hooks/steps',
        claude.token,
        heard('s-many', { steps: Array.from({ length: 51 }, (_, i) => ({ seq: i, kind: 'tool', title: 't' })) }),
      )
    ).status,
    400,
  )
  assert.equal((await send('POST', '/api/hooks/steps', claude.token, heard('s-long', { steps: [step('x'.repeat(801))] }))).status, 400)
  assert.equal((await send('POST', '/api/hooks/steps', claude.token, heard('s-machine', { machine: 'Mac‮book' }))).status, 400)
  const [n] = await owner<{ n: number }[]>`select count(*)::int as n from agent_hook_session where agent_id = ${claude.id}`
  assert.equal(n!.n, 1)
  void bob
})

test('steps before the task is named wait under the session, and go to the run its bind opens', async () => {
  const { boss, project, claude, task } = await setUp('HookBind')
  const t = await task('Fix the login')
  const [p] = await owner<{ key: string }[]>`select key from project where id = ${project}`
  const key = p!.key
  const session = 'f3b1c2d4-0000-4000-8000-000000000001'

  // Reading the task and its thread comes first: kept, shown nowhere.
  const first = await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard(session, { steps: [step('Read — the task'), step('Read', { path: 'src/login.ts', act: 'read' })] }),
  )
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.deepEqual(first.body, { stop: false })
  assert.equal((await runsOf(claude.id)).length, 0)
  assert.equal((await pending(claude.id))[0]!.n, 2)

  // Its set_status names the task, by its handle: the run opens, and takes them.
  const bound = await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard(session, { bind: `${key}-${t.number}`, steps: [step('Bash — Run the tests', { act: 'command' })] }),
  )
  assert.equal(bound.status, 200, JSON.stringify(bound.body))
  const [run] = await runsOf(claude.id)
  assert.equal(run!.state, 'running')
  assert.equal(run!.via, 'hooks')
  assert.equal(run!.reason, 'self')
  assert.equal(run!.object_id, t.id)
  assert.equal(run!.by_id, boss.ctx.actorId, 'who caused it is its connector')
  assert.equal(run!.machine, 'Boss-MacBook')
  assert.equal(run!.cli, 'claude')
  assert.equal(run!.model, 'claude-opus-4-6')
  assert.deepEqual(
    (await stepsOf(run!.id)).map((s) => [s.title, s.path]),
    [
      ['Read — the task', null],
      ['Read', 'src/login.ts'],
      ['Bash — Run the tests', null],
    ],
  )
  assert.equal((await pending(claude.id))[0]!.n, 0)

  // Read as any run, as its task: via says what it is, and reason stays one the apps out already decode.
  const runs = (await send('GET', `/api/tasks/${t.id}/runs`, boss.token)).body.runs as {
    id: string
    via: string
    reason: string
    machine: string
    can_stop: boolean
  }[]
  assert.equal(runs[0]!.id, run!.id)
  assert.equal(runs[0]!.via, 'hooks')
  assert.equal(runs[0]!.reason, 'assigned')
  assert.equal(runs[0]!.machine, 'Boss-MacBook')
  assert.equal(runs[0]!.can_stop, true)

  // The server numbers the steps, from one in the run, whatever the hook said.
  assert.deepEqual(
    (await stepsOf(run!.id)).map((s) => s.seq),
    [1, 2, 3],
  )
  // A hook that lost its count starts again from one: its steps are kept,
  // after the run's last, not dropped as sent before. A bind to the same
  // task opens nothing more.
  await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard(session, {
      bind: t.id,
      steps: [
        { seq: 1, kind: 'tool', title: 'After the count was lost' },
        { seq: 2, kind: 'tool', title: 'And the next' },
      ],
    }),
  )
  assert.equal((await runsOf(claude.id)).length, 1)
  assert.deepEqual(
    (await stepsOf(run!.id)).slice(-2).map((s) => [s.seq, s.title]),
    [
      [4, 'After the count was lost'],
      [5, 'And the next'],
    ],
  )
})

test('a step is cut and its path kept only relative, as a runner’s is', async () => {
  const { claude, task } = await setUp('HookCut')
  const t = await task('Cut it')
  const session = 's-cut'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  const [run] = await runsOf(claude.id)
  const r = await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard(session, {
      steps: [
        step('é'.repeat(300), { detail: 'd'.repeat(5000), tool: ` ${'T'.repeat(150)} `, path: '/Users/boss/secret.txt' }),
        step('Edit', { path: '../outside.ts' }),
        step('Edit', { path: '.\\src\\in.ts', act: 'edit' }),
      ],
    }),
  )
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const steps = await owner<{ title: string; detail: string | null; tool: string | null; path: string | null }[]>`
    select title, detail, tool, path from agent_run_step where run_id = ${run!.id} order by seq`
  assert.equal(Array.from(steps[0]!.title).length, 200)
  assert.equal(steps[0]!.detail!.length, 4096)
  assert.equal(steps[0]!.tool!.length, 100)
  assert.equal(steps[0]!.path, null)
  assert.equal(steps[1]!.path, null)
  assert.equal(steps[2]!.path, 'src/in.ts')
})

test('a session id is the agent’s own: two agents saying the same id are two sessions, and neither reads or binds the other’s', async () => {
  const { boss, claude, agent, task } = await setUp('HookCollide')
  const codex = await agent('Codex', 'mcp')
  const t = await task('Mine')
  const u = await task('Theirs')
  const session = 'same-id-on-two-machines'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  await send('POST', '/api/hooks/steps', codex.token, heard(session, { cli: 'codex', bind: u.id, steps: [step('Codex step')] }))
  const sessions = await owner<{ agent_id: string; task_id: string }[]>`
    select agent_id, task_id from agent_hook_session
    where session = ${session} and agent_id in (${claude.id}, ${codex.id}) order by made_at`
  assert.deepEqual(
    sessions.map((s) => [s.agent_id, s.task_id]),
    [
      [claude.id, t.id],
      [codex.id, u.id],
    ],
  )
  const [mine] = await runsOf(claude.id)
  const [theirs] = await runsOf(codex.id)
  assert.equal((await stepsOf(mine!.id)).length, 0, 'Codex’s step went to its own run')
  assert.equal((await stepsOf(theirs!.id)).length, 1)

  // Claude Code stopped on its task: Codex, under the same id, hears nothing of it.
  assert.equal((await send('POST', `/api/runs/${mine!.id}/stop`, boss.token, {})).status, 200)
  assert.equal((await send('GET', `/api/hooks/stop?session=${session}`, claude.token)).body.stop, true)
  assert.equal((await send('GET', `/api/hooks/stop?session=${session}`, codex.token)).body.stop, false)
  assert.equal((await send('POST', '/api/hooks/steps', codex.token, heard(session))).body.stop, false)
})

test('a bind to a task it cannot see is no bind, and says nothing of whether it exists', async () => {
  const { boss, other, claude, task } = await setUp('HookUnseen')
  const hidden = await task('Not its project', other)
  const session = 's-unseen'
  const r = await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: hidden.id, steps: [step('Read')] }))
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { stop: false })
  const nowhere = await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: crypto.randomUUID() }))
  assert.deepEqual(nowhere.body, r.body, 'a task nobody has answers as one it cannot see')
  assert.deepEqual((await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: 'not a handle' }))).body, r.body)
  assert.equal((await runsOf(claude.id)).length, 0)
  const [s] = await owner<{ task_id: string | null }[]>`select task_id from agent_hook_session where agent_id = ${claude.id}`
  assert.equal(s!.task_id, null)
  // Stopped there by a person who can see it — the agent hears nothing of a task it cannot.
  void boss
})

test('steps no task took in five minutes are dropped, and never go to a run', async () => {
  const { claude, task } = await setUp('HookKept')
  const t = await task('Later')
  const session = 's-kept'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { steps: [step('Old read'), step('Older read')] }))
  // Six minutes on, by the rows' own dates rather than a clock.
  await owner`
    update agent_hook_step h set came_at = now() - interval '6 minutes', at = now() - interval '6 minutes'
    from agent_hook_session s where s.id = h.session_id and s.agent_id = ${claude.id}`
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { steps: [step('Fresh read')] }))
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  const [run] = await runsOf(claude.id)
  assert.deepEqual(
    (await stepsOf(run!.id)).map((s) => s.title),
    ['Fresh read'],
  )

  // And the worker's clear-out takes what no run took.
  await send('POST', '/api/hooks/steps', claude.token, heard('s-kept-2', { steps: [step('Nobody')] }))
  await owner`
    update agent_hook_step h set came_at = now() - interval '6 minutes'
    from agent_hook_session s where s.id = h.session_id and s.agent_id = ${claude.id}`
  await asWorker((tx) => tx`select agent_hook_clear()`)
  assert.equal((await pending(claude.id))[0]!.n, 0)
})

test('a bind to another task closes the first done and opens the next; the session’s end and three quiet minutes close it done', async () => {
  const { boss, claude, task } = await setUp('HookClose')
  const a = await task('First')
  const b = await task('Second')
  const session = 's-close'

  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: a.id }))
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: b.id }))
  let runs = await runsOf(claude.id)
  assert.deepEqual(
    runs.map((r) => [r.object_id, r.state]),
    [
      [a.id, 'done'],
      [b.id, 'running'],
    ],
  )

  // SessionEnd.
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { end: true }))
  runs = await runsOf(claude.id)
  assert.equal(runs[1]!.state, 'done')

  // Two terminals on one token, each at a task. One says it stopped
  // working — doing null — and the status, the agent's one row, goes; the
  // other's run does not, nor its own: its own hook sends its end.
  await send('POST', '/api/hooks/steps', claude.token, heard('s-status', { bind: a.id }))
  await send('POST', '/api/hooks/steps', claude.token, heard('s-other', { bind: b.id }))
  assert.equal((await send('PUT', '/api/me/status', claude.token, { task_id: a.id, doing: 'reading' })).status, 200)
  assert.equal((await send('PUT', '/api/me/status', claude.token, { doing: null })).status, 200)
  assert.deepEqual(
    (await runsOf(claude.id)).slice(2).map((r) => [r.object_id, r.state]),
    [
      [a.id, 'running'],
      [b.id, 'running'],
    ],
  )
  await send('POST', '/api/hooks/steps', claude.token, heard('s-status', { end: true }))
  assert.deepEqual(
    (await runsOf(claude.id)).slice(2).map((r) => r.state),
    ['done', 'running'],
  )
  await send('POST', '/api/hooks/steps', claude.token, heard('s-other', { end: true }))

  // The next set_status opens a new one; three minutes with neither step,
  // call nor status close it — dated back rather than waited for.
  await send('POST', '/api/hooks/steps', claude.token, heard('s-status', { bind: a.id, steps: [step('Bash')] }))
  const quiet = (await runsOf(claude.id))[4]!
  assert.equal(quiet.state, 'running')
  const closed = async () => (await asWorker((tx) => tx<{ id: string }[]>`select id from agent_hook_runs_stale()`)).map((r) => r.id)
  assert.ok(!(await closed()).includes(quiet.id), 'fresh, it stays')
  await owner`update agent_run set started_at = now() - interval '4 minutes' where id = ${quiet.id}`
  await owner`update agent_run_step set at = now() - interval '4 minutes' where run_id = ${quiet.id}`
  await owner`update agent_hook_session set heard_at = now() - interval '4 minutes' where agent_id = ${claude.id}`
  // A status about the task keeps it going…
  await owner`
    insert into agent_doing (agent_id, workspace_id, task_id, doing, since, at)
    values (${claude.id}, ${boss.workspaceId}, ${a.id}, 'building', now(), now())
    on conflict (agent_id) do update set task_id = excluded.task_id, at = excluded.at`
  assert.ok(!(await closed()).includes(quiet.id), 'its status is fresh')
  // …until it, too, is three minutes old.
  await owner`update agent_doing set at = now() - interval '4 minutes' where agent_id = ${claude.id}`
  assert.ok((await closed()).includes(quiet.id))
  assert.equal((await runsOf(claude.id))[4]!.state, 'done')

  // Steps after its run closed wait for the next bind, and go to the run it opens.
  await send('POST', '/api/hooks/steps', claude.token, heard('s-status', { steps: [step('After')] }))
  assert.equal((await runsOf(claude.id)).length, 5)
  await send('POST', '/api/hooks/steps', claude.token, heard('s-status', { bind: a.id }))
  const next = (await runsOf(claude.id))[5]!
  assert.deepEqual(
    (await stepsOf(next.id)).map((s) => s.title),
    ['After'],
  )
})

test('what a turn spent is added to the run and said on its task’s spend, once a run', async () => {
  const { boss, claude, task } = await setUp('HookSpend')
  const t = await task('Spend')
  const session = 's-spend'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard(session, { usage: { input: 1000, output: 200, cache_read: 50, cache_write: 0, cost_usd: 0.25 } }),
  )
  await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard(session, { usage: { input: 500, output: 100, cache_read: 0, cache_write: 0, cost_usd: 0.1 } }),
  )
  const [run] = await runsOf(claude.id)
  assert.equal(run!.tokens_input, '1500')
  assert.equal(Number(run!.cost_usd), 0.35)
  const lines = await owner<{ tokens: string; cost_usd: string; run_id: string }[]>`
    select tokens::text, cost_usd::text, run_id from task_spend where task_id = ${t.id} and deleted_at is null`
  assert.equal(lines.length, 1)
  assert.equal(lines[0]!.run_id, run!.id)
  assert.equal(lines[0]!.tokens, '1850')
  assert.equal(Number(lines[0]!.cost_usd), 0.35)
  // Past what one line may say in one turn: refused.
  assert.equal(
    (await send('POST', '/api/hooks/steps', claude.token, heard(session, { usage: { input: 2_000_000_000, output: 0 } }))).status,
    400,
  )
  void boss
})

test('a turn’s tokens sent with the end still reach the spend; tokens sent before the first bind wait for the run it opens', async () => {
  const { claude, task } = await setUp('HookSpendEnd')
  const t = await task('Subagent')
  const u = await task('Later bound')
  const spendOf = (task: string) =>
    owner<{ tokens: string; run_id: string }[]>`
      select tokens::text, run_id from task_spend where task_id = ${task} and deleted_at is null`

  // A subagent's last turn and its end come in one call (SubagentStop).
  const sub = 's-spend-parent:a3d784709449f012a'
  await send('POST', '/api/hooks/steps', claude.token, heard(sub, { bind: t.id }))
  const ended = await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard(sub, { end: true, usage: { input: 700, output: 300, cache_read: 0, cache_write: 0, cost_usd: 0.05 } }),
  )
  assert.equal(ended.status, 200, JSON.stringify(ended.body))
  const [run] = await runsOf(claude.id)
  assert.equal(run!.state, 'done')
  assert.equal(run!.tokens_input, '700')
  const lines = await spendOf(t.id)
  assert.equal(lines.length, 1)
  assert.deepEqual([lines[0]!.run_id, lines[0]!.tokens], [run!.id, '1000'])

  // A turn that ended before the session said its task: kept on the session.
  await send(
    'POST',
    '/api/hooks/steps',
    claude.token,
    heard('s-spend-early', { usage: { input: 40, output: 10, cache_read: 0, cache_write: 0, cost_usd: 0.01 } }),
  )
  assert.equal((await runsOf(claude.id)).length, 1)
  await send('POST', '/api/hooks/steps', claude.token, heard('s-spend-early', { bind: u.id }))
  const opened = (await runsOf(claude.id)).find((r) => r.object_id === u.id)!
  assert.equal(opened.tokens_input, '40')
  assert.equal(Number(opened.cost_usd), 0.01)
  assert.deepEqual(
    (await spendOf(u.id)).map((l) => [l.run_id, l.tokens]),
    [[opened.id, '50']],
  )
  const [left] = await owner<{ tokens_input: string }[]>`
    select tokens_input::text from agent_hook_session where agent_id = ${claude.id} and session = 's-spend-early'`
  assert.equal(left!.tokens_input, '0', 'added once, not again')
})

test('a turn spent after its run closed goes to that run within ten minutes; later, it waits on the session for the next run', async () => {
  const { claude, task } = await setUp('HookSpendLate')
  const t = await task('Long closed')
  const session = 's-spend-late'
  const turn = (input: number) => heard(session, { usage: { input, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0 } })
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { end: true }))
  const [run] = await runsOf(claude.id)
  assert.equal(run!.state, 'done')
  // Just closed: a turn that ends now was spent there.
  await send('POST', '/api/hooks/steps', claude.token, turn(100))
  assert.equal((await runsOf(claude.id))[0]!.tokens_input, '100')
  // Eleven minutes on: not added to a finished account, but kept for the next run.
  await owner`update agent_run set finished_at = now() - interval '11 minutes' where id = ${run!.id}`
  await send('POST', '/api/hooks/steps', claude.token, turn(40))
  assert.equal((await runsOf(claude.id))[0]!.tokens_input, '100')
  const [kept] = await owner<{ tokens_input: string }[]>`
    select tokens_input::text from agent_hook_session where agent_id = ${claude.id} and session = ${session}`
  assert.equal(kept!.tokens_input, '40')
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  const runs = await runsOf(claude.id)
  assert.equal(runs.length, 2)
  assert.deepEqual([runs[1]!.state, runs[1]!.tokens_input], ['running', '40'])
})

test('Stop on a hooked run is the status line’s Stop: the agent’s stop is written, the run ends stopped, and the hook hears it', async () => {
  const { boss, bobT, claude, task } = await setUp('HookStopRun')
  const t = await task('Long build')
  const session = 's-stop-run'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  const [run] = await runsOf(claude.id)

  // Rights unchanged: never the agent, never a token, never somebody it takes no work from.
  assert.equal((await send('POST', `/api/runs/${run!.id}/stop`, claude.token, {})).status, 403)
  assert.equal((await send('POST', `/api/runs/${run!.id}/stop`, bobT, {})).status, 403)
  assert.equal((await runsOf(claude.id))[0]!.state, 'running')

  const stopped = await send('POST', `/api/runs/${run!.id}/stop`, boss.token, {})
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body))
  assert.deepEqual(stopped.body, { ok: true, state: 'stopped' })
  const [after] = await runsOf(claude.id)
  assert.equal(after!.state, 'stopped')
  assert.equal(after!.stopped_by, boss.ctx.actorId)
  const [stop] = await owner<
    { stopped_by: string }[]
  >`select stopped_by from agent_stop where agent_id = ${claude.id} and object_id = ${t.id}`
  assert.equal(stop!.stopped_by, boss.ctx.actorId)

  // The hook hears it, after a tool and before one, in the words set_status says.
  const answer = (await send('POST', '/api/hooks/steps', claude.token, heard(session, { steps: [step('one more')] }))).body
  assert.equal(answer.stop, true)
  assert.equal(answer.by_name, 'Boss')
  assert.equal(typeof answer.at, 'string')
  assert.equal(answer.words, STOP_WORDS)
  assert.deepEqual((await send('GET', `/api/hooks/stop?session=${session}`, claude.token)).body, answer)
  // While it holds, its steps are dropped, and a bind there opens nothing.
  assert.equal((await pending(claude.id))[0]!.n, 0)
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  assert.equal((await runsOf(claude.id)).length, 1)
  // set_status there says it too.
  const said = await send('PUT', '/api/me/status', claude.token, { task_id: t.id, doing: 'still at it' })
  assert.equal((said.body.stopped as { by_name: string }).by_name, 'Boss')

  // A person's own press sets it going there again: the next bind opens a run.
  const mention = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: claude.id, label: 'Claude Code' } },
          { type: 'text', text: ' carry on' },
        ],
      },
    ],
  }
  assert.equal((await send('POST', `/api/tasks/${t.id}/comments`, boss.token, { body: mention })).status, 201)
  assert.equal((await owner`select 1 from agent_stop where agent_id = ${claude.id} and object_id = ${t.id}`).length, 0)
  assert.deepEqual((await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))).body, { stop: false })
  assert.equal((await runsOf(claude.id)).at(-1)!.state, 'running')
})

test('Stop on the status line closes the hooked run on that task stopped, with who', async () => {
  const { boss, claude, task } = await setUp('HookStopLine')
  const t = await task('Status line')
  const session = 's-stop-line'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  assert.equal((await send('PUT', '/api/me/status', claude.token, { task_id: t.id, doing: 'building' })).status, 200)
  const r = await send('POST', `/api/agents/${claude.id}/stop`, boss.token, { task_id: t.id })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const [run] = await runsOf(claude.id)
  assert.equal(run!.state, 'stopped')
  assert.equal(run!.stopped_by, boss.ctx.actorId)
  const answer = (await send('POST', '/api/hooks/steps', claude.token, heard(session))).body
  assert.equal(answer.stop, true)
  assert.equal(answer.words, STOP_WORDS)
})

test('the agent writes no run of its own directly: neither its columns nor its steps', async () => {
  const { boss, claude, task } = await setUp('HookDirect')
  const t = await task('Hands off')
  await send('POST', '/api/hooks/steps', claude.token, heard('s-direct', { bind: t.id }))
  const [run] = await runsOf(claude.id)
  const as = <T>(f: (tx: postgres.TransactionSql) => Promise<T>) =>
    withActor(claude.id, boss.workspaceId, f as never).then(
      () => 'went',
      () => 'refused',
    )
  // An update that names its run changes no row: its update is a runner's alone.
  await as((tx) => tx`update agent_run set state = 'done' where id = ${run!.id}`)
  await as((tx) => tx`update agent_run set stopped_by = null, object_id = ${crypto.randomUUID()} where id = ${run!.id}`)
  assert.equal((await runsOf(claude.id))[0]!.state, 'running')
  assert.equal((await runsOf(claude.id))[0]!.object_id, t.id)
  // Nor a run made, nor a step written, nor its sessions changed.
  assert.equal(
    await as(
      (tx) => tx`insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason, via, state)
                 values (${crypto.randomUUID()}, ${boss.workspaceId}, ${claude.id}, null, 'task', ${t.id}, 'self', 'hooks', 'running')`,
    ),
    'refused',
  )
  assert.equal(
    await as(
      (tx) =>
        tx`insert into agent_run_step (run_id, workspace_id, seq, kind, title) values (${run!.id}, ${boss.workspaceId}, 999, 'tool', 'forged')`,
    ),
    'refused',
  )
  assert.equal(await as((tx) => tx`update agent_hook_session set run_id = null, task_id = null where agent_id = ${claude.id}`), 'refused')
  assert.equal(
    await as(
      (tx) =>
        tx`insert into agent_hook_step (session_id, workspace_id, seq, kind, title) select id, workspace_id, 1, 'tool', 'x' from agent_hook_session`,
    ),
    'refused',
  )
  // And a runner's endpoints know no hooked run.
  assert.equal((await send('POST', `/api/runner/runs/${run!.id}/finish`, claude.token, { outcome: 'done' })).status, 403)
})

test('an agent that comes to be reached by runner ends its hooked runs, and its hooks are refused', async () => {
  const { boss, claude, task } = await setUp('HookReach')
  const t = await task('Moving')
  await send('POST', '/api/hooks/steps', claude.token, heard('s-reach', { bind: t.id }))
  const bossSession = (await startSession(boss.ctx.actorId, boss.workspaceId, {}, null)).access_token
  const moved = await send('PUT', `/api/agents/${claude.id}/reach`, bossSession, { reach: 'runner' })
  assert.ok(moved.status < 300, JSON.stringify(moved.body))
  const [run] = await runsOf(claude.id)
  assert.equal(run!.state, 'failed')
  assert.equal((await send('POST', '/api/hooks/steps', claude.token, heard('s-reach'))).status, 403)
})

test('a session stopped on its task stays there: its own set_status on another task neither moves it nor lifts the Stop', async () => {
  const { boss, claude, task } = await setUp('HookStayStopped')
  const t = await task('Stopped here')
  const u = await task('Somewhere else')
  const session = 's-stay'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  assert.equal((await send('POST', `/api/agents/${claude.id}/stop`, boss.token, { task_id: t.id })).status, 200)

  // set_status on another task, sent as a bind: still stopped, still at the first task, no run opened.
  const moved = await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: u.id, steps: [step('x')] }))
  assert.equal(moved.body.stop, true)
  assert.equal(moved.body.words, STOP_WORDS)
  assert.equal((await send('GET', `/api/hooks/stop?session=${session}`, claude.token)).body.stop, true)
  const [s] = await owner<{ task_id: string }[]>`
    select task_id from agent_hook_session where agent_id = ${claude.id} and session = ${session}`
  assert.equal(s!.task_id, t.id)
  assert.deepEqual(
    (await runsOf(claude.id)).map((r) => [r.object_id, r.state]),
    [[t.id, 'stopped']],
  )
  assert.equal((await pending(claude.id))[0]!.n, 0, 'its steps dropped while the stop holds')
})

test('a Stop on the parent’s task reaches its subagents: asked after a tool and before one', async () => {
  const { boss, claude, task } = await setUp('HookSubStop')
  const parentTask = await task('The parent’s')
  const subTask = await task('The subagent’s')
  const parent = 'f3b1c2d4-0000-4000-8000-0000000000aa'
  const sub = `${parent}:a3d784709449f012a`
  const unbound = `${parent}:a10ee3cbb3fbc8e16`
  await send('POST', '/api/hooks/steps', claude.token, heard(parent, { bind: parentTask.id }))
  await send('POST', '/api/hooks/steps', claude.token, heard(sub, { bind: subTask.id }))
  await send('POST', '/api/hooks/steps', claude.token, heard(unbound))
  assert.equal((await send('GET', `/api/hooks/stop?session=${encodeURIComponent(sub)}`, claude.token)).body.stop, false)

  assert.equal((await send('POST', `/api/agents/${claude.id}/stop`, boss.token, { task_id: parentTask.id })).status, 200)
  for (const s of [parent, sub, unbound]) {
    assert.equal((await send('GET', `/api/hooks/stop?session=${encodeURIComponent(s)}`, claude.token)).body.stop, true, s)
    const answer = (await send('POST', '/api/hooks/steps', claude.token, heard(s))).body
    assert.equal(answer.stop, true, s)
    assert.equal(answer.words, STOP_WORDS)
  }
  // The subagent's own run on its own task, going when the parent was stopped, ended stopped at its call, with who stopped the parent.
  const subRun = (await runsOf(claude.id)).find((r) => r.object_id === subTask.id)!
  assert.deepEqual([subRun.state, subRun.stopped_by], ['stopped', boss.ctx.actorId])
  // A subagent held by its parent's Stop opens nothing on another task either.
  await send('POST', '/api/hooks/steps', claude.token, heard(unbound, { bind: subTask.id }))
  assert.deepEqual(
    (await runsOf(claude.id)).filter((r) => r.state === 'running').map((r) => r.object_id),
    [],
    'nothing going under a stopped parent',
  )
})

test('a subagent working on its own task when its parent is stopped: its run ends stopped at its next call, its steps not kept', async () => {
  const { boss, claude, task } = await setUp('HookSubRunStop')
  const parentTask = await task('The parent’s')
  const subTask = await task('The subagent’s')
  const parent = 'f3b1c2d4-0000-4000-8000-0000000000ab'
  const sub = `${parent}:a3d784709449f012b`
  await send('POST', '/api/hooks/steps', claude.token, heard(parent, { bind: parentTask.id }))
  await send('POST', '/api/hooks/steps', claude.token, heard(sub, { bind: subTask.id, steps: [step('before')] }))
  const before = (await runsOf(claude.id)).find((r) => r.object_id === subTask.id)!
  assert.equal(before.state, 'running')
  assert.equal((await send('POST', `/api/agents/${claude.id}/stop`, boss.token, { task_id: parentTask.id })).status, 200)
  // The parent's run closed at the press; the subagent's is on another task, and goes on until it is heard from.
  assert.equal((await runsOf(claude.id)).find((r) => r.id === before.id)!.state, 'running')
  const answer = (await send('POST', '/api/hooks/steps', claude.token, heard(sub, { steps: [step('after')] }))).body
  assert.equal(answer.stop, true)
  const after = (await runsOf(claude.id)).find((r) => r.id === before.id)!
  assert.deepEqual([after.state, after.stopped_by], ['stopped', boss.ctx.actorId])
  assert.deepEqual(
    (await stepsOf(before.id)).map((x) => x.title),
    ['before'],
    'the step sent after the Stop is not the run’s',
  )
  assert.equal((await pending(claude.id))[0]!.n, 0)
})

test('a hundred sessions: the quietest quiet for an hour, with no run going, no Stop on its task and no subagent heard, makes room; when none may go, nothing opens', async () => {
  const { boss, claude, task } = await setUp('HookCap')
  const t = await task('Held')
  const free = await task('Going')
  await owner`
    insert into agent_hook_session (id, workspace_id, agent_id, session, machine, cli, heard_at)
    select gen_random_uuid(), ${boss.workspaceId}, ${claude.id}, 'cap-' || i, 'm', 'claude', now() - make_interval(mins => i)
    from generate_series(1, 100) i`
  // The quietest is stopped on its task; the next has a run going; the third may go.
  await send('POST', '/api/hooks/steps', claude.token, heard('cap-99', { bind: free.id }))
  await owner`update agent_hook_session set heard_at = now() - interval '99 minutes' where agent_id = ${claude.id} and session = 'cap-99'`
  await owner`update agent_hook_session set task_id = ${t.id} where agent_id = ${claude.id} and session = 'cap-100'`
  assert.equal((await send('POST', `/api/agents/${claude.id}/stop`, boss.token, { task_id: t.id })).status, 200)

  await send('POST', '/api/hooks/steps', claude.token, heard('cap-new', { bind: free.id }))
  const names = async () =>
    (await owner<{ session: string }[]>`select session from agent_hook_session where agent_id = ${claude.id}`).map((s) => s.session)
  const now = await names()
  assert.equal(now.length, 100)
  assert.ok(now.includes('cap-new'))
  assert.ok(now.includes('cap-100'), 'its Stop stays')
  assert.ok(now.includes('cap-99'), 'its run stays')
  assert.ok(!now.includes('cap-98'), 'the quietest that could go went')

  // The next quietest has a subagent heard a minute ago: it stays, and the one after it goes.
  await owner`update agent_hook_session set session = 'cap-97:a3d784709449f012a' where agent_id = ${claude.id} and session = 'cap-1'`
  await send('POST', '/api/hooks/steps', claude.token, heard('cap-new-2'))
  const then = await names()
  assert.equal(then.length, 100)
  assert.ok(then.includes('cap-97'), 'a parent whose subagent still works stays')
  assert.ok(!then.includes('cap-96'))
  assert.ok(then.includes('cap-new-2'))
  /* Its key is compared as text, not with `like`: an `_` in another session's id is no wildcard that would find a subagent it has not got. */
  await owner`update agent_hook_session set session = 'cap_95' where agent_id = ${claude.id} and session = 'cap-95'`
  await owner`update agent_hook_session set session = 'capX95:a10ee3cbb3fbc8e16' where agent_id = ${claude.id} and session = 'cap-2'`
  await send('POST', '/api/hooks/steps', claude.token, heard('cap-new-3'))
  assert.ok(!(await names()).includes('cap_95'), 'no subagent of its own, so it went')

  // Every one heard within the hour: somebody's terminals, none of which goes, and nothing new is kept.
  await owner`update agent_hook_session set heard_at = now() - interval '30 minutes', task_id = null where agent_id = ${claude.id}`
  assert.deepEqual((await send('POST', '/api/hooks/steps', claude.token, heard('cap-recent'))).body, { stop: false })
  assert.ok(!(await names()).includes('cap-recent'))
  assert.equal((await names()).length, 100)

  // Every one stopped on its task: nothing goes, and nothing new is kept.
  await owner`update agent_hook_session set task_id = ${t.id}, heard_at = now() - interval '2 hours' where agent_id = ${claude.id}`
  assert.deepEqual((await send('POST', '/api/hooks/steps', claude.token, heard('cap-refused'))).body, { stop: false })
  assert.ok(!(await names()).includes('cap-refused'))
})

test('a stop written while a run was going ends it at the next call, stopped with who', async () => {
  const { boss, claude, task } = await setUp('HookStopRace')
  const t = await task('Raced')
  const session = 's-race'
  await send('POST', '/api/hooks/steps', claude.token, heard(session, { bind: t.id }))
  const [p] = await owner<{ project_id: string }[]>`select project_id from task where id = ${t.id}`
  // As if the press landed while the run was opening: the stop row, the run still going.
  await owner`
    insert into agent_stop (agent_id, workspace_id, object_type, object_id, project_id, stopped_by)
    values (${claude.id}, ${boss.workspaceId}, 'task', ${t.id}, ${p!.project_id}, ${boss.ctx.actorId})`
  assert.equal((await runsOf(claude.id))[0]!.state, 'running')
  const answer = (await send('POST', '/api/hooks/steps', claude.token, heard(session, { steps: [step('one more')] }))).body
  assert.equal(answer.stop, true)
  const [run] = await runsOf(claude.id)
  assert.equal(run!.state, 'stopped')
  assert.equal(run!.stopped_by, boss.ctx.actorId)
  assert.equal((await stepsOf(run!.id)).length, 0, 'the step sent after it is not the run’s')
})

test('an agent taken off the project: its hooked run still stops on a press, and its next call ends one going', async () => {
  const { boss, project, claude, task } = await setUp('HookOffProject')
  const t = await task('Leaving')
  await send('POST', '/api/hooks/steps', claude.token, heard('s-off', { bind: t.id }))
  const [run] = await runsOf(claude.id)
  await owner`update project_member set deleted_at = now() where project_id = ${project} and actor_id = ${claude.id}`
  const stopped = await send('POST', `/api/runs/${run!.id}/stop`, boss.token, {})
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body))
  assert.deepEqual(stopped.body, { ok: true, state: 'stopped' })
  const [after] = await runsOf(claude.id)
  assert.equal(after!.state, 'stopped')
  assert.equal(after!.stopped_by, boss.ctx.actorId)

  // Back on the project, a run going; off it again, and its hook's next call ends it.
  await owner`update project_member set deleted_at = null where project_id = ${project} and actor_id = ${claude.id}`
  await owner`delete from agent_stop where agent_id = ${claude.id}`
  await send('POST', '/api/hooks/steps', claude.token, heard('s-off-2', { bind: t.id }))
  const going = (await runsOf(claude.id)).at(-1)!
  assert.equal(going.state, 'running')
  await owner`update project_member set deleted_at = now() where project_id = ${project} and actor_id = ${claude.id}`
  await send('POST', '/api/hooks/steps', claude.token, heard('s-off-2', { steps: [step('still here?')] }))
  assert.equal((await runsOf(claude.id)).at(-1)!.state, 'done')
})

test('a comment on a task with a hooked run going offers no restart: there is no runner to start it again', async () => {
  const { boss, claude, task } = await setUp('HookNoRestart')
  const t = await task('Comment')
  await send('POST', '/api/hooks/steps', claude.token, heard('s-restart', { bind: t.id }))
  const words = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Start over' }] }] }
  const r = await send('POST', `/api/tasks/${t.id}/comments`, boss.token, { body: words, agent_delivery: 'restart' })
  assert.equal(r.status, 403, JSON.stringify(r.body))
  assert.equal((await runsOf(claude.id))[0]!.state, 'running')
})

test('the hooks spend the person’s allowance with everything else of theirs: their twelve hundred spent, the hooks are refused', async () => {
  const { boss, claude } = await setUp('HookPerson')
  const fill = (key: string) => owner`
    insert into rate_window (key, window_start, hits)
    select ${key}, to_timestamp(floor(extract(epoch from now()) / 60) * 60 + m * 60), 1000000
      from (values (0), (1)) as next(m)
    on conflict (key, window_start) do update set hits = 1000000`
  assert.equal((await send('POST', '/api/hooks/steps', claude.token, heard('s-person'))).status, 200)
  try {
    // A bucket of the hooks' own for the person is not what they spend: filled, nothing changes.
    await fill(`h:a:${boss.ctx.actorId}`)
    assert.equal((await send('POST', '/api/hooks/steps', claude.token, heard('s-person'))).status, 200)
    // The connector's own, which their MCP calls and sessions spend: the hooks are refused with them.
    await fill(`a:${boss.ctx.actorId}`)
    assert.equal((await send('POST', '/api/hooks/steps', claude.token, heard('s-person'))).status, 429)
    assert.equal((await send('GET', '/api/hooks/stop?session=s-person', claude.token)).status, 429)
  } finally {
    await owner`delete from rate_window where key in (${`a:${boss.ctx.actorId}`}, ${`h:a:${boss.ctx.actorId}`})`
  }
})

test('the hooks spend an allowance of their own, under the agent’s token, beside its MCP’s', () => {
  const agent = { tokenId: 'tok-1', agent: true } as AuthContext
  assert.equal(hookBucket(agent, '/api/hooks/steps'), 'h:t:tok-1')
  assert.equal(hookBucket(agent, '/api/hooks/stop'), 'h:t:tok-1')
  assert.equal(hookBucket(agent, '/api/tasks/x/comments'), null)
  assert.equal(hookBucket({ tokenId: 'tok-2', agent: false } as AuthContext, '/api/hooks/steps'), null)
  assert.equal(hookBucket({ agent: true } as AuthContext, '/api/hooks/steps'), null)
})
