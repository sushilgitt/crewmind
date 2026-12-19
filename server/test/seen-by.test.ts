import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime, subscribe } from '../src/realtime.js'
import { addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject, withActor } from './helpers.js'

/*
 * Seen by, on an announcement and a document,
 * Marked by the screen's press and never a read, by a person
 * and never an agent or a token, and counted among those who may read it.
 */

after(async () => {
  await closeRealtime()
  await closeDb()
})

type Res = { status: number; body: Record<string, unknown> }
async function call(token: string, method: string, path: string, body?: unknown): Promise<Res> {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}
const doc = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Person = { actor_id: string; name: string; seen_at?: string }
type Seen = { by: Person[]; not_yet: Person[] } | null
const ids = (people: Person[]) => people.map((p) => p.actor_id).sort()

/** Ann writes; Ben and Cara are on the project, Dev is not; an agent is on it; the owner made it. */
async function studio() {
  const owner = await makeOwner()
  const project = await makeProject(owner.ctx, owner.workspaceId, 'Studio')
  const ann = await addPerson(owner.ctx, owner.workspaceId, 'member', [project])
  const ben = await addPerson(owner.ctx, owner.workspaceId, 'member', [project])
  const cara = await addPerson(owner.ctx, owner.workspaceId, 'member', [project])
  const dev = await addPerson(owner.ctx, owner.workspaceId, 'member', [])
  const t = {
    owner: owner.token,
    ann: await bearerFor(ann.actorId, owner.workspaceId),
    ben: await bearerFor(ben.actorId, owner.workspaceId),
    cara: await bearerFor(cara.actorId, owner.workspaceId),
    dev: await bearerFor(dev.actorId, owner.workspaceId),
  }
  const agent = await call(owner.token, 'POST', '/api/agents', { name: 'Scout', project_ids: [project], reach: 'mcp' })
  assert.equal(agent.status, 201, JSON.stringify(agent.body))
  return { owner, project, ann, ben, cara, dev, t, agentId: agent.body.agent_id as string, agentToken: agent.body.token as string }
}

async function announce(token: string, project: string, title: string, audience: 'author' | 'project' = 'project') {
  const r = await call(token, 'POST', `/api/projects/${project}/posts`, { title, body: doc('news'), audience })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.id as string
}

async function write(token: string, project: string, name: string, audience: 'author' | 'project' = 'project') {
  const r = await call(token, 'POST', `/api/projects/${project}/files`, { name, body: doc('the plan'), audience })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.id as string
}

const marks = (table: 'post_seen' | 'file_seen', key: 'post_id' | 'file_id', id: string) =>
  asTableOwner()<
    { actor_id: string; seen_at: Date }[]
  >`select actor_id, seen_at from ${asTableOwner()(table)} where ${asTableOwner()(key)} = ${id}`

/** Every `seen` word said to each of these people, while `fn` runs. */
async function hearing(who: string[], fn: () => Promise<void>): Promise<Map<string, unknown[]>> {
  const heard = new Map<string, unknown[]>(who.map((w) => [w, []]))
  const offs = await Promise.all(who.map((w) => subscribe(`actor:${w}`, (e) => e.kind === 'seen' && heard.get(w)!.push(e.payload))))
  await fn()
  await pause(400)
  for (const off of offs) off()
  return heard
}

