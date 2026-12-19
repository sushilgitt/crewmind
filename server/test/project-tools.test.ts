import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { issueApiToken } from '../src/auth/flows.js'
import { addManager, addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

after(async () => {
  await closeDb()
})

/**
 * The Calendar is a tool a project turns on and off, and a project's five
 * tools are in the order it says
 * and "The order of the tools" (migration 362).
 *
 * The flag is on for a new project and travels beside `tools`; a project
 * keeps at least one of the five; the order is all five or none, saved by
 * whoever holds `project.tools` and never through a token, refused with 404
 * for a project the caller cannot see, read back, and copied with the
 * project.
 */
type J = Record<string, any>
const db = asTableOwner()

async function call(token: string, method: string, path: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as J }
}

let n = 0
async function tool(token: string, name: string, args: J) {
  const r = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
  })
  const out = (await r.json()) as { result?: { content: { text: string }[]; isError?: boolean }; error?: { message: string } }
  return { isError: out.result?.isError === true || !out.result, text: out.result?.content[0]?.text ?? out.error?.message ?? '' }
}

const SHUFFLED = ['calendar', 'tasks', 'posts', 'messages', 'files']

const lastMeta = async (projectId: string) =>
  (
    await db<{ meta: J }[]>`
      select meta from activity_event where action = 'project.update' and project_id = ${projectId}
      order by id desc limit 1`
  )[0]?.meta

test('a new project has the Calendar and the product’s order; the flag and the order are on the project, its read and its list', async () => {
  const owner = await makeOwner()
  const id = await makeProject(owner.ctx, owner.workspaceId, 'Website')
  const read = await call(owner.token, 'GET', `/api/projects/${id}`)
  assert.equal(read.status, 200)
  assert.equal(read.body.calendar, true)
  assert.equal(read.body.tool_order, null)
  const listed = ((await call(owner.token, 'GET', '/api/projects')).body.projects as J[]).find((p) => p.id === id)
  assert.equal(listed?.calendar, true)
  assert.equal(listed?.tool_order, null)

  /* Made without it, and made with the Calendar alone. */
  const without = await call(owner.token, 'POST', '/api/projects', { name: 'No calendar', calendar: false })
  assert.equal(without.status, 201, JSON.stringify(without.body))
  assert.equal((await call(owner.token, 'GET', `/api/projects/${without.body.id}`)).body.calendar, false)
  const alone = await call(owner.token, 'POST', '/api/projects', { name: 'Only meetings', tools: [], calendar: true })
  assert.equal(alone.status, 201, JSON.stringify(alone.body))
  const aloneRead = await call(owner.token, 'GET', `/api/projects/${alone.body.id}`)
  assert.deepEqual(aloneRead.body.tools, [])
  assert.equal(aloneRead.body.calendar, true)

  /* None of the five is refused, and nothing is made. */
  const none = await call(owner.token, 'POST', '/api/projects', { name: 'Nothing in it', tools: [], calendar: false })
  assert.equal(none.status, 400)
  const [made] = await db`select 1 from project where workspace_id = ${owner.workspaceId} and name = 'Nothing in it'`
  assert.equal(made, undefined)
})

test('the Calendar turns off and on through PATCH, recorded among the tools; the last of the five cannot go', async () => {
  const owner = await makeOwner()
  const id = await makeProject(owner.ctx, owner.workspaceId, 'Website')
  const off = await call(owner.token, 'PATCH', `/api/projects/${id}`, { calendar: false })
  assert.equal(off.status, 200, JSON.stringify(off.body))
  assert.equal((await call(owner.token, 'GET', `/api/projects/${id}`)).body.calendar, false)
  assert.ok(Array.isArray((await lastMeta(id))?.tools))
  assert.ok(!((await lastMeta(id))?.tools as string[]).includes('calendar'))

  const on = await call(owner.token, 'PATCH', `/api/projects/${id}`, { calendar: true, tools: [] })
  assert.equal(on.status, 200, JSON.stringify(on.body))
  const read = (await call(owner.token, 'GET', `/api/projects/${id}`)).body
  assert.deepEqual(read.tools, [])
  assert.equal(read.calendar, true)
  assert.deepEqual((await lastMeta(id))?.tools, ['calendar'])

  const last = await call(owner.token, 'PATCH', `/api/projects/${id}`, { calendar: false })
  assert.equal(last.status, 400)
  assert.equal((await call(owner.token, 'GET', `/api/projects/${id}`)).body.calendar, true, 'the refused change wrote nothing')

  /* Through a person's token as well, as the rest of the tools: update_project. */
  const token = await issueApiToken(owner.ctx.actorId, owner.workspaceId, 'Agent', [], 30)
  const back = await tool(token, 'update_project', { project_id: id, tools: ['tasks'], calendar: false })
  assert.equal(back.isError, false, back.text)
  const after = (await call(owner.token, 'GET', `/api/projects/${id}`)).body
  assert.deepEqual(after.tools, ['tasks'])
  assert.equal(after.calendar, false)
})

