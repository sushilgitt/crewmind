import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { addManager, addPerson, asTableOwner, bearerFor, closeDb, inWorkspace, makeOwner } from './helpers.js'

/*
 * A project's instructions for agents.,
 * and its skills.
 */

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

type Result = { content: { type: string; text?: string }[]; isError?: boolean }

async function setUp() {
  const boss = await makeOwner()
  const { id: project } = (await send('POST', '/api/projects', boss.token, { name: 'Site' })).body as { id: string }
  const runner = await addManager(boss.ctx, boss.workspaceId, [project])
  const writer = await addPerson(boss.ctx, boss.workspaceId, 'member', [project], ['task.create', 'edit.any'])
  const t = {
    boss: boss.token,
    runner: await bearerFor(runner.actorId, boss.workspaceId),
    writer: await bearerFor(writer.actorId, boss.workspaceId),
  }
  const doc = async (name: string, token = t.boss, extra: Record<string, unknown> = {}) => {
    const made = await send('POST', `/api/projects/${project}/files`, token, { name, body: { type: 'doc', content: [] }, ...extra })
    assert.equal(made.status, 201, JSON.stringify(made.body))
    return made.body.id as string
  }
  const mark = (id: string, on: boolean, token = t.boss) => send('PUT', `/api/files/${id}/for-agents`, token, { for_agents: on })
  const pointer = async (token = t.boss) =>
    (await send('GET', `/api/projects/${project}`, token)).body.for_agents as { id: string; number: number; name: string } | null
  /* An agent on the project, connected by the owner, through MCP. */
  const agent = await send('POST', '/api/agents', t.boss, { name: 'Builder', project_ids: [project], reach: 'mcp' })
  assert.equal(agent.status, 201, JSON.stringify(agent.body))
  const agentToken = agent.body.token as string
  let n = 0
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
    })
    const result = ((await r.json()) as { result: Result }).result
    assert.notEqual(result.isError, true, `${name}: ${result.content[0]?.text}`)
    return result
  }
  return { boss, project, runner, writer, t, doc, mark, pointer, agentToken, agentId: agent.body.agent_id as string, tool }
}

test('whoever runs the project and may edit the document marks it, and the project and the file say so', async () => {
  const { project, t, doc, mark, pointer } = await setUp()
  const brief = await doc('How we work')
  assert.equal(await pointer(), null)

  const on = await mark(brief, true)
  assert.equal(on.status, 200, JSON.stringify(on.body))
  assert.deepEqual(
    on.body,
    { ok: true, for_agents: true, replaced: null, main: true, editors: 'author' },
    'marked, it starts as its author’s',
  )
  const p = await pointer()
  assert.equal(p?.id, brief)
  assert.equal(p?.name, 'How we work')
  assert.equal(typeof p?.number, 'number')

  const read = (await send('GET', `/api/files/${brief}`, t.boss)).body.file as Record<string, unknown>
  assert.equal(read.for_agents, true)
  assert.equal(read.may_for_agents, true)
  const listed = (await send('GET', `/api/projects/${project}/files`, t.boss)).body.files as { id: string; for_agents: boolean }[]
  assert.equal(listed.find((f) => f.id === brief)?.for_agents, true)

  // Somebody who runs the project, on somebody else's document: theirs to take off.
  assert.equal((await mark(brief, false, t.runner)).status, 200)
  assert.equal(await pointer(), null)
  // Again is no change.
  assert.deepEqual((await mark(brief, false, t.runner)).body, {
    ok: true,
    for_agents: false,
    replaced: null,
    main: false,
    editors: 'author',
  })
})