test('an announcement is marked by the press, not the read, once per person, and told to the others at once', async () => {
  const w = await studio()
  const post = await announce(w.t.ann, w.project, 'We ship Friday')

  // Read, as the web reads one ahead under the pointer and an agent reads it: no mark.
  assert.equal((await call(w.t.ben, 'GET', `/api/posts/${post}`)).status, 200)
  assert.equal((await call(w.agentToken, 'GET', `/api/posts/${post}`)).status, 200)
  assert.equal((await marks('post_seen', 'post_id', post)).length, 0)

  // Before: everybody on the project but its author and the agent.
  const before = (await call(w.t.cara, 'GET', `/api/posts/${post}`)).body.post as { seen: Seen }
  assert.deepEqual(before.seen!.by, [])
  assert.deepEqual(ids(before.seen!.not_yet), [w.ben.actorId, w.cara.actorId, w.owner.ctx.actorId].sort())

  // Ben is shown it: Ann and Cara hear it, Ben's own socket does not, nor Dev's.
  let first: Res | null = null
  const heard = await hearing([w.ann.actorId, w.cara.actorId, w.ben.actorId, w.dev.actorId], async () => {
    first = await call(w.t.ben, 'POST', `/api/posts/${post}/seen`)
  })
  assert.equal(first!.status, 200, JSON.stringify(first!.body))
  const said = { object_type: 'post', object_id: post, project_id: w.project, workspace_id: w.owner.workspaceId }
  assert.deepEqual(heard.get(w.ann.actorId), [said])
  assert.deepEqual(heard.get(w.cara.actorId), [said])
  assert.deepEqual(heard.get(w.ben.actorId), [])
  assert.deepEqual(heard.get(w.dev.actorId), [])
  const now = first!.body.seen as Seen
  assert.deepEqual(ids(now!.by), [w.ben.actorId])
  assert.ok(now!.by[0]!.seen_at)
  assert.deepEqual(ids(now!.not_yet), [w.cara.actorId, w.owner.ctx.actorId].sort())

  // Again: the same first moment, one row, and nobody told.
  const was = (await marks('post_seen', 'post_id', post))[0]!.seen_at.toISOString()
  const again = await hearing([w.ann.actorId], async () => {
    assert.equal((await call(w.t.ben, 'POST', `/api/posts/${post}/seen`)).status, 200)
  })
  assert.deepEqual(again.get(w.ann.actorId), [])
  const rows = await marks('post_seen', 'post_id', post)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.seen_at.toISOString(), was)

  // Everybody on the project reads the same lists, its author too.
  const forAnn = (await call(w.t.ann, 'GET', `/api/posts/${post}/seen`)).body.seen as Seen
  assert.deepEqual(ids(forAnn!.by), [w.ben.actorId])

  // Its author leaves no mark.
  assert.equal((await call(w.t.ann, 'POST', `/api/posts/${post}/seen`)).status, 200)
  assert.deepEqual(
    (await marks('post_seen', 'post_id', post)).map((r) => r.actor_id),
    [w.ben.actorId],
  )
})

test('an agent and a token leave no mark, and an agent is on neither list', async () => {
  const w = await studio()
  const post = await announce(w.t.ann, w.project, 'Agents read this too')
  const file = await write(w.t.ann, w.project, 'Brief')

  assert.equal((await call(w.agentToken, 'POST', `/api/posts/${post}/seen`)).status, 403)
  assert.equal((await call(w.agentToken, 'POST', `/api/files/${file}/seen`)).status, 403)
  // A person's own token is a tool reading for them.
  const personal = (await call(w.t.ben, 'POST', '/api/tokens', { name: 'Script' })).body.token as string
  assert.ok(personal?.startsWith('tok_'))
  assert.equal((await call(personal, 'POST', `/api/posts/${post}/seen`)).status, 403)
  assert.equal((await marks('post_seen', 'post_id', post)).length, 0)
  assert.equal((await marks('file_seen', 'file_id', file)).length, 0)

  // Round the endpoint, as the agent: the table's own policy refuses it.
  await assert.rejects(
    withActor(
      w.agentId,
      (tx) => tx`insert into post_seen (workspace_id, post_id, actor_id) values (${w.owner.workspaceId}, ${post}, ${w.agentId})`,
    ),
    (e: { code?: string }) => e.code === '42501',
  )
  // Even with a mark there somehow, the agent is on neither list.
  await asTableOwner()`insert into post_seen (workspace_id, post_id, actor_id) values (${w.owner.workspaceId}, ${post}, ${w.agentId})`
  const seen = (await call(w.t.ben, 'GET', `/api/posts/${post}/seen`)).body.seen as Seen
  assert.ok(!ids(seen!.by).includes(w.agentId))
  assert.ok(!ids(seen!.not_yet).includes(w.agentId))
})

