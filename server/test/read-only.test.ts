import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { Action, can, DEFAULT_SETTINGS, READ_ONLY_MAY } from '@tracker/shared-schema'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { startSession } from '../src/auth/flows.js'
import { again, authenticate } from '../src/auth/context.js'
import { withActor } from '../src/db.js'
import { typed } from '../src/typing.js'
import { addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject, uuidv7 } from './helpers.js'

after(async () => {
  await closeRealtime()
  await closeDb()
})

/*
 * A connection that only reads.
 * Every way in a token has — REST, the remote MCP server, an agent's own
 * token, a connector's OAuth pair through its refreshes — reads and is
 * refused every write, in `can()` and at the gate in front of every route.
 */
const back = 'https://reader.example/callback'

async function send(method: string, path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}

const mcp = (token: string, body: unknown) =>
  app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })

function pkce() {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

async function register() {
  const r = await app.request('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Reader', redirect_uris: [back] }),
  })
  assert.equal(r.status, 201)
  return ((await r.json()) as { client_id: string }).client_id
}

const trade = async (form: Record<string, string>) => {
  const r = await app.request('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  })
  return { status: r.status, body: (await r.json()) as Record<string, string> }
}

async function connect(session: string, clientId: string, extra: Record<string, unknown> = {}) {
  const { verifier, challenge } = pkce()
  const allowed = await send('POST', '/api/oauth/authorize', session, {
    client_id: clientId,
    redirect_uri: back,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...extra,
  })
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body))
  const code = new URL(allowed.body.redirect as string).searchParams.get('code')!
  const got = await trade({ grant_type: 'authorization_code', code, redirect_uri: back, client_id: clientId, code_verifier: verifier })
  assert.equal(got.status, 200)
  return { access: got.body.access_token!, refresh: got.body.refresh_token! }
}

/** A project with a task, a room and a document in it, to read and to try writing to. */
async function aPlace() {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, 'Read here')
  const task = await send('POST', `/api/projects/${project}/tasks`, boss.token, { title: 'Something to read' })
  assert.equal(task.status, 201, JSON.stringify(task.body))
  const [room] = await asTableOwner()<{ id: string }[]>`
    select id from conversation where project_id = ${project} order by created_at limit 1`
  return { boss, project, task: task.body.id as string, room: room?.id ?? uuidv7() }
}

/** Every write a reader might try, by the endpoint the screen and the tools use. */
function writes(p: { project: string; task: string; room: string }): [string, string, unknown][] {
  return [
    ['POST', `/api/projects/${p.project}/tasks`, { title: 'Not from a reader' }],
    ['PATCH', `/api/tasks/${p.task}`, { title: 'Renamed by a reader' }],
    ['POST', `/api/tasks/${p.task}/comments`, { body: 'A comment' }],
    ['POST', `/api/tasks/${p.task}/approvals`, { kind: 'git.push', ask: 'May I?' }],
    ['POST', `/api/tasks/${p.task}/steps`, { title: 'A step' }],
    ['PUT', `/api/tasks/${p.task}/reminder`, { preset: 'tomorrow' }],
    ['POST', `/api/projects/${p.project}/posts`, { title: 'News', body: 'A post' }],
    ['POST', `/api/projects/${p.project}/files`, { name: 'A doc', body: null }],
    ['POST', `/api/projects/${p.project}/labels`, { name: 'reader' }],
    ['POST', `/api/projects/${p.project}/lists`, { name: 'Reader list' }],
    ['POST', `/api/projects/${p.project}/events`, { title: 'Meeting', starts_at: '2027-01-04T10:00:00Z', ends_at: '2027-01-04T11:00:00Z' }],
    ['POST', `/api/conversations/${p.room}/messages`, { body: 'Hello' }],
    ['POST', '/api/time', { project_id: p.project, minutes: 30 }],
    ['PATCH', `/api/projects/${p.project}`, { name: 'Renamed' }],
  ]
}

