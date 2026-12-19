import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

/*
 * Seen by on a chat message.
 * Its author's question alone; counted from the room's read marks among
 * the people and agents who can see the room; a mark made by muting is not
 * a read, and a mark moved back does not unsee anything.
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

type Reader = { actor_id: string; name: string; agent: boolean }
type Answer = { seen: Reader[]; seen_count: number; not_yet: Reader[]; not_yet_count: number }
const ids = (people: Reader[]) => people.map((p) => p.actor_id).sort()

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
  const room = await call(owner.token, 'POST', `/api/projects/${project}/conversations`, { name: 'general' })
  assert.equal(room.status, 201, JSON.stringify(room.body))
  return {
    owner,
    project,
    ann,
    ben,
    cara,
    dev,
    t,
    room: room.body.id as string,
    agentId: agent.body.agent_id as string,
    agentToken: agent.body.token as string,
  }
}

async function say(token: string, room: string, text: string, parent_id?: string) {
  const r = await call(token, 'POST', `/api/conversations/${room}/messages`, { body: doc(text), ...(parent_id ? { parent_id } : {}) })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.id as string
}
async function seenOf(token: string, message: string): Promise<Answer> {
  const r = await call(token, 'GET', `/api/messages/${message}/seen`)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body as unknown as Answer
}
const read = async (token: string, room: string) => assert.equal((await call(token, 'POST', `/api/conversations/${room}/read`)).status, 200)

test('a channel: everybody who can see it, the agent too, and a read moves them across', async () => {
  const w = await studio()
  const m = await say(w.t.ann, w.room, 'Standup moved to ten')

  const before = await seenOf(w.t.ann, m)
  assert.deepEqual(before.seen, [])
  assert.equal(before.seen_count, 0)
  // Never Ann, never Dev, who is not on the project; the agent is counted.
  assert.deepEqual(ids(before.not_yet), [w.ben.actorId, w.cara.actorId, w.owner.ctx.actorId, w.agentId].sort())
  assert.equal(before.not_yet_count, 4)
  assert.equal(before.not_yet.find((p) => p.actor_id === w.agentId)!.agent, true)
  assert.equal(before.not_yet.find((p) => p.actor_id === w.ben.actorId)!.agent, false)

  // Reading ahead — the sidebar's fetch of the first page — is not reading.
  assert.equal((await call(w.t.ben, 'GET', `/api/conversations/${w.room}/messages`)).status, 200)
  assert.equal((await seenOf(w.t.ann, m)).seen_count, 0)

  // Ben's screen says he read it.
  await read(w.t.ben, w.room)
  const after1 = await seenOf(w.t.ann, m)
  assert.deepEqual(ids(after1.seen), [w.ben.actorId])
  assert.equal(after1.not_yet_count, 3)

  // The agent reads a thread, or an older page: not the room. Its newest page is.
  assert.equal((await call(w.agentToken, 'GET', `/api/conversations/${w.room}/messages?thread=${m}`)).status, 200)
  assert.equal(
    (await seenOf(w.t.ann, m)).seen.some((p) => p.actor_id === w.agentId),
    false,
  )
  assert.equal((await call(w.agentToken, 'GET', `/api/conversations/${w.room}/messages`)).status, 200)
  const after2 = await seenOf(w.t.ann, m)
  assert.deepEqual(ids(after2.seen), [w.ben.actorId, w.agentId].sort())
  assert.equal(after2.seen.find((p) => p.actor_id === w.agentId)!.agent, true)

  // A message said after the reads is seen by nobody yet.
  const later = await say(w.t.ann, w.room, 'And bring the numbers')
  assert.equal((await seenOf(w.t.ann, later)).seen_count, 0)
})

test('only its author asks: anybody else who can see it is refused, anybody who cannot is told nothing is there', async () => {
  const w = await studio()
  const m = await say(w.t.ann, w.room, 'Mine')
  assert.equal((await call(w.t.ben, 'GET', `/api/messages/${m}/seen`)).status, 403)
  // The owner too — it is the author's question, not a right of the workspace.
  assert.equal((await call(w.t.owner, 'GET', `/api/messages/${m}/seen`)).status, 403)
  assert.equal((await call(w.agentToken, 'GET', `/api/messages/${m}/seen`)).status, 403)
  // Dev is not on the project; somebody in another workspace is nobody here.
  assert.equal((await call(w.t.dev, 'GET', `/api/messages/${m}/seen`)).status, 404)
  const stranger = await makeOwner()
  assert.equal((await call(stranger.token, 'GET', `/api/messages/${m}/seen`)).status, 404)
  assert.equal((await call(w.t.ann, 'GET', '/api/messages/00000000-0000-7000-8000-000000000000/seen')).status, 404)
  // Deleted, it is not there to ask about.
  assert.equal((await call(w.t.ann, 'DELETE', `/api/messages/${m}`)).status, 200)
  assert.equal((await call(w.t.ann, 'GET', `/api/messages/${m}/seen`)).status, 404)

  // An agent asks about its own message.
  const its = await say(w.agentToken, w.room, 'Picked it up')
  const asked = await seenOf(w.agentToken, its)
  assert.equal(
    asked.not_yet.some((p) => p.actor_id === w.agentId),
    false,
  )
  assert.ok(asked.not_yet.some((p) => p.actor_id === w.ann.actorId))
})

test('a direct conversation, and a reply in a thread counted by the room’s mark', async () => {
  const w = await studio()
  const dm = await call(w.t.ann, 'POST', '/api/conversations/direct', { actor_ids: [w.ben.actorId] })
  assert.ok(dm.status === 200 || dm.status === 201, JSON.stringify(dm.body))
  const room = dm.body.id as string
  const m = await say(w.t.ann, room, 'Lunch?')
  const before = await seenOf(w.t.ann, m)
  assert.deepEqual(ids(before.not_yet), [w.ben.actorId])
  assert.equal(before.seen_count + before.not_yet_count, 1)
  // Cara is in the workspace and on the project, and not in this conversation.
  assert.equal((await call(w.t.cara, 'GET', `/api/messages/${m}/seen`)).status, 404)
  await read(w.t.ben, room)
  const after1 = await seenOf(w.t.ann, m)
  assert.deepEqual(ids(after1.seen), [w.ben.actorId])
  assert.equal(after1.not_yet_count, 0)

  // In the channel: a thread under Ben's message, Ann's reply in it.
  const head = await say(w.t.ben, w.room, 'Who has the keys?')
  const reply = await say(w.t.ann, w.room, 'I do', head)
  assert.ok(!(await seenOf(w.t.ann, reply)).seen.some((p) => p.actor_id === w.ben.actorId))
  await read(w.t.ben, w.room)
  await read(w.t.cara, w.room)
  assert.deepEqual(ids((await seenOf(w.t.ann, reply)).seen), [w.ben.actorId, w.cara.actorId].sort())
})

test('a row made by muting is not a read, a mark moved back unsees nothing, who left the workspace is not counted and who left an open channel still is', async () => {
  const w = await studio()
  const m = await say(w.t.ann, w.room, 'Before Eve came')
  /* Eve joins the project after the message and quiets the room without
     opening it: her row says she has nothing older to catch up on — and
     that she has not read it. */
  await new Promise((r) => setTimeout(r, 20))
  const eve = await addPerson(w.owner.ctx, w.owner.workspaceId, 'member', [w.project])
  const tEve = await bearerFor(eve.actorId, w.owner.workspaceId)
  assert.equal((await call(tEve, 'PUT', `/api/conversations/${w.room}/notify`, { notify: 'mentions' })).status, 200)
  const [row] = await asTableOwner()<{ last_read_at: Date; created_at: Date }[]>`
    select cm.last_read_at, m.created_at from conversation_member cm, message m
    where cm.conversation_id = ${w.room} and cm.actor_id = ${eve.actorId} and m.id = ${m}`
  assert.ok(row!.last_read_at >= row!.created_at, 'the unread mark is past the message')
  const muted = await seenOf(w.t.ann, m)
  assert.ok(
    muted.not_yet.some((p) => p.actor_id === eve.actorId),
    'and still not seen',
  )

  // Ben reads it; then his unread mark is moved back, as "Mark unread" would.
  await read(w.t.ben, w.room)
  await asTableOwner()`
    update conversation_member set last_read_at = '2000-01-01'
    where conversation_id = ${w.room} and actor_id = ${w.ben.actorId}`
  assert.ok((await seenOf(w.t.ann, m)).seen.some((p) => p.actor_id === w.ben.actorId))
  // A row from before the column: its `last_read_at` stands in.
  await read(w.t.cara, w.room)
  await asTableOwner()`
    update conversation_member set seen_up_to = null
    where conversation_id = ${w.room} and actor_id = ${w.cara.actorId}`
  assert.ok((await seenOf(w.t.ann, m)).seen.some((p) => p.actor_id === w.cara.actorId))

  /* Ben leaves the open channel: he still sees it, and leaving is his alone
     to know — counted as before, not dropped (the review of). Cara
     leaves the workspace: on neither list. */
  assert.equal((await call(w.t.ben, 'POST', `/api/conversations/${w.room}/leave`)).status, 200)
  await asTableOwner()`update membership set deleted_at = now() where actor_id = ${w.cara.actorId}`
  const now = await seenOf(w.t.ann, m)
  const everyone = [...ids(now.seen), ...ids(now.not_yet)]
  assert.ok(ids(now.seen).includes(w.ben.actorId))
  assert.equal(everyone.includes(w.cara.actorId), false)
  assert.ok(everyone.includes(eve.actorId))
  assert.equal(now.seen_count + now.not_yet_count, everyone.length)
})

test('a channel of chosen people counts only them', async () => {
  const w = await studio()
  const chosen = await call(w.t.owner, 'POST', `/api/projects/${w.project}/conversations`, {
    name: 'leads',
    member_ids: [w.ann.actorId, w.ben.actorId],
  })
  assert.equal(chosen.status, 201, JSON.stringify(chosen.body))
  const m = await say(w.t.ann, chosen.body.id as string, 'Just us')
  const s = await seenOf(w.t.ann, m)
  const everyone = [...ids(s.seen), ...ids(s.not_yet)]
  assert.ok(everyone.includes(w.ben.actorId))
  assert.equal(everyone.includes(w.cara.actorId), false)
  assert.equal(everyone.includes(w.agentId), false)
  assert.equal(everyone.includes(w.ann.actorId), false)
})