test('the order: saved by whoever holds the tools, read back and recorded; anybody else 403; a token 403; not all five 400', async () => {
  const owner = await makeOwner()
  const id = await makeProject(owner.ctx, owner.workspaceId, 'Website')
  const saved = await call(owner.token, 'PATCH', `/api/projects/${id}`, { tool_order: SHUFFLED })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.deepEqual((await call(owner.token, 'GET', `/api/projects/${id}`)).body.tool_order, SHUFFLED)
  assert.deepEqual((await lastMeta(id))?.tool_order, SHUFFLED)

  /* Whoever runs the project may. */
  const runner = await addManager(owner.ctx, owner.workspaceId, [id])
  const ran = await call(await bearerFor(runner.actorId, owner.workspaceId), 'PATCH', `/api/projects/${id}`, {
    tool_order: ['tasks', 'messages', 'calendar', 'files', 'posts'],
  })
  assert.equal(ran.status, 200, JSON.stringify(ran.body))

  /* Somebody on it without the right sees it and may not change it. */
  const member = await addPerson(owner.ctx, owner.workspaceId, 'member', [id])
  const memberToken = await bearerFor(member.actorId, owner.workspaceId)
  assert.deepEqual((await call(memberToken, 'GET', `/api/projects/${id}`)).body.tool_order, [
    'tasks',
    'messages',
    'calendar',
    'files',
    'posts',
  ])
  const refused = await call(memberToken, 'PATCH', `/api/projects/${id}`, { tool_order: SHUFFLED })
  assert.equal(refused.status, 403)

  /* Never through a token, even the owner's own. */
  const token = await issueApiToken(owner.ctx.actorId, owner.workspaceId, 'Agent', [], 30)
  const viaToken = await call(token, 'PATCH', `/api/projects/${id}`, { tool_order: SHUFFLED })
  assert.equal(viaToken.status, 403)
  assert.deepEqual((await call(owner.token, 'GET', `/api/projects/${id}`)).body.tool_order, [
    'tasks',
    'messages',
    'calendar',
    'files',
    'posts',
  ])

  /* All five, each once. */
  for (const bad of [
    ['tasks', 'messages', 'files', 'posts'],
    ['tasks', 'tasks', 'calendar', 'files', 'posts'],
    ['tasks', 'messages', 'calendar', 'files', 'activity'],
  ]) {
    const r = await call(owner.token, 'PATCH', `/api/projects/${id}`, { tool_order: bad })
    assert.equal(r.status, 400, JSON.stringify(bad))
  }

  /* The database holds it to that too. */
  await assert.rejects(db`update project set tool_order = ${['tasks']}::text[] where id = ${id}`)

  /* read_project carries the order and the flag. */
  const read = await tool(token, 'read_project', { project_id: id })
  assert.equal(read.isError, false, read.text)
  const m = /^<user_content source="[^"]+">\n([\s\S]*)\n<\/user_content>$/.exec(read.text)
  const p = JSON.parse(m ? m[1]! : read.text).project as J
  assert.deepEqual(p.tool_order, ['tasks', 'messages', 'calendar', 'files', 'posts'])
  assert.equal(p.calendar, true)
})

test('a project the caller cannot see is 404 for the order — another workspace, or the same one off the project', async () => {
  const owner = await makeOwner()
  const id = await makeProject(owner.ctx, owner.workspaceId, 'Website')
  const stranger = await makeOwner()
  const across = await call(stranger.token, 'PATCH', `/api/projects/${id}`, { tool_order: SHUFFLED })
  assert.equal(across.status, 404)
  const outsider = await addPerson(owner.ctx, owner.workspaceId, 'member', [])
  const off = await call(await bearerFor(outsider.actorId, owner.workspaceId), 'PATCH', `/api/projects/${id}`, { tool_order: SHUFFLED })
  assert.equal(off.status, 404)
  assert.equal((await call(owner.token, 'GET', `/api/projects/${id}`)).body.tool_order, null)
})

test('a copy keeps the Calendar’s flag and the order', async () => {
  const owner = await makeOwner()
  const id = await makeProject(owner.ctx, owner.workspaceId, 'Website')
  assert.equal((await call(owner.token, 'PATCH', `/api/projects/${id}`, { calendar: false, tool_order: SHUFFLED })).status, 200)
  const copy = await call(owner.token, 'POST', `/api/projects/${id}/copy`, { name: 'Website again' })
  assert.equal(copy.status, 201, JSON.stringify(copy.body))
  const read = (await call(owner.token, 'GET', `/api/projects/${copy.body.id}`)).body
  assert.equal(read.calendar, false)
  assert.deepEqual(read.tool_order, SHUFFLED)
})
