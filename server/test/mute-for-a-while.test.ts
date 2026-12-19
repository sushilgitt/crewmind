import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, withActor, makeOwner, addPerson, makeProject, bearerFor, asTableOwner, stamp } from './helpers.js'
import { startSession } from '../src/auth/flows.js'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { chatWaiting } from '../src/waiting.js'

/*
 * A room muted for a while.
 * "An hour later" is the moment written in the past, never a
 * clock waited on: every reader compares with now(), so that is the whole
 * of the hour going by.
 */

after(async () => {
  await closeRealtime()
  await closeDb()
})

const call = (token: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const text = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })
const naming = (id: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id, label: 'You' } }] }],
})

type Listed = { id: string; notify: string; muted_until: string | null; unread: string; mentions: string }
async function listed(token: string, id: string): Promise<Listed> {
  const r = await call(token, 'GET', '/api/conversations')
  return ((await r.json()) as { conversations: Listed[] }).conversations.find((c) => c.id === id)!
}

/** Notes about this room that reached this person — the inbox, and what push and email are sent from. */
async function told(actorId: string, room: string): Promise<number> {
  const [r] = await asTableOwner()<{ n: number }[]>`
    select count(*)::int as n from notification where actor_id = ${actorId} and object_id = ${room}`
  return r!.n
}

/** The hour going by: the moment the mute ends, written in the past. */
async function anHourLater(actorId: string, room: string) {
  await asTableOwner()`
    update conversation_member set muted_until = now() - interval '1 second'
    where conversation_id = ${room} and actor_id = ${actorId} and deleted_at is null`
}

async function pair() {
  const owner = await makeOwner()
  const sam = await addPerson(owner.ctx, owner.workspaceId, 'member')
  const tSam = await bearerFor(sam.actorId, owner.workspaceId)
  const { id } = (await (await call(owner.token, 'POST', '/api/conversations/direct', { actor_ids: [sam.actorId] })).json()) as {
    id: string
  }
  return { owner, sam, tSam, room: id }
}

test('muted for an hour, a direct message tells nobody, and an hour later it does again with nobody doing anything', async () => {
  const { owner, tSam, room } = await pair()
  const me = owner.ctx.actorId
  /* What the icon already counts from elsewhere in a new workspace. */
  const base = await withActor(me, (tx) => chatWaiting(tx))

  const put = await call(owner.token, 'PUT', `/api/conversations/${room}/notify`, { notify: 'none', preset: 'hour' })
  assert.equal(put.status, 200)
  const said = (await put.json()) as { notify: string; muted_until: string }
  assert.equal(said.notify, 'none')
  const ends = Date.parse(said.muted_until) - Date.now()
  assert.ok(ends > 55 * 60_000 && ends <= 60 * 60_000, `about an hour from now, was ${ends} ms`)
  const row = await listed(owner.token, room)
  assert.equal(row.notify, 'none')
  assert.equal(row.muted_until, said.muted_until)

  // While it runs: neither a message nor my name reaches me — a mention does not break through.
  assert.equal((await call(tSam, 'POST', `/api/conversations/${room}/messages`, { body: text('lunch?') })).status, 201)
  assert.equal((await call(tSam, 'POST', `/api/conversations/${room}/messages`, { body: naming(me) })).status, 201)
  assert.equal(await told(me, room), 0)
  assert.equal(Number((await listed(owner.token, room)).mentions), 0)
  // And nothing on the icon's number from it.
  assert.equal(await withActor(me, (tx) => chatWaiting(tx)), base)

  await anHourLater(me, room)

  // The level as it is now, and no moment to show.
  const back = await listed(owner.token, room)
  assert.equal(back.notify, 'all')
  assert.equal(back.muted_until, null)
  // What arrived while it ran is unread, counted as a loud room counts it.
  assert.equal(Number(back.unread), 2)
  assert.equal(await withActor(me, (tx) => chatWaiting(tx)), base + 2)
  // And the next message reaches me, with no setting touched.
  assert.equal((await call(tSam, 'POST', `/api/conversations/${room}/messages`, { body: text('still on?') })).status, 201)
  assert.equal(await told(me, room), 1)
})

