import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { issueApiToken } from '../src/auth/flows.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject, withActor } from './helpers.js'

after(async () => {
  await closeDb()
})

/**
 * A project's week: the day it starts on and the
 * days that are its weekend, set with the project's settings, held by the
 * database, carried by a copy and by the MCP tools.
 */

type J = Record<string, any>
async function call(method: string, path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as J }
}

test('a project starts its week on Monday with Saturday and Sunday off, and says so in both reads', async () => {
  const s = await makeOwner()
  const project = await makeProject(s.ctx, s.workspaceId, 'Calendar')
  const one = await call('GET', `/api/projects/${project}`, s.token)
  assert.equal(one.body.week_starts, 1)
  assert.deepEqual(one.body.weekend, [6, 7])
  const list = await call('GET', '/api/projects', s.token)
  const row = (list.body.projects as J[]).find((p) => p.id === project)!
  assert.equal(row.week_starts, 1)
  assert.deepEqual(row.weekend, [6, 7])
})

test('its week is set with its settings, refused out of range, twice over or with no working day, and written in the feed', async () => {
  const s = await makeOwner()
  const project = await makeProject(s.ctx, s.workspaceId, 'Calendar')
  const ok = await call('PATCH', `/api/projects/${project}`, s.token, { week_starts: 7, weekend: [5, 6] })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  const read = await call('GET', `/api/projects/${project}`, s.token)
  assert.equal(read.body.week_starts, 7)
  assert.deepEqual(read.body.weekend, [5, 6])

  for (const bad of [{ week_starts: 0 }, { week_starts: 8 }, { weekend: [6, 6] }, { weekend: [1, 2, 3, 4, 5, 6, 7] }, { weekend: [0] }]) {
    const r = await call('PATCH', `/api/projects/${project}`, s.token, bad)
    assert.equal(r.status, 400, JSON.stringify(bad))
  }
  /* No weekend at all is a week. */
  assert.equal((await call('PATCH', `/api/projects/${project}`, s.token, { weekend: [] })).status, 200)
  assert.deepEqual((await call('GET', `/api/projects/${project}`, s.token)).body.weekend, [])

  /* The database holds it for a writer that forgets. */
  await assert.rejects(withActor(s.ctx.actorId, (tx) => tx`update project set weekend = '{6,6}' where id = ${project}`))
  await assert.rejects(withActor(s.ctx.actorId, (tx) => tx`update project set week_starts = 9 where id = ${project}`))

  const [line] = await withActor(
    s.ctx.actorId,
    (tx) => tx<{ meta: J }[]>`
      select meta from activity_event where project_id = ${project} and action = 'project.update' and meta ? 'week_starts'
      order by at limit 1`,
  )
  assert.equal(line?.meta.week_starts, 7)
  assert.deepEqual(line?.meta.weekend, [5, 6])
})

test('only somebody with the project’s settings may change its week', async () => {
  const s = await makeOwner()
  const project = await makeProject(s.ctx, s.workspaceId, 'Calendar')
  const member = await addPerson(s.ctx, s.workspaceId, 'member', [project], [])
  const theirs = await bearerFor(member.actorId, s.workspaceId)
  const r = await call('PATCH', `/api/projects/${project}`, theirs, { week_starts: 7 })
  assert.equal(r.status, 403)
  assert.equal((await call('GET', `/api/projects/${project}`, s.token)).body.week_starts, 1)
})

test('a copy of the project keeps its week', async () => {
  const s = await makeOwner()
  const project = await makeProject(s.ctx, s.workspaceId, 'Calendar')
  await call('PATCH', `/api/projects/${project}`, s.token, { week_starts: 7, weekend: [5, 6] })
  const copy = await call('POST', `/api/projects/${project}/copy`, s.token, { name: 'Calendar again' })
  assert.equal(copy.status, 201, JSON.stringify(copy.body))
  const read = await call('GET', `/api/projects/${copy.body.id}`, s.token)
  assert.equal(read.body.week_starts, 7)
  assert.deepEqual(read.body.weekend, [5, 6])
})

type Result = { content: { type: string; text: string }[]; isError?: boolean }
test('MCP: update_project sets the week and read_project says it', async () => {
  const s = await makeOwner()
  const project = await makeProject(s.ctx, s.workspaceId, 'Calendar')
  const token = await issueApiToken(s.ctx.actorId, s.workspaceId, 'Agent', [], 30)
  let n = 0
  const tool = async (name: string, args: J) => {
    const r = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
    })
    const out = (await r.json()) as { result?: Result }
    assert.ok(out.result)
    assert.notEqual(out.result.isError, true, out.result.content[0]?.text ?? 'refused')
    return out.result.content.map((c) => c.text).join('\n')
  }
  await tool('update_project', { project_id: project, week_starts: 7, weekend: [5, 6] })
  const read = await call('GET', `/api/projects/${project}`, s.token)
  assert.equal(read.body.week_starts, 7)
  const said = await tool('read_project', { project_id: project })
  assert.match(said, /week_starts/)
})
