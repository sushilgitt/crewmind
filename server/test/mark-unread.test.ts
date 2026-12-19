import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { issueApiToken } from '../src/auth/flows.js'
import { addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject, uuidv7, withActor } from './helpers.js'

after(async () => {
  await closeRealtime()
  await closeDb()
})

/*
 * A room unread again from a message:
 * the reader's own mark moved back to just before it, the count
 * and the line agreeing; Seen by left where it was; nobody else's anything.
 */
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

async function call(path: string, token: string, method = 'GET', body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> }
}

/* The project's channel, as `chat.test.ts` makes one. */
async function channelOf(ownerId: string, ws: string, project: string) {
  const id = uuidv7()
  await withActor(ownerId, async (tx) => {
    await tx`insert into conversation (id, workspace_id, project_id, name) values (${id}, ${ws}, ${project}, 'Team')`
  })
  return id
}

type Room = { id: string; project_id: string | null; unread: string | number; read_through: string | null }

test('a message makes its room unread again from it, for the reader alone, and a read puts it back', async () => {
  const { ctx, workspaceId, token: owner } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const writer = await addPerson(ctx, workspaceId, 'member', [p])
  const asWriter = await bearerFor(writer.actorId, workspaceId)
  const stranger = await addPerson(ctx, workspaceId, 'member', [])
  const asStranger = await bearerFor(stranger.actorId, workspaceId)
  const room = { id: await channelOf(ctx.actorId, workspaceId, p) }

  const ids: string[] = []
  for (const words of ['one', 'two', 'three', 'four']) {
    const sent = await call(`/api/conversations/${room.id}/messages`, asWriter, 'POST', { body: doc(words) })
    assert.equal(sent.status, 201, JSON.stringify(sent.body))
    ids.push(sent.body.id as string)
  }
  assert.equal((await call(`/api/conversations/${room.id}/read`, owner, 'POST')).status, 200)
  const [seenBefore] = await asTableOwner()<{ seen: Date }[]>`
    select seen_up_to as seen from conversation_member where conversation_id = ${room.id} and actor_id = ${ctx.actorId}`
  const listed = async (token: string) =>
    ((await call('/api/conversations', token)).body.conversations as Room[]).find((r) => r.id === room.id)!
  assert.equal(Number((await listed(owner)).unread), 0)

  /* From "two": two, three and four are new again. */
  const marked = await call(`/api/messages/${ids[1]}/unread`, owner, 'POST')
  assert.equal(marked.status, 200, JSON.stringify(marked.body))
  assert.deepEqual(marked.body, { ok: true, conversation_id: room.id })
  const after = await listed(owner)
  assert.equal(Number(after.unread), 3)
  /* And the line agrees: read through a moment before "two", after "one". */
  const [two] = await asTableOwner()<{ at: Date }[]>`select created_at as at from message where id = ${ids[1]!}`
  const [one] = await asTableOwner()<{ at: Date }[]>`select created_at as at from message where id = ${ids[0]!}`
  const through = Date.parse(after.read_through!)
  assert.ok(through < two!.at.getTime() && through >= one!.at.getTime() - 1, `${after.read_through} sits before "two"`)

  /* Seen by is left where it was. */
  const [seenAfter] = await asTableOwner()<{ seen: Date }[]>`
    select seen_up_to as seen from conversation_member where conversation_id = ${room.id} and actor_id = ${ctx.actorId}`
  assert.equal(seenAfter!.seen.getTime(), seenBefore!.seen.getTime())
  /* And nobody else's count moved: the writer's own words are never new to them. */
  assert.equal(Number((await listed(asWriter)).unread), 0)

  /* Reading the room puts it back. */
  assert.equal((await call(`/api/conversations/${room.id}/read`, owner, 'POST')).status, 200)
  assert.equal(Number((await listed(owner)).unread), 0)

  /* Not seen, not there. */
  assert.equal((await call(`/api/messages/${ids[1]}/unread`, asStranger, 'POST')).status, 404)
  assert.equal((await call(`/api/messages/${uuidv7()}/unread`, owner, 'POST')).status, 404)

  /* A token is answered and moves nothing. */
  const tool = await issueApiToken(ctx.actorId, workspaceId, 'tool')
  const viaToken = await call(`/api/messages/${ids[0]}/unread`, tool, 'POST')
  assert.equal(viaToken.status, 200)
  assert.equal(Number((await listed(owner)).unread), 0)
})

test('somebody with no mark of their own in a project’s channel gets one, from the message', async () => {
  const { ctx, workspaceId, token: owner } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const reader = await addPerson(ctx, workspaceId, 'member', [p])
  const asReader = await bearerFor(reader.actorId, workspaceId)
  const room = { id: await channelOf(ctx.actorId, workspaceId, p) }
  const first = await call(`/api/conversations/${room.id}/messages`, owner, 'POST', { body: doc('first') })
  await call(`/api/conversations/${room.id}/messages`, owner, 'POST', { body: doc('second') })
  const [had] = await asTableOwner()<{ n: number }[]>`
    select count(*)::int as n from conversation_member where conversation_id = ${room.id} and actor_id = ${reader.actorId}`
  assert.equal(had!.n, 0)
  assert.equal((await call(`/api/messages/${first.body.id}/unread`, asReader, 'POST')).status, 200)
  const listed = ((await call('/api/conversations', asReader)).body.conversations as Room[]).find((r) => r.id === room.id)!
  assert.equal(Number(listed.unread), 2)
  const [row] = await asTableOwner()<{ joined: Date | null }[]>`
    select joined_at as joined from conversation_member where conversation_id = ${room.id} and actor_id = ${reader.actorId}`
  assert.equal(row!.joined, null, 'a row for the mark, not a way in')
})