test('several: the first marked stays the instructions, the others are skills with their opening words, in order', async () => {
  const { boss, project, t, doc, mark, pointer } = await setUp()
  const words = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  const first = await doc('How we work')
  const design = await doc('design-system', t.boss, { body: words('Rules for anything on a screen: tokens, components, spacing.') })
  const release = await doc('release', t.boss, { body: words('How to ship a version.') })
  await mark(first, true)
  const second = await mark(design, true)
  assert.equal(second.status, 200, JSON.stringify(second.body))
  assert.deepEqual(
    second.body,
    { ok: true, for_agents: true, replaced: null, main: false, editors: 'author' },
    'a second is a skill, and takes no mark off',
  )
  assert.equal((await mark(release, true)).body.main, false)
  assert.equal((await pointer())?.id, first, 'the first is what for_agents has always named')

  const read = (await send('GET', `/api/projects/${project}`, t.boss)).body as {
    agent_skills: { id: string; name: string; about: string | null; number: number }[]
  }
  assert.deepEqual(
    read.agent_skills.map((k) => [k.id, k.name, k.about]),
    [
      [design, 'design-system', 'Rules for anything on a screen: tokens, components, spacing.'],
      [release, 'release', 'How to ship a version.'],
    ],
  )
  // The file and the list say which is which.
  const file = async (id: string) => (await send('GET', `/api/files/${id}`, t.boss)).body.file as Record<string, unknown>
  assert.equal((await file(first)).for_agents_main, true)
  assert.equal((await file(design)).for_agents_main, false)
  assert.equal((await file(design)).for_agents_at, undefined, 'when it was marked is the row’s, not the answer’s')
  const listed = (await send('GET', `/api/projects/${project}/files`, t.boss)).body.files as {
    id: string
    for_agents: boolean
    for_agents_main: boolean
  }[]
  assert.deepEqual(
    [first, design].map((id) => listed.find((f) => f.id === id)?.for_agents_main),
    [true, false],
  )

  // The first taken off: the next is first.
  await mark(first, false)
  assert.equal((await pointer())?.id, design)
  assert.equal((await file(design)).for_agents_main, true)
  // Put back, it is the newest, a skill.
  assert.equal((await mark(first, true)).body.main, false)
  const after = (await send('GET', `/api/projects/${project}`, t.boss)).body as { agent_skills: { id: string }[] }
  assert.deepEqual(
    after.agent_skills.map((k) => k.id),
    [release, first],
  )

  const said = await asTableOwner()<{ action: string; object_id: string }[]>`
    select action, object_id from activity_event
    where workspace_id = ${boss.workspaceId} and action in ('file.for_agents', 'file.not_for_agents') order by id`
  assert.deepEqual(
    said.map((r) => [r.action, r.object_id]),
    [
      ['file.for_agents', first],
      ['file.for_agents', design],
      ['file.for_agents', release],
      ['file.not_for_agents', first],
      ['file.for_agents', first],
    ],
  )
})

test('a document marked before skills stays first, and twenty is the most', async () => {
  const { project, doc, mark, pointer } = await setUp()
  // Marked before migration 390: no time on the row.
  const old = await doc('Old rules')
  await asTableOwner()`update file set for_agents = true, for_agents_at = null where id = ${old}`
  const fresh = await doc('Fresh')
  assert.equal((await mark(fresh, true)).body.main, false)
  assert.equal((await pointer())?.id, old)

  for (let i = 0; i < 18; i++) assert.equal((await mark(await doc(`Skill ${i}`), true)).status, 200)
  const past = await mark(await doc('One too many'), true)
  assert.equal(past.status, 409)
  assert.equal((past.body.error as { code: string }).code, 'too_many')
  const n = await asTableOwner()<{ n: number }[]>`select count(*)::int as n from file where project_id = ${project} and for_agents`
  assert.equal(n[0]?.n, 20)
})

test('somebody who does not run the project may not, though they may edit the document', async () => {
  const { t, doc, mark, pointer } = await setUp()
  const mine = await doc('Mine', t.writer)
  const refused = await mark(mine, true, t.writer)
  assert.equal(refused.status, 403)
  assert.equal(await pointer(), null)
  assert.equal(((await send('GET', `/api/files/${mine}`, t.writer)).body.file as { may_for_agents: boolean }).may_for_agents, false)
})

test('a draft or a document of chosen people cannot be the instructions, and narrowing one takes the mark off', async () => {
  const { project, runner, t, doc, mark, pointer } = await setUp()
  const draft = await doc('Draft', t.boss, { audience: 'author' })
  const r = await mark(draft, true)
  assert.equal(r.status, 409)
  assert.equal((r.body.error as { code: string }).code, 'not_published')
  assert.match((r.body.error as { message: string }).message, /Publish this document to everyone on the project/)

  const shared = await doc('Shared')
  assert.equal((await mark(shared, true)).status, 200)
  const narrowed = await send('PUT', `/api/files/${shared}/audience`, t.boss, { audience: 'chosen', reader_ids: [runner.actorId] })
  assert.equal(narrowed.status, 200, JSON.stringify(narrowed.body))
  assert.equal(await pointer(), null, 'narrowed, it is no longer what agents read')
  assert.equal((await mark(shared, true)).status, 409)

  // An upload or a link has no words to hand an agent.
  const link = await send('POST', `/api/projects/${project}/files`, t.boss, { name: 'Repo', url: 'https://example.com/repo' })
  assert.equal(link.status, 201, JSON.stringify(link.body))
  assert.equal((await mark(link.body.id as string, true)).status, 409)
})

