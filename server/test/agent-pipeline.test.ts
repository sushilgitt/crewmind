import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { PASSES_MOST } from '../src/notify.js'
import { startSession } from '../src/auth/flows.js'
import { addPerson, closeDb, makeOwner, makeProject, severalOn } from './helpers.js'

/*
 * A pipeline of lists. A task moved into a list an agent takes is given to that agent
 * whoever is on it; the agent that moved it and the other lists' agents come
 * off, people stay; an agent's move carries its chain rather than adding a
 * hop, and is counted on the task — eight, then the people are asked.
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
const deliveries = async (agent: string) => [
  ...(await owner<{ event: string; object_id: string; chain: string | null }[]>`
    select d.event, d.payload->>'object_id' as object_id, d.payload->>'chain' as chain
    from webhook_delivery d join webhook w on w.id = d.webhook_id
    where w.agent_id = ${agent} order by d.created_at, d.id`),
]
const onIt = async (task: string) => (await owner<{ ids: string[] }[]>`select assignee_ids as ids from task where id = ${task}`)[0]!.ids
const passQuestions = async (task: string) => [
  ...(await owner<{ id: string; author_id: string; stops_chain: boolean; asked: string[] }[]>`
    select id, author_id, stops_chain, asked from comment
    where object_id = ${task} and stops_passes and deleted_at is null order by created_at`),
]

type Agent = { id: string; token: string }

async function setUp(name: string, agents: string[]) {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, name)
  const made: Agent[] = []
  for (const a of agents) {
    const r = await send('POST', '/api/agents', boss.token, { name: a, project_ids: [project], reach: 'webhook', url: HOOK })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    made.push({ id: r.body.agent_id as string, token: r.body.token as string })
  }
  const list = async (n: string, agent?: Agent) => {
    const id = (await send('POST', `/api/projects/${project}/lists`, boss.token, { name: n })).body.id as string
    if (agent) assert.equal((await send('PATCH', `/api/lists/${id}`, boss.token, { agent_id: agent.id })).status, 200)
    return id
  }
  return { boss, project, agents: made, list }
}

test('a task goes down four lists of agents, each handing it to the next: the third and fourth are not refused, and the one before comes off', async () => {
  const { boss, project, agents, list } = await setUp('Pipeline', ['Researcher', 'Coder', 'Reviewer', 'Checker'])
  const [researcher, coder, reviewer, checker] = agents as [Agent, Agent, Agent, Agent]
  const research = await list('Research', researcher)
  const coding = await list('Coding', coder)
  const review = await list('Review', reviewer)
  const checks = await list('Checks', checker)
  const done = (await send('POST', `/api/projects/${project}/lists`, boss.token, { name: 'Done', icon: 'done', finishes: true })).body
    .id as string

  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Ship the export', list_id: research })
  const task = t.body.id as string
  assert.deepEqual(await onIt(task), [researcher.id])

  // Each agent moves it on: the next is given it and woken, the mover comes off.
  const steps: [Agent, string, Agent][] = [
    [researcher, coding, coder],
    [coder, review, reviewer],
    [reviewer, checks, checker],
  ]
  for (const [mover, into, next] of steps) {
    const moved = await send('PATCH', `/api/tasks/${task}`, mover.token, { list_id: into })
    assert.equal(moved.status, 200, JSON.stringify(moved.body))
    assert.deepEqual(await onIt(task), [next.id], 'the next agent has it, alone')
    const got = await deliveries(next.id)
    assert.equal(got.length, 1, `${into}: the next agent is woken once`)
    // Carried, not one more: the chain of three never stops a pipeline.
    assert.equal(got[0]!.chain, '1')
  }

  // The last moves it to Done: nothing more is given, nobody is woken.
  assert.equal((await send('PATCH', `/api/tasks/${task}`, checker.token, { list_id: done })).status, 200)
  assert.deepEqual(await onIt(task), [checker.id])
  for (const a of agents) assert.ok((await deliveries(a.id)).length <= 1)

  // And the feed says who it went to.
  const [line] = await owner<{ meta: Record<string, unknown> }[]>`
    select meta from activity_event where object_id = ${task} and action = 'task.update' and meta ? 'given_to'
    order by at desc limit 1`
  assert.equal(line?.meta.given_to, 'Checker')
})

test('a coder and a reviewer passing a task back and forth are stopped after eight passes, and the people asked; Let them go on gives it on and starts the count again', async () => {
  const { boss, project, agents, list } = await setUp('PingPong', ['Coder', 'Reviewer'])
  const [coder, reviewer] = agents as [Agent, Agent]
  const coding = await list('Coding', coder)
  const review = await list('Review', reviewer)
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Never agreed', list_id: coding })
  const task = t.body.id as string

  // Eight passes go through.
  let mover = coder
  for (let i = 0; i < PASSES_MOST; i++) {
    const into = mover === coder ? review : coding
    const next = mover === coder ? reviewer : coder
    const r = await send('PATCH', `/api/tasks/${task}`, mover.token, { list_id: into })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.deepEqual(await onIt(task), [next.id], `pass ${i + 1}`)
    mover = next
  }
  const before = (await deliveries(coder.id)).length + (await deliveries(reviewer.id)).length
  assert.equal(before, PASSES_MOST + 1, 'the first giving and eight passes')
  assert.deepEqual(await passQuestions(task), [])

  // The ninth is moved and not given: nobody comes on or off, nobody is woken.
  const holder = mover
  const ninth = await send('PATCH', `/api/tasks/${task}`, holder.token, { list_id: holder === coder ? review : coding })
  assert.equal(ninth.status, 200, JSON.stringify(ninth.body))
  assert.deepEqual(await onIt(task), [holder.id])
  assert.equal((await deliveries(coder.id)).length + (await deliveries(reviewer.id)).length, before)
  const [q, ...more] = await passQuestions(task)
  assert.ok(q, 'the people are asked on the task')
  assert.equal(more.length, 0)
  assert.equal(q.stops_chain, true)
  assert.equal(q.author_id, holder.id)
  assert.ok(q.asked.includes(boss.ctx.actorId), 'whoever connected the agents is asked')

  // Moving it back again asks nothing twice.
  await send('PATCH', `/api/tasks/${task}`, holder.token, { list_id: holder === coder ? coding : review })
  await send('PATCH', `/api/tasks/${task}`, holder.token, { list_id: holder === coder ? review : coding })
  assert.equal((await passQuestions(task)).length, 1)

  // Let them go on: the list's agent is given it, as the person's own move.
  const [where] = await owner<{ list_id: string }[]>`select list_id from task where id = ${task}`
  const taker = where!.list_id === review ? reviewer : coder
  const answered = await send('PUT', `/api/comments/${q.id}/answer`, boss.token, { choice: 0 })
  assert.equal(answered.status, 200, JSON.stringify(answered.body))
  assert.ok((await onIt(task)).includes(taker.id))
  const last = (await deliveries(taker.id)).at(-1)!
  assert.equal(last.chain, '0', 'the person’s own giving')

  // And the count started again: the agents pass it on once more.
  const other = taker === coder ? reviewer : coder
  const again = await send('PATCH', `/api/tasks/${task}`, taker.token, { list_id: taker === coder ? review : coding })
  assert.equal(again.status, 200)
  assert.deepEqual(await onIt(task), [other.id])
})

test('people stay: beside each agent where a task may have several, and the task left as it was where it may have one', async () => {
  const { boss, project, agents, list } = await setUp('People', ['Coder', 'Reviewer'])
  const [coder, reviewer] = agents as [Agent, Agent]
  const coding = await list('Coding', coder)
  const review = await list('Review', reviewer)

  // One person a task: a person on it keeps it, and the agent is not given it.
  const mine = await send('POST', `/api/projects/${project}/tasks`, boss.token, {
    title: 'Mine',
    list_id: coding,
    assignee_ids: [boss.ctx.actorId],
  })
  const moved = await send('PATCH', `/api/tasks/${mine.body.id as string}`, boss.token, { list_id: review })
  assert.equal(moved.status, 200, JSON.stringify(moved.body))
  assert.deepEqual(await onIt(mine.body.id as string), [boss.ctx.actorId])
  assert.equal((await deliveries(reviewer.id)).length, 0)

  // Several: the person stays beside each agent in turn.
  await severalOn(project)
  const paired = await send('POST', `/api/projects/${project}/tasks`, boss.token, {
    title: 'Paired',
    list_id: coding,
    assignee_ids: [boss.ctx.actorId, coder.id],
  })
  const task = paired.body.id as string
  assert.equal((await send('PATCH', `/api/tasks/${task}`, coder.token, { list_id: review })).status, 200)
  assert.deepEqual(await onIt(task), [boss.ctx.actorId, reviewer.id])
  // A person moving it back takes the reviewer off as the reviewer would have.
  assert.equal((await send('PATCH', `/api/tasks/${task}`, boss.token, { list_id: coding })).status, 200)
  assert.deepEqual(await onIt(task), [boss.ctx.actorId, coder.id])
  assert.equal((await deliveries(coder.id)).at(-1)!.chain, '0')

  // A move that says who is that answer, whatever the list.
  assert.equal((await send('PATCH', `/api/tasks/${task}`, boss.token, { list_id: review, assignee_ids: [boss.ctx.actorId] })).status, 200)
  assert.deepEqual(await onIt(task), [boss.ctx.actorId])
})

test('refusals: an agent that takes no work from the mover is not given it, a stopped agent is not woken by a pass, and another workspace’s agent is never a list’s', async () => {
  const { boss, project, agents, list } = await setUp('Refusals', ['Reviewer'])
  const [reviewer] = agents as [Agent]
  const review = await list('Review', reviewer)
  const todo = await list('Todo')

  // Somebody else's agent moves a task into the list of an agent that takes
  // work from its connector alone: the task arrives with nobody new on it.
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], ['task.create', 'edit.any'])
  assert.equal((await send('PATCH', `/api/people/${bob.actorId}`, boss.token, { may_connect_agents: true })).status, 200)
  const bobT = (await startSession(bob.actorId, boss.workspaceId, {}, null)).access_token
  const bobs = await send('POST', '/api/agents', bobT, { name: 'Bob’s coder', project_ids: [project], reach: 'webhook', url: HOOK })
  assert.equal(bobs.status, 201, JSON.stringify(bobs.body))
  const strangerTask = await send('POST', `/api/projects/${project}/tasks`, bobT, {
    title: 'From Bob’s side',
    list_id: todo,
    assignee_ids: [bobs.body.agent_id],
  })
  const s = strangerTask.body.id as string
  assert.equal((await send('PATCH', `/api/tasks/${s}`, bobs.body.token as string, { list_id: review })).status, 200)
  assert.deepEqual(await onIt(s), [bobs.body.agent_id])
  assert.equal((await deliveries(reviewer.id)).length, 0)

  // Stopped on a task by a person, the reviewer is given it by a pass but
  // not woken: an agent's hand-off does not let a stop go.
  const coder = await send('POST', '/api/agents', boss.token, { name: 'Coder', project_ids: [project], reach: 'webhook', url: HOOK })
  const coderT = coder.body.token as string
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Stopped here', list_id: todo })
  const task = t.body.id as string
  assert.equal((await send('POST', `/api/agents/${reviewer.id}/stop`, boss.token, { task_id: task })).status, 200)
  assert.equal((await send('PATCH', `/api/tasks/${task}`, coderT, { list_id: review })).status, 200)
  assert.deepEqual(await onIt(task), [reviewer.id])
  assert.equal((await deliveries(reviewer.id)).filter((d) => d.event === 'agent.assigned').length, 0)
  const [stop] = await owner`select 1 from agent_stop where agent_id = ${reviewer.id} and object_id = ${task}`
  assert.ok(stop, 'the stop holds')

  // Another workspace's agent can never be a list's, whoever writes it.
  const other = await setUp('Elsewhere', ['Theirs'])
  await assert.rejects(owner`update task_list set agent_id = ${other.agents[0]!.id} where id = ${review}`, /agent of its workspace/)
  // And the count answers nothing about another workspace's task.
  const theirs = await send('POST', `/api/projects/${other.project}/tasks`, other.boss.token, { title: 'Theirs' })
  const [n] = await owner<{ n: number }[]>`select task_passes(${theirs.body.id as string}) as n`
  assert.equal(n!.n, 0)
})

/*
 * The review's first finding (migration 410): an agent that makes a task and
 * moves it into another agent's list was handed nothing, so its move carries
 * nothing — it is a hop like any, and refused past three. Two agents doing
 * that in turn passed work back and forth at chain 2 for ever.
 */