test('can(): a read-only connection is refused every action but the closed list', () => {
  const base = { role: 'owner' as const, settings: DEFAULT_SETTINGS, inProject: true, rights: ['manage'], viaMcp: true }
  for (const action of Action.options) {
    if (READ_ONLY_MAY.includes(action)) continue
    assert.equal(can(action, { ...base, readOnly: true }), false, action)
    assert.equal(can(action, { ...base, readOnly: true, agent: true }), false, `${action} (agent)`)
  }
  // Reading and what is about itself stay what they were.
  assert.equal(can('activity.read', { ...base, readOnly: true }), true)
  assert.equal(can('time.read', { ...base, readOnly: true }), true)
  assert.equal(can('spend.record', { ...base, readOnly: true }), true)
  assert.equal(can('agent.status', { ...base, readOnly: true, agent: true }), true)
  assert.equal(can('agent.run', { ...base, readOnly: true, agent: true, runner: true }), true)
  // And `write` is everybody's who is not reading only.
  assert.equal(can('write', { ...base }), true)
  assert.equal(can('write', { ...base, readOnly: true }), false)
  // Giving an agent work is a write, asked before whom it takes work from.
  assert.equal(can('agent.give', { ...base, readOnly: true, itsConnectorsOwn: true }), false)
})

test('a read-only token made by hand reads, and every write is refused as read_only', async () => {
  const p = await aPlace()
  const made = await send('POST', '/api/tokens', p.boss.token, { name: 'Reader', read_only: true })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const reader = made.body.token as string

  // It reads what its person reads.
  assert.equal((await send('GET', `/api/projects/${p.project}`, reader)).status, 200)
  assert.equal((await send('GET', `/api/tasks/${p.task}`, reader)).status, 200)
  assert.equal((await send('GET', `/api/spend?project=${p.project}`, reader)).status, 200)
  // And is told it may write nothing there.
  const projects = (await send('GET', '/api/projects', reader)).body.projects as { id: string; can?: string[] }[]
  const row = projects.find((x) => x.id === p.project)!
  assert.ok(!row.can?.includes('task.create'), 'no door drawn the server would close')
  const me = (await send('GET', '/api/me', reader)).body as { can: string[] }
  assert.ok(!me.can.includes('write') && !me.can.includes('project.create'), JSON.stringify(me.can))

  for (const [method, path, body] of writes(p)) {
    const r = await send(method, path, reader, body)
    assert.equal(r.status, 403, `${method} ${path}: ${JSON.stringify(r.body)}`)
    assert.equal((r.body.error as { code: string }).code, 'read_only', `${method} ${path}`)
  }
  // Nothing was written.
  const [n] = await asTableOwner()<{ n: number }[]>`select count(*)::int as n from task where project_id = ${p.project}`
  assert.equal(n?.n, 1)
  const [t] = await asTableOwner()<{ title: string }[]>`select title from task where id = ${p.task}`
  assert.equal(t?.title, 'Something to read')

  // What its client spent is still told: a meter reading, which a budget counts.
  const spent = await send('POST', `/api/tasks/${p.task}/spend`, reader, { client: 'Claude Code', tokens: 1200 })
  assert.equal(spent.status, 201, JSON.stringify(spent.body))
  // But a person's notes are not marked read by a token that only reads:
  // they are what the person has not seen yet.
  for (const body of [{}, { all: true }]) {
    const r = await send('POST', '/api/inbox/read', reader, body)
    assert.equal(r.status, 403, JSON.stringify(r.body))
    assert.equal((r.body.error as { code: string }).code, 'read_only')
  }

  // A full-access token of the same person writes as before.
  const full = (await send('POST', '/api/tokens', p.boss.token, { name: 'Writer' })).body.token as string
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, full, { title: 'From a writer' })).status, 201)
})