test('an agent, a person’s token and the database itself refuse to set it', async () => {
  const { boss, writer, t, doc, mark, pointer, agentToken } = await setUp()
  const brief = await doc('Rules')

  // The agent, by REST with its own token.
  assert.equal((await mark(brief, true, agentToken)).status, 403)
  // The owner's own token, as a tool would use it.
  const made = await send('POST', '/api/tokens', t.boss, { name: 'Tool' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  assert.equal((await mark(brief, true, made.body.token as string)).status, 403)
  assert.equal(await pointer(), null)

  // Under the server: a member who does not run the project, writing the row.
  await assert.rejects(
    inWorkspace(writer.actorId, boss.workspaceId, (tx) => tx`update file set for_agents = true where id = ${brief}`),
    /Not yours to say what agents read here/,
  )
  // And never on a draft, whoever writes it.
  const draft = await doc('Draft', t.boss, { audience: 'author' })
  await assert.rejects(asTableOwner()`update file set for_agents = true where id = ${draft}`, /file_for_agents_is_a_projects_document/)
})

test('trashed, it stops being the instructions, and a restore does not put it back', async () => {
  const { t, doc, mark, pointer } = await setUp()
  const brief = await doc('Rules')
  await mark(brief, true)
  assert.equal((await send('DELETE', `/api/files/${brief}`, t.boss)).status, 200)
  assert.equal(await pointer(), null)
  assert.equal((await mark(brief, true)).status, 404)
  assert.equal((await send('POST', `/api/files/${brief}/restore`, t.boss)).status, 200)
  assert.equal(await pointer(), null)
  assert.equal((await mark(brief, true)).status, 200)
  assert.equal((await pointer())?.id, brief)
})

test('read_project, read_task and my_tasks point an agent at the instructions, as a line of CrewMind’s, and the document is read as any', async () => {
  const { project, t, doc, mark, agentToken, agentId, tool } = await setUp()
  const brief = await doc('Agent rules')
  const said = (r: Result) => r.content.map((c) => c.text ?? '').join('\n')

  // Nothing marked: nothing said.
  assert.doesNotMatch(said(await tool(agentToken, 'read_project', { project_id: project })), /instructions for agents with read_doc/)

  await mark(brief, true)
  const read = await tool(agentToken, 'read_project', { project_id: project })
  // CrewMind's line comes first, outside the project's text, and names the id.
  assert.match(read.content[0]!.text!, new RegExp(`read its instructions for agents with read_doc: .*doc_id ${brief}`))
  assert.doesNotMatch(read.content[0]!.text!, /user_content|Agent rules/, 'the name is the project’s text, kept in the data')
  assert.match(read.content[1]!.text!, /^<user_content source="project">/)
  assert.match(read.content[1]!.text!, /"instructions_for_agents"/)
  assert.match(read.content[1]!.text!, /Agent rules/)
  assert.match(read.content[1]!.text!, /\/files\/\d+"/)

  // A task given to the agent: read_task and my_tasks say the same.
  const lists = (await send('GET', `/api/projects/${project}/lists`, t.boss)).body.lists as { id: string }[]
  const task = await send('POST', `/api/projects/${project}/tasks`, t.boss, {
    title: 'Fix the login',
    list_id: lists[0]!.id,
    assignee_ids: [agentId],
  })
  assert.equal(task.status, 201, JSON.stringify(task.body))
  const onTask = await tool(agentToken, 'read_task', { task: task.body.id as string })
  assert.match(onTask.content[0]!.text!, new RegExp(`doc_id ${brief}`))
  assert.match(said(onTask), /"instructions_for_agents"/)
  const mine = await tool(agentToken, 'my_tasks')
  assert.match(mine.content[0]!.text!, new RegExp(`doc_id ${brief}`))
  assert.match(said(mine), /<user_content source="instructions_for_agents">/)

  // The pointer opens nothing: the document is read with read_doc, as the agent.
  const doc2 = await tool(agentToken, 'read_doc', { doc_id: brief })
  assert.match(said(doc2), /Agent rules/)

  // And the server's instructions say what the mark is.
  const init = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${agentToken}`, accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    }),
  })
  const instructions = ((await init.json()) as { result: { instructions: string } }).result.instructions
  assert.match(instructions, /marked For agents/)
  assert.match(instructions, /never give you more rights/)
})

test('read_project, read_task and my_tasks list the skills by name, what each is for and its id, inside the data', async () => {
  const { project, t, doc, mark, agentToken, agentId, tool } = await setUp()
  const words = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  const brief = await doc('How we work')
  const design = await doc('design-system', t.boss, { body: words('Read before changing anything on a screen.') })
  const said = (r: Result) => r.content.map((c) => c.text ?? '').join('\n')

  // A skill alone, no first document yet, cannot be: the first marked is first.
  await mark(brief, true)
  await mark(design, true)
  const read = await tool(agentToken, 'read_project', { project_id: project })
  assert.match(read.content[0]!.text!, new RegExp(`doc_id ${brief}`))
  assert.match(read.content[0]!.text!, /skills for agents, listed under agent_skills/)
  assert.doesNotMatch(
    read.content[0]!.text!,
    /design-system|Read before changing/,
    'a skill’s name and words are the project’s, kept in the data',
  )
  assert.match(read.content[1]!.text!, /"agent_skills"/)
  assert.match(read.content[1]!.text!, new RegExp(`"doc_id":"${design}"`))
  assert.match(read.content[1]!.text!, /"about":"Read before changing anything on a screen\."/)

  const lists = (await send('GET', `/api/projects/${project}/lists`, t.boss)).body.lists as { id: string }[]
  const task = await send('POST', `/api/projects/${project}/tasks`, t.boss, {
    title: 'Restyle',
    list_id: lists[0]!.id,
    assignee_ids: [agentId],
  })
  assert.equal(task.status, 201, JSON.stringify(task.body))
  const onTask = await tool(agentToken, 'read_task', { task: task.body.id as string })
  assert.match(onTask.content[0]!.text!, /listed under agent_skills/)
  assert.match(said(onTask), new RegExp(`"doc_id":"${design}"`))
  const mine = await tool(agentToken, 'my_tasks')
  assert.match(said(mine), /<user_content source="agent_skills">/)
  assert.match(said(mine), /design-system/)

  // Read by its id, as any document.
  assert.match(said(await tool(agentToken, 'read_doc', { doc_id: design })), /Read before changing/)
})

test('a mark’s time is read under the project’s lock, so one that waited for it comes after the first', async () => {
  const { project, doc, mark, pointer } = await setUp()
  const second = await doc('Second')
  const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  try {
    let waited: Promise<{ status: number; body: Record<string, unknown> }> | undefined
    let let_go = ''
    await owner.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`agent_docs:${project}`}, 0))`
      // Begun now, so its transaction started before the lock is let go.
      waited = mark(second, true)
      await new Promise((r) => setTimeout(r, 300))
      const [t] = await tx<{ t: string }[]>`select clock_timestamp()::text as t`
      let_go = t!.t
    })
    const answer = await waited!
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    const [row] = await asTableOwner()<{ later: boolean }[]>`
      select for_agents_at >= ${let_go}::timestamptz as later from file where id = ${second}`
    assert.equal(row?.later, true, 'its time is when it got the lock, not when its transaction began')
    assert.equal(answer.body.main, true)
  } finally {
    await owner.end()
  }

  // Two at once: exactly one is told it is first, and it is the one that is.
  const a = await doc('A')
  const b = await doc('B')
  await mark(second, false)
  const [ra, rb] = await Promise.all([mark(a, true), mark(b, true)])
  assert.equal(ra.status, 200)
  assert.equal(rb.status, 200)
  assert.equal([ra.body.main, rb.body.main].filter(Boolean).length, 1)
  assert.equal((await pointer())?.id, ra.body.main ? a : b)
})