test('a draft is marked by nobody and carries no lists', async () => {
  const w = await studio()
  const post = await announce(w.t.ann, w.project, 'Not yet', 'author')
  const file = await write(w.t.ann, w.project, 'Half a thought', 'author')
  assert.equal((await call(w.t.ann, 'POST', `/api/posts/${post}/seen`)).status, 409)
  assert.equal((await call(w.t.ann, 'POST', `/api/files/${file}/seen`)).status, 409)
  assert.equal(((await call(w.t.ann, 'GET', `/api/posts/${post}`)).body.post as { seen: Seen }).seen, null)
  assert.equal(((await call(w.t.ann, 'GET', `/api/files/${file}`)).body.file as { seen: Seen }).seen, null)
  // And to anybody else it is not there at all.
  assert.equal((await call(w.t.ben, 'POST', `/api/posts/${post}/seen`)).status, 404)
  assert.equal((await call(w.t.ben, 'GET', `/api/files/${file}/seen`)).status, 404)
  // Nor can it be marked round the endpoint.
  await assert.rejects(
    withActor(
      w.ann.actorId,
      (tx) => tx`insert into post_seen (workspace_id, post_id, actor_id) values (${w.owner.workspaceId}, ${post}, ${w.ann.actorId})`,
    ),
    (e: { code?: string }) => e.code === '42501',
  )
})

test('a document shared with chosen people counts only them, and tells nobody else', async () => {
  const w = await studio()
  const file = await write(w.t.ann, w.project, 'Salaries', 'author')
  assert.equal((await call(w.t.ann, 'PUT', `/api/files/${file}/audience`, { audience: 'chosen', reader_ids: [w.ben.actorId] })).status, 200)

  // Not seen yet: Ben alone — not Cara, not the owner, who were not chosen.
  const before = ((await call(w.t.ben, 'GET', `/api/files/${file}`)).body.file as { seen: Seen }).seen
  assert.deepEqual(before, { by: [], not_yet: [before!.not_yet[0]] })
  assert.deepEqual(ids(before!.not_yet), [w.ben.actorId])

  // Cara cannot read the lists or mark it, and is not told when Ben is shown it.
  assert.equal((await call(w.t.cara, 'GET', `/api/files/${file}/seen`)).status, 404)
  assert.equal((await call(w.t.cara, 'POST', `/api/files/${file}/seen`)).status, 404)
  const heard = await hearing([w.ann.actorId, w.cara.actorId, w.owner.ctx.actorId], async () => {
    assert.equal((await call(w.t.ben, 'POST', `/api/files/${file}/seen`)).status, 200)
  })
  assert.equal(heard.get(w.ann.actorId)!.length, 1)
  assert.deepEqual(heard.get(w.cara.actorId), [])
  assert.deepEqual(heard.get(w.owner.ctx.actorId), [])
  // Nor are the marks Cara's to read round the endpoint.
  assert.equal((await withActor(w.cara.actorId, (tx) => tx`select * from file_seen where file_id = ${file}`)).length, 0)
  await assert.rejects(
    withActor(
      w.cara.actorId,
      (tx) => tx`insert into file_seen (workspace_id, file_id, actor_id) values (${w.owner.workspaceId}, ${file}, ${w.cara.actorId})`,
    ),
    (e: { code?: string }) => e.code === '42501',
  )

  const after = (await call(w.t.ann, 'GET', `/api/files/${file}/seen`)).body.seen as Seen
  assert.deepEqual(ids(after!.by), [w.ben.actorId])
  assert.deepEqual(after!.not_yet, [])

  // Taken off the chosen people, Ben drops out of both lists; his mark is kept.
  assert.equal(
    (await call(w.t.ann, 'PUT', `/api/files/${file}/audience`, { audience: 'chosen', reader_ids: [w.cara.actorId] })).status,
    200,
  )
  const narrowed = (await call(w.t.ann, 'GET', `/api/files/${file}/seen`)).body.seen as Seen
  assert.deepEqual(narrowed!.by, [])
  assert.deepEqual(ids(narrowed!.not_yet), [w.cara.actorId])
  assert.equal((await marks('file_seen', 'file_id', file)).length, 1)
})