test('muted until I turn it back on stays muted, and choosing a level ends a while', async () => {
  const { owner, tSam, room } = await pair()
  const me = owner.ctx.actorId

  assert.equal((await call(owner.token, 'PUT', `/api/conversations/${room}/notify`, { notify: 'none' })).status, 200)
  const [kept] = await asTableOwner()<{ muted_until: Date | null }[]>`
    select muted_until from conversation_member where conversation_id = ${room} and actor_id = ${me}`
  assert.equal(kept!.muted_until, null)
  assert.equal((await listed(owner.token, room)).notify, 'none')
  await call(tSam, 'POST', `/api/conversations/${room}/messages`, { body: text('one') })
  assert.equal(await told(me, room), 0)

  // For a while, then a level chosen again: the while is over.
  await call(owner.token, 'PUT', `/api/conversations/${room}/notify`, { notify: 'none', preset: 'tomorrow' })
  assert.ok((await listed(owner.token, room)).muted_until)
  const loud = await call(owner.token, 'PUT', `/api/conversations/${room}/notify`, { notify: 'all' })
  assert.deepEqual(await loud.json(), { ok: true, notify: 'all', muted_until: null })
  assert.equal((await listed(owner.token, room)).muted_until, null)
  await call(tSam, 'POST', `/api/conversations/${room}/messages`, { body: text('two') })
  assert.equal(await told(me, room), 1)
})

test('somebody else muting the room changes nothing for me, and another workspace cannot mute it', async () => {
  const { owner, sam, tSam, room } = await pair()
  assert.equal((await call(tSam, 'PUT', `/api/conversations/${room}/notify`, { notify: 'none', preset: 'hour' })).status, 200)
  assert.equal((await listed(owner.token, room)).notify, 'all')
  assert.equal((await listed(owner.token, room)).muted_until, null)
  await call(tSam, 'POST', `/api/conversations/${room}/messages`, { body: text('hello') })
  assert.equal(await told(owner.ctx.actorId, room), 1)
  // Sam's own is still running.
  assert.ok((await listed(tSam, room)).muted_until)

  // Another company's owner cannot reach the room to mute it, nor learn it is there.
  const other = await makeOwner()
  assert.equal((await call(other.token, 'PUT', `/api/conversations/${room}/notify`, { notify: 'none', preset: 'hour' })).status, 404)
  const [rows] = await asTableOwner()<{ n: number }[]>`
    select count(*)::int as n from conversation_member where conversation_id = ${room} and workspace_id <> ${owner.workspaceId}`
  assert.equal(rows!.n, 0)
  assert.equal(sam.workspaceId, owner.workspaceId)
})

test('a while is a time to come, within a year, and only for a room turned down', async () => {
  const { owner, room } = await pair()
  const put = (body: unknown) => call(owner.token, 'PUT', `/api/conversations/${room}/notify`, body)
  assert.equal((await put({ notify: 'all', preset: 'hour' })).status, 400)
  assert.equal((await put({ notify: 'none', until: new Date(Date.now() - 60_000).toISOString() })).status, 400)
  assert.equal((await put({ notify: 'none', until: new Date(Date.now() + 400 * 86_400_000).toISOString() })).status, 400)
  assert.equal((await put({ notify: 'none', until: 'soon' })).status, 400)
  assert.equal((await put({ notify: 'none', preset: 'someday' })).status, 400)
  assert.equal((await put({ notify: 'none', preset: 'hour', until: new Date(Date.now() + 60_000).toISOString() })).status, 400)
  // Mentions only can be for a while too, through the endpoint.
  const at = new Date(Date.now() + 2 * 3_600_000).toISOString()
  const ok = await put({ notify: 'mentions', until: at })
  assert.equal(ok.status, 200)
  assert.equal(((await ok.json()) as { muted_until: string }).muted_until, at)
})

test('until Monday is the coming Monday at nine on the account’s own clock', async () => {
  const { owner, room } = await pair()
  await asTableOwner()`update app_user set timezone = 'Asia/Tokyo' where actor_id = ${owner.ctx.actorId}`
  const r = await call(owner.token, 'PUT', `/api/conversations/${room}/notify`, { notify: 'none', preset: 'monday' })
  assert.equal(r.status, 200)
  const at = new Date(((await r.json()) as { muted_until: string }).muted_until)
  const there = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tokyo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at)
  assert.equal(there, 'Mon 09:00')
  const ahead = at.getTime() - Date.now()
  assert.ok(ahead > 0 && ahead <= 7 * 86_400_000, `within a week, was ${ahead} ms`)
})

test('leaving an open channel ends a while: it is mentions for good', async () => {
  const owner = await makeOwner()
  const p = await makeProject(owner.ctx, owner.workspaceId, 'Acme')
  const sam = await addPerson(owner.ctx, owner.workspaceId, 'member', [p])
  const tSam = (await startSession(sam.actorId, owner.workspaceId, {}, null)).access_token
  const made = await call(owner.token, 'POST', `/api/projects/${p}/conversations`, { name: `team-${stamp().slice(-5)}` })
  const room = ((await made.json()) as { id: string }).id
  assert.equal((await call(tSam, 'PUT', `/api/conversations/${room}/notify`, { notify: 'none', preset: 'hour' })).status, 200)
  assert.equal((await call(tSam, 'POST', `/api/conversations/${room}/leave`)).status, 200)
  const row = await listed(tSam, room)
  assert.equal(row.notify, 'mentions')
  assert.equal(row.muted_until, null)
})