test('making a task and moving it into another agent’s list is a hop, not a pass: two agents doing it in turn are stopped by the chain of three', async () => {
  const { boss, project, agents, list } = await setUp('MakeAndMove', ['Alpha', 'Beta'])
  const [a, b] = agents as [Agent, Agent]
  const inbox = await list('Inbox')
  const toA = await list('Alpha’s', a)
  const toB = await list('Beta’s', b)
  const make = async (as: Agent, title: string, extra: Record<string, unknown> = {}) => {
    const r = await send('POST', `/api/projects/${project}/tasks`, as.token, { title, list_id: inbox, ...extra })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body.id as string
  }
  // A person starts Alpha, at 0; then Alpha and Beta hand each other work
  // directly, at 1 and 2 — Alpha's next hand-off would be the third.
  assert.equal(
    (await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Start', list_id: inbox, assignee_ids: [a.id] })).status,
    201,
  )
  await make(a, 'One', { assignee_ids: [b.id] })
  await make(b, 'Two', { assignee_ids: [a.id] })
  assert.deepEqual(
    (await deliveries(a.id)).map((d) => d.chain),
    ['0', '2'],
  )

  // Alpha makes tasks and moves them into Beta's list: each is a third hop,
  // so Beta is given them and not woken, and the people are asked.
  const made: string[] = []
  for (let i = 0; i < 4; i++) {
    const t = await make(a, `Made ${i}`)
    made.push(t)
    const m = await send('PATCH', `/api/tasks/${t}`, a.token, { list_id: toB })
    assert.equal(m.status, 200, JSON.stringify(m.body))
  }
  const toBeta = (await deliveries(b.id)).filter((d) => made.includes(d.object_id))
  assert.deepEqual(toBeta, [], 'none of Alpha’s made-and-moved tasks wakes Beta')
  const [asked] = await owner<{ n: number }[]>`
    select count(*)::int as n from comment where object_id = any(${made}::uuid[]) and stops_chain and deleted_at is null`
  assert.ok(asked!.n >= 1, 'the people are asked')

  // Beta, at 2, may still hand one on — a second hop — and nothing it does
  // goes past two; Alpha cannot answer in kind.
  const fromB = await make(b, 'From Beta')
  assert.equal((await send('PATCH', `/api/tasks/${fromB}`, b.token, { list_id: toA })).status, 200)
  const all = [...(await deliveries(a.id)), ...(await deliveries(b.id))]
  assert.ok(
    all.every((d) => d.chain === null || Number(d.chain) <= 2),
    JSON.stringify(all.map((d) => d.chain)),
  )
  void toA
})

test('a pass after an unblocked wake or an answer is still counted: only a person handing the task on starts the count again', async () => {
  const { boss, project, agents, list } = await setUp('StillCounted', ['Coder', 'Reviewer'])
  const [coder, reviewer] = agents as [Agent, Agent]
  const coding = await list('Coding', coder)
  const review = await list('Review', reviewer)
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Round and round', list_id: coding })
  const task = t.body.id as string
  let mover = coder
  for (let i = 0; i < PASSES_MOST; i++) {
    assert.equal((await send('PATCH', `/api/tasks/${task}`, mover.token, { list_id: mover === coder ? review : coding })).status, 200)
    mover = mover === coder ? reviewer : coder
  }
  // A person finishes something it waited on: the agent on it is woken at
  // 0, of kind `unblocked` — the clock's chain, not a person stepping in.
  const blocker = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Blocker', list_id: coding })
  assert.ok((await send('POST', `/api/tasks/${task}/blocked-by`, boss.token, { task_id: blocker.body.id })).status < 300)
  assert.equal((await send('PATCH', `/api/tasks/${blocker.body.id as string}`, boss.token, { completed: true })).status, 200)
  const [woke] = await owner<{ kind: string; chain: number }[]>`
    select kind, chain from notification where actor_id = ${mover.id} and object_id = ${task} order by created_at desc limit 1`
  assert.deepEqual(woke, { kind: 'unblocked', chain: 0 })

  // Its next pass is the ninth still: not given.
  const ninth = await send('PATCH', `/api/tasks/${task}`, mover.token, { list_id: mover === coder ? review : coding })
  assert.equal(ninth.status, 200)
  assert.deepEqual(await onIt(task), [mover.id])
  assert.equal((await passQuestions(task)).length, 1)
})

test('a read-only agent takes no step: a task moved into its list stays with whoever has it, and the list says why', async () => {
  const { boss, project, agents, list } = await setUp('ReadOnlyStep', ['Coder'])
  const [coder] = agents as [Agent]
  const reader = await send('POST', '/api/agents', boss.token, {
    name: 'Reader',
    project_ids: [project],
    reach: 'webhook',
    url: HOOK,
    read_only: true,
  })
  assert.equal(reader.status, 201, JSON.stringify(reader.body))
  const readerId = reader.body.agent_id as string
  const coding = await list('Coding', coder)
  const reading = await list('Reading', { id: readerId, token: '' })
  const t = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Look only', list_id: coding })
  const task = t.body.id as string
  assert.deepEqual(await onIt(task), [coder.id])

  assert.equal((await send('PATCH', `/api/tasks/${task}`, coder.token, { list_id: reading })).status, 200)
  assert.deepEqual(await onIt(task), [coder.id], 'not given, and the coder keeps it')
  assert.deepEqual(await deliveries(readerId), [])
  // Made there by a person, with nobody chosen: nobody either.
  const made = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Made there', list_id: reading })
  assert.deepEqual(await onIt(made.body.id as string), [])

  const lists = (await send('GET', `/api/projects/${project}/lists`, boss.token)).body.lists as { id: string; agent_read_only?: boolean }[]
  assert.equal(lists.find((l) => l.id === reading)?.agent_read_only, true)
  assert.equal(lists.find((l) => l.id === coding)?.agent_read_only, false)
})