test('a token cannot widen itself; its person switches it from a session', async () => {
  const p = await aPlace()
  const reader = (await send('POST', '/api/tokens', p.boss.token, { name: 'Reader', read_only: true })).body.token as string
  const listed = (await send('GET', '/api/tokens', p.boss.token)).body.tokens as { id: string; name: string; read_only: boolean }[]
  const row = listed.find((x) => x.name === 'Reader')!
  assert.equal(row.read_only, true)

  // Through itself, or any token: refused.
  assert.equal((await send('PATCH', `/api/tokens/${row.id}`, reader, { read_only: false })).status, 403)
  const full = (await send('POST', '/api/tokens', p.boss.token, { name: 'Writer' })).body.token as string
  assert.equal((await send('PATCH', `/api/tokens/${row.id}`, full, { read_only: false })).status, 403)
  // Somebody else's: as not there.
  const member = await addPerson(p.boss.ctx, p.boss.workspaceId, 'member', [p.project])
  assert.equal(
    (await send('PATCH', `/api/tokens/${row.id}`, await bearerFor(member.actorId, p.boss.workspaceId), { read_only: false })).status,
    404,
  )

  // From its person's session: full access, and it writes.
  assert.equal((await send('PATCH', `/api/tokens/${row.id}`, p.boss.token, { read_only: false })).status, 200)
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, reader, { title: 'Now it writes' })).status, 201)
  // And read only again, at once.
  assert.equal((await send('PATCH', `/api/tokens/${row.id}`, p.boss.token, { read_only: true })).status, 200)
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, reader, { title: 'Not again' })).status, 403)
  const [line] = await asTableOwner()<{ n: number }[]>`
    select count(*)::int as n from security_event where workspace_id = ${p.boss.workspaceId} and kind = 'token_access'`
  assert.equal(line?.n, 2)
})

test('a connector allowed Read only stays read-only through its refresh, and is listed only the tools that read', async () => {
  const p = await aPlace()
  const clientId = await register()
  const pair = await connect(p.boss.token, clientId, { read_only: true })

  // Through MCP: the tools that read, and the two about itself.
  const listed = (await (await mcp(pair.access, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as {
    result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }
  }
  const names = listed.result.tools.map((t) => t.name)
  assert.ok(names.includes('read_task') && names.includes('list_projects') && names.includes('search'))
  for (const write of ['create_task', 'update_task', 'comment', 'upload_file', 'send_message', 'ask_approval', 'create_doc', 'react']) {
    assert.ok(!names.includes(write), write)
  }
  assert.ok(listed.result.tools.every((t) => t.annotations?.readOnlyHint === true || ['set_status', 'record_spend'].includes(t.name)))
  // A tool it was not listed is no way round: the call fails, and nothing is made.
  const called = (await (
    await mcp(pair.access, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'create_task', arguments: { project_id: p.project, title: 'Through MCP' } },
    })
  ).json()) as { result?: { isError?: boolean }; error?: unknown }
  assert.ok(called.error || called.result?.isError, JSON.stringify(called))
  // And the same through REST with the same token.
  for (const [method, path, body] of writes(p)) {
    assert.equal((await send(method, path, pair.access, body)).status, 403, `${method} ${path}`)
  }

  // Renewed, it is read-only still.
  const renewed = await trade({ grant_type: 'refresh_token', refresh_token: pair.refresh, client_id: clientId })
  assert.equal(renewed.status, 200)
  const two = renewed.body.access_token!
  assert.equal((await send('GET', `/api/tasks/${p.task}`, two)).status, 200)
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, two, { title: 'After a refresh' })).status, 403)

  // Allowed with full access, as every connection was, it writes.
  const writer = await connect(p.boss.token, clientId)
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, writer.access, { title: 'Full access' })).status, 201)
  const full = (await (await mcp(writer.access, { jsonrpc: '2.0', id: 3, method: 'tools/list' })).json()) as {
    result: { tools: { name: string }[] }
  }
  assert.ok(full.result.tools.some((t) => t.name === 'create_task'))
})

