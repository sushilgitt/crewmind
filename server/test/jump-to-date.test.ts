import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { asTableOwner, closeDb, makeOwner, makeProject, uuidv7, withActor } from './helpers.js'

after(async () => {
  await closeRealtime()
  await closeDb()
})

/*
 * A room opened on a day of its past, or on a message deep in it:
 * one window around the message,
 * read further back by `cursor` and forward by `after`, keyset both ways.
 */
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

async function call(path: string, token: string) {
  const r = await app.request(path, { headers: { authorization: `Bearer ${token}` } })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> }
}

type Page = { messages: { id: string; created_at: string }[]; next_cursor: string | null; newer_cursor?: string | null; at?: string | null }
const DAY = 86_400_000

/* The project's channel, as `chat.test.ts` makes one. */
async function channelOf(ownerId: string, ws: string, project: string) {
  const id = uuidv7()
  await withActor(ownerId, async (tx) => {
    await tx`insert into conversation (id, workspace_id, project_id, name) values (${id}, ${ws}, ${project}, 'Team')`
  })
  return id
}

test('a day opens a window on its first message, read back by cursor and forward by after', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const room = await channelOf(ctx.actorId, workspaceId, p)

  /* Thirty days, one message at noon on each, the last of them today's. */
  const today = new Date()
  today.setUTCHours(12, 0, 0, 0)
  const ids: string[] = []
  for (let n = 29; n >= 0; n--) {
    const id = uuidv7()
    ids.push(id)
    await asTableOwner()`
      insert into message (id, workspace_id, conversation_id, author_id, body, created_at)
      values (${id}, ${workspaceId}, ${room}, ${ctx.actorId}, ${asTableOwner().json(doc(`day ${n}`) as never)},
              ${new Date(today.getTime() - n * DAY)})`
  }
  /* ids[k] is the message 29 - k days ago. */
  const ago = (n: number) => ids[29 - n]!
  const midnight = (n: number) => {
    const d = new Date(today.getTime() - n * DAY)
    d.setUTCHours(0, 0, 0, 0)
    return d.toISOString()
  }
  const base = `/api/conversations/${room}/messages`

  const win = (await call(`${base}?from=${encodeURIComponent(midnight(10))}&limit=5`, token)).body as Page
  assert.equal(win.at, ago(10))
  /* Ten before it, it, and four after: oldest first. */
  assert.deepEqual(
    win.messages.map((m) => m.id),
    [20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6].map(ago),
  )
  assert.ok(win.next_cursor, 'more further back')
  assert.ok(win.newer_cursor, 'more ahead')

  /* Back from the window's top, as any page back. */
  const back = (await call(`${base}?cursor=${encodeURIComponent(win.next_cursor!)}`, token)).body as Page
  assert.deepEqual(
    back.messages.map((m) => m.id),
    [29, 28, 27, 26, 25, 24, 23, 22, 21].map(ago),
  )
  assert.equal(back.next_cursor, null)

  /* Forward from its foot, to the newest and no further. */
  const on = (await call(`${base}?after=${encodeURIComponent(win.newer_cursor!)}&limit=5`, token)).body as Page
  assert.deepEqual(
    on.messages.map((m) => m.id),
    [5, 4, 3, 2, 1].map(ago),
  )
  assert.equal(on.next_cursor, null)
  assert.ok(on.newer_cursor)
  const last = (await call(`${base}?after=${encodeURIComponent(on.newer_cursor!)}&limit=5`, token)).body as Page
  assert.deepEqual(
    last.messages.map((m) => m.id),
    [ago(0)],
  )
  assert.equal(last.newer_cursor, null)

  /* A day nobody spoke on after noon opens on the next day that has something. */
  const gap = new Date(Date.parse(midnight(10)) + 13 * 3_600_000).toISOString()
  assert.equal(((await call(`${base}?from=${encodeURIComponent(gap)}`, token)).body as Page).at, ago(9))

  /* Reaching the newest, the window says there is nothing ahead. */
  const near = (await call(`${base}?from=${encodeURIComponent(midnight(2))}`, token)).body as Page
  assert.equal(near.at, ago(2))
  assert.equal(near.newer_cursor, null)
  assert.equal(near.messages.at(-1)!.id, ago(0))

  /* After the last message: the newest page, opened on nothing. */
  const future = (await call(`${base}?from=${encodeURIComponent(new Date(Date.now() + DAY).toISOString())}`, token)).body as Page
  assert.equal(future.at, null)
  assert.equal(future.newer_cursor, null)
  assert.equal(future.messages.at(-1)!.id, ago(0))

  /* A message, the same way. */
  const linked = (await call(`${base}?at=${ago(3)}&limit=2`, token)).body as Page
  assert.equal(linked.at, ago(3))
  assert.deepEqual(
    linked.messages.slice(-2).map((m) => m.id),
    [ago(3), ago(2)],
  )
  assert.ok(linked.newer_cursor)
  /* One not in this room is not opened on. */
  assert.equal(((await call(`${base}?at=${uuidv7()}`, token)).body as Page).at, null)

  /* Asked wrongly: a 400, never a cast the database refuses. */
  for (const q of [
    'from=yesterday',
    `from=${encodeURIComponent(midnight(3))}&cursor=${encodeURIComponent(win.next_cursor!)}`,
    `from=${encodeURIComponent(midnight(3))}&thread=${ago(3)}`,
    'at=not-an-id',
    `after=${encodeURIComponent(midnight(3))}`,
  ]) {
    assert.equal((await call(`${base}?${q}`, token)).status, 400, q)
  }
})