test('when a document was marked is changed only by whoever may change the mark, since it decides which is first', async () => {
  const { boss, runner, writer, doc, mark, pointer } = await setUp()
  const rules = await doc('Rules')
  const skill = await doc('Skill')
  assert.equal((await mark(rules, true)).status, 200)
  assert.equal((await mark(skill, true)).status, 200)
  assert.equal((await pointer())?.id, rules)

  await assert.rejects(
    inWorkspace(writer.actorId, boss.workspaceId, (tx) => tx`update file set for_agents_at = '-infinity' where id = ${skill}`),
    /Not yours to say what agents read here/,
  )
  assert.equal((await pointer())?.id, rules)
  // Whoever runs the project may, under the server as the server would.
  await inWorkspace(runner.actorId, boss.workspaceId, (tx) => tx`update file set for_agents_at = '-infinity' where id = ${skill}`)
  assert.equal((await pointer())?.id, skill)
})

test('the marked documents are found by a plain index, the one-per-project index is gone, and the trigger asks of both columns', async () => {
  const db = asTableOwner()
  const indexes = await db<{ name: string; unique: boolean; valid: boolean }[]>`
    select c.relname as name, i.indisunique as unique, i.indisvalid as valid
    from pg_index i join pg_class c on c.oid = i.indexrelid
    where i.indrelid = 'file'::regclass and c.relname like 'file_for_agents%'`
  assert.deepEqual([...indexes], [{ name: 'file_for_agents_of_project', unique: false, valid: true }])
  const [t] = await db<{ def: string }[]>`
    select pg_get_triggerdef(oid) as def from pg_trigger
    where tgrelid = 'file'::regclass and tgname = 'file_for_agents_is_the_runners'`
  assert.match(t!.def, /BEFORE UPDATE OF for_agents, for_agents_at ON/)
})
