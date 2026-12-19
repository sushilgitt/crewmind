import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { issueApiToken } from '../src/auth/flows.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject, uuidv7, withActor } from './helpers.js'

after(async () => {
  await closeRealtime()
  await closeDb()
})

/*
 * Mark all as read, from the Chats page:
 * every room listed read for the asker at once, a room they
 * cannot see passed over, and nobody else's count moved.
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

async function channelOf(ownerId: string, ws: string, project: string, name: string) {
  const id = uuidv7()
  await withActor(ownerId, async (tx) => {
    await tx`insert into conversation (id, workspace_id, project_id, name) values (${id}, ${ws}, ${project}, ${name})`
  })
  return id
}

test('Mark all as read reads every room listed, for the asker alone', async () => {
  const { ctx, workspaceId, token: owner } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const q = await makeProject(ctx, workspaceId, 'Hidden')
  const writer = await addPerson(ctx, workspaceId, 'member', [p, q])
  const asWriter = await bearerFor(writer.actorId, workspaceId)
  const reader = await addPerson(ctx, workspaceId, 'member', [p])
  const asReader = await bearerFor(reader.actorId, workspaceId)
  const rooms = [await channelOf(ctx.actorId, workspaceId, p, 'One'), await channelOf(ctx.actorId, workspaceId, p, 'Two')]
  const hidden = await channelOf(ctx.actorId, workspaceId, q, 'Elsewhere')
  for (const r of [...rooms, hidden]) {
    for (const w of ['a', 'b'])
      assert.equal((await call(`/api/conversations/${r}/messages`, asWriter, 'POST', { body: doc(w) })).status, 201)
  }
  const unread = async (token: string) =>
    new Map(
      ((await call('/api/conversations', token)).body.conversations as { id: string; unread: number | string }[]).map((r) => [
        r.id,
        Number(r.unread),
      ]),
    )
  assert.equal((await unread(asReader)).get(rooms[0]!), 2)

  /* A token: answered, nothing read. */
  const tool = await issueApiToken(reader.actorId, workspaceId, 'tool')
  assert.equal((await call('/api/conversations/read', tool, 'POST', { ids: rooms })).status, 200)
  assert.equal((await unread(asReader)).get(rooms[0]!), 2)

  /* The reader's two rooms, and one they cannot see: theirs read, the other passed over. */
  const read = await call('/api/conversations/read', asReader, 'POST', { ids: [...rooms, hidden] })
  assert.equal(read.status, 200, JSON.stringify(read.body))
  const now = await unread(asReader)
  assert.equal(now.get(rooms[0]!), 0)
  assert.equal(now.get(rooms[1]!), 0)
  assert.equal(now.has(hidden), false)
  /* Nobody else's: the owner still has all three to read. */
  const owners = await unread(owner)
  assert.equal(owners.get(rooms[0]!), 2)
  assert.equal(owners.get(hidden), 2)

  /* Asked wrongly. */
  for (const body of [{}, { ids: [] }, { ids: ['nope'] }, { ids: Array.from({ length: 501 }, () => uuidv7()) }]) {
    assert.equal((await call('/api/conversations/read', asReader, 'POST', body)).status, 400)
  }
})