test('a read-only agent: its token, a connector signed in as it, and who may switch it which way', async () => {
  const p = await aPlace()
  const member = await addPerson(p.boss.ctx, p.boss.workspaceId, 'member', [p.project])
  assert.equal((await send('PATCH', `/api/people/${member.actorId}`, p.boss.token, { may_connect_agents: true })).status, 200)
  // `agents.post` asks a session of its own: a refresh-backed one.
  const own = (await startSession(member.actorId, p.boss.workspaceId, {}, null)).access_token
  const made = await send('POST', '/api/agents', own, { name: 'Reader bot', project_ids: [p.project], reach: 'mcp', read_only: true })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const agent = made.body.agent_id as string
  const token = made.body.token as string

  // Read only from its first request.
  assert.equal((await send('GET', `/api/tasks/${p.task}`, token)).status, 200)
  for (const [method, path, body] of writes(p)) {
    assert.equal((await send(method, path, token, body)).status, 403, `${method} ${path}`)
  }
  // What it says it is doing is about itself, and so are its own notes.
  assert.equal((await send('PUT', '/api/me/status', token, { task_id: p.task, doing: 'Reading the task' })).status, 200)
  assert.equal((await send('POST', '/api/inbox/read', token, { all: true })).status, 200)
  // Made so in the transaction that connected it.
  const [ro] = await asTableOwner()<{ read_only: boolean }[]>`select read_only from agent where actor_id = ${agent}`
  assert.equal(ro?.read_only, true)
  const row = ((await send('GET', '/api/agents', own)).body.agents as { actor_id: string; read_only: boolean }[]).find(
    (a) => a.actor_id === agent,
  )!
  assert.equal(row.read_only, true)

  // A connector signed in as it reads only, whatever the page sent.
  const clientId = await register()
  const pair = await connect(own, clientId, { agent_id: agent, read_only: false })
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, pair.access, { title: 'Via the connector' })).status, 403)

  // The owner may not give it full access back: it is a way to act as somebody's agent.
  const widened = await send('PUT', `/api/agents/${agent}/access`, p.boss.token, { read_only: false })
  assert.equal(widened.status, 403)
  // Nor may a token, the agent's own included.
  assert.equal((await send('PUT', `/api/agents/${agent}/access`, token, { read_only: false })).status, 403)

  // Whoever connected it may — and its tokens write at once.
  assert.equal((await send('PUT', `/api/agents/${agent}/access`, own, { read_only: false })).status, 200)
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, token, { title: 'Full access now' })).status, 201)
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, pair.access, { title: 'Its connector too' })).status, 201)

  // The owner may take it away again: taking away hands nothing over.
  assert.equal((await send('PUT', `/api/agents/${agent}/access`, p.boss.token, { read_only: true })).status, 200)
  assert.equal((await send('POST', `/api/projects/${p.project}/tasks`, token, { title: 'Read only again' })).status, 403)
  const [said] = await asTableOwner()<{ n: number }[]>`
    select count(*)::int as n from activity_event where workspace_id = ${p.boss.workspaceId} and action = 'agent.access'`
  assert.equal(said?.n, 2)
})

test('an agent of another workspace is not switched from here', async () => {
  const p = await aPlace()
  const other = await makeOwner()
  const theirs = await makeProject(other.ctx, other.workspaceId, 'Theirs')
  const made = await send('POST', '/api/agents', other.token, { name: 'Theirs', project_ids: [theirs], reach: 'mcp' })
  assert.equal(made.status, 201)
  assert.equal((await send('PUT', `/api/agents/${made.body.agent_id as string}/access`, p.boss.token, { read_only: true })).status, 404)
})

test('a socket asks again whether its own token only reads, and nobody is answered about anybody else’s', async () => {
  const p = await aPlace()
  const full = (await send('POST', '/api/tokens', p.boss.token, { name: 'Writer' })).body.token as string
  const ctx = await authenticate(`Bearer ${full}`)
  assert.ok(ctx && !ctx.readOnly)
  const listed = (await send('GET', '/api/tokens', p.boss.token)).body.tokens as { id: string; name: string }[]
  const id = listed.find((x) => x.name === 'Writer')!.id
  assert.equal((await send('PATCH', `/api/tokens/${id}`, p.boss.token, { read_only: true })).status, 200)
  // Its own: read only from the next look.
  assert.equal((await again(ctx!))?.readOnly, true)
  // Somebody else's, in the same workspace or not: nothing to say.
  const member = await addPerson(p.boss.ctx, p.boss.workspaceId, 'member', [p.project])
  const [r] = await withActor(member.actorId, p.boss.workspaceId, (tx) => tx<{ ro: boolean }[]>`select auth_token_read_only(${id}) as ro`)
  assert.equal(r?.ro, false)
})

test('a read-only connection is not heard typing in a room', async () => {
  const p = await aPlace()
  const reader = (await send('POST', '/api/tokens', p.boss.token, { name: 'Reader', read_only: true })).body.token as string
  const ctx = await authenticate(`Bearer ${reader}`)
  assert.equal(ctx?.readOnly, true)
  const room = uuidv7()
  await asTableOwner()`insert into conversation (id, workspace_id, project_id, name)
    values (${room}, ${p.boss.workspaceId}, ${p.project}, 'general')`
  assert.equal(await typed(ctx!, room, 'typing'), false)
  // The same person, writing: heard.
  assert.equal(await typed({ ...ctx!, readOnly: false }, room, 'typing'), true)
})