test('a project’s document counts the project; an upload or a link is not marked', async () => {
  const w = await studio()
  const file = await write(w.t.ann, w.project, 'Plan')
  const seen = ((await call(w.t.ben, 'GET', `/api/files/${file}`)).body.file as { seen: Seen }).seen
  assert.deepEqual(ids(seen!.not_yet), [w.ben.actorId, w.cara.actorId, w.owner.ctx.actorId].sort())

  const link = await call(w.t.ann, 'POST', `/api/projects/${w.project}/files`, { name: 'Site', url: 'https://example.com' })
  assert.equal(link.status, 201, JSON.stringify(link.body))
  const linkId = link.body.id as string
  assert.equal((await call(w.t.ben, 'POST', `/api/files/${linkId}/seen`)).status, 400)
  assert.equal(((await call(w.t.ben, 'GET', `/api/files/${linkId}`)).body.file as { seen: Seen }).seen, null)
  await assert.rejects(
    withActor(
      w.ben.actorId,
      (tx) => tx`insert into file_seen (workspace_id, file_id, actor_id) values (${w.owner.workspaceId}, ${linkId}, ${w.ben.actorId})`,
    ),
    (e: { code?: string }) => e.code === '42501',
  )
})

test('somebody off the project, or in another workspace, neither reads nor marks; taken off, they leave the lists', async () => {
  const w = await studio()
  const post = await announce(w.t.ann, w.project, 'Team only')
  const other = await makeOwner()

  for (const token of [w.t.dev, other.token]) {
    assert.equal((await call(token, 'GET', `/api/posts/${post}/seen`)).status, 404)
    assert.equal((await call(token, 'POST', `/api/posts/${post}/seen`)).status, 404)
  }
  assert.equal((await marks('post_seen', 'post_id', post)).length, 0)
  // Round the endpoint too: nothing to read, nothing to write.
  assert.equal((await withActor(w.dev.actorId, (tx) => tx`select * from post_seen`)).length, 0)
  await assert.rejects(
    withActor(
      other.ctx.actorId,
      (tx) => tx`insert into post_seen (workspace_id, post_id, actor_id) values (${w.owner.workspaceId}, ${post}, ${other.ctx.actorId})`,
    ),
    (e: { code?: string }) => e.code === '42501',
  )
  // Dev is never on Not seen yet.
  const seen = (await call(w.t.ann, 'GET', `/api/posts/${post}/seen`)).body.seen as Seen
  assert.ok(!ids(seen!.not_yet).includes(w.dev.actorId))
  // Nor another workspace's marks in this one's lists, nor this one's in theirs.
  assert.equal((await withActor(other.ctx.actorId, (tx) => tx`select * from post_seen`)).length, 0)

  // Cara is shown it, then taken off the project: off both lists, the mark kept.
  assert.equal((await call(w.t.cara, 'POST', `/api/posts/${post}/seen`)).status, 200)
  await asTableOwner()`update project_member set deleted_at = now() where project_id = ${w.project} and actor_id = ${w.cara.actorId}`
  const after = (await call(w.t.ann, 'GET', `/api/posts/${post}/seen`)).body.seen as Seen
  assert.ok(!ids(after!.by).includes(w.cara.actorId))
  assert.ok(!ids(after!.not_yet).includes(w.cara.actorId))
  assert.equal((await marks('post_seen', 'post_id', post)).length, 1)
})
