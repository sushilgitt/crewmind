import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeDb, withActor, asWorker, uuidv7, makeOwner, addPerson, makeProject, bearerFor } from './helpers.js'
import { sendScheduledDue } from '../src/http/scheduled.js'
import { about } from '../src/push.js'
import { closeRealtime } from '../src/realtime.js'

/*
 * Scheduled messages. Its
 * author's alone until it goes; sent once, as its author, through the one
 * send there is; the room asked again when it goes; nothing lost while the
 * worker is stopped.
 */

after(async () => {
  await closeRealtime()
  await closeDb()
})

async function call(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  const r = await app.request(path, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}

const doc = (t: string, mention?: { id: string; label: string }) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        ...(mention
          ? [
              { type: 'mention', attrs: mention },
              { type: 'text', text: ' ' },
            ]
          : []),
        { type: 'text', text: t },
      ],
    },
  ],
})

async function room(ownerId: string, ws: string, project: string | null) {
  const id = uuidv7()
  await withActor(
    ownerId,
    (tx) => tx`insert into conversation (id, workspace_id, project_id, name) values (${id}, ${ws}, ${project}, 'general')`,
  )
  return id
}

async function say(token: string, roomId: string, words: string) {
  const id = uuidv7()
  const r = await call(`/api/conversations/${roomId}/messages`, token, { method: 'POST', body: { id, body: doc(words) } })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return id
}

type Scheduled = { id: string; conversation_id: string; parent_id: string | null; send_at: string; unsent: string | null; body: unknown }

async function schedule(token: string, roomId: string, body: unknown, extra: Record<string, unknown> = { preset: 'tomorrow' }) {
  const r = await call(`/api/conversations/${roomId}/scheduled-messages`, token, { method: 'POST', body: { body, ...extra } })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.scheduled_message as Scheduled
}

const mine = async (token: string, roomId?: string) =>
  (await call(`/api/scheduled-messages${roomId ? `?conversation_id=${roomId}` : ''}`, token)).body.scheduled_messages as Scheduled[]

/* Brought to now, as the worker's clock would find it — the API refuses a past moment. */
const due = (actorId: string, id: string) =>
  withActor(actorId, (tx) => tx`update scheduled_message set send_at = now() - interval '1 second' where id = ${id}`)

const said = async (actorId: string, roomId: string, words: string) => [
  ...(await withActor(
    actorId,
    (tx) => tx<{ id: string; author_id: string; created_at: Date; parent_id: string | null; also_in_room: boolean }[]>`
      select id, author_id, created_at, parent_id, also_in_room from message
      where conversation_id = ${roomId} and body::text like ${`%${words}%`} and deleted_at is null`,
  )),
]

const rowOf = async (actorId: string, id: string) =>
  (await withActor(actorId, (tx) => tx<{ unsent: string | null }[]>`select unsent from scheduled_message where id = ${id}`))[0]

test('scheduled in a room: listed to its author alone, edited, moved and deleted, and nothing in the room', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)

  const s = await schedule(samToken, r, doc('good morning, Lisbon'))
  assert.equal(s.conversation_id, r)
  assert.equal(s.unsent, null)
  assert.ok(Date.parse(s.send_at) > Date.now())
  assert.deepEqual(
    (await mine(samToken, r)).map((x) => x.id),
    [s.id],
  )
  assert.deepEqual(
    (await mine(samToken)).map((x) => x.id),
    [s.id],
  )
  // Nobody else sees it: not the owner, not in the room's history.
  assert.deepEqual(await mine(token, r), [])
  assert.equal((await withActor(ctx.actorId, (tx) => tx`select 1 from scheduled_message where id = ${s.id}`)).length, 0)
  const history = (await call(`/api/conversations/${r}/messages`, token)).body.messages as { body: unknown }[]
  assert.ok(!JSON.stringify(history).includes('Lisbon'))
  // Nor may anybody else touch it.
  assert.equal((await call(`/api/scheduled-messages/${s.id}`, token, { method: 'PATCH', body: { body: doc('mine now') } })).status, 404)
  assert.equal((await call(`/api/scheduled-messages/${s.id}/send`, token, { method: 'POST' })).status, 404)
  assert.equal((await call(`/api/scheduled-messages/${s.id}`, token, { method: 'DELETE' })).status, 404)

  // The words, then the moment.
  const edited = await call(`/api/scheduled-messages/${s.id}`, samToken, { method: 'PATCH', body: { body: doc('good morning, Porto') } })
  assert.equal(edited.status, 200)
  assert.ok(JSON.stringify((edited.body.scheduled_message as Scheduled).body).includes('Porto'))
  const moved = await call(`/api/scheduled-messages/${s.id}`, samToken, { method: 'PATCH', body: { preset: 'next_week' } })
  assert.equal(moved.status, 200)
  assert.notEqual((moved.body.scheduled_message as Scheduled).send_at, s.send_at)

  // Refused: a time gone, none, both, too far, a preset a message does not offer.
  const asks = [
    { at: '2020-01-01T09:00' },
    {},
    { at: '2030-01-01T09:00', preset: 'tomorrow' },
    { at: new Date(Date.now() + 400 * 86_400_000).toISOString() },
    { preset: 'later_today' },
  ]
  for (const ask of asks) {
    const res = await call(`/api/conversations/${r}/scheduled-messages`, samToken, { method: 'POST', body: { body: doc('x'), ...ask } })
    assert.equal(res.status, 400, JSON.stringify(ask))
  }
  assert.equal((await call(`/api/scheduled-messages/${s.id}`, samToken, { method: 'PATCH', body: { at: '2020-01-01T09:00' } })).status, 400)

  // Deleted: gone, and nothing was ever said.
  assert.equal((await call(`/api/scheduled-messages/${s.id}`, samToken, { method: 'DELETE' })).status, 200)
  assert.equal((await call(`/api/scheduled-messages/${s.id}`, samToken, { method: 'DELETE' })).status, 404)
  assert.deepEqual(await mine(samToken), [])
  assert.deepEqual(await said(ctx.actorId, r, 'Porto'), [])
})

test('another workspace sees nothing, and nothing is written round the endpoint', async () => {
  const a = await makeOwner()
  const b = await makeOwner()
  const p = await makeProject(a.ctx, a.workspaceId, 'Acme')
  const sam = await addPerson(a.ctx, a.workspaceId, 'member', [p])
  const ada = await addPerson(a.ctx, a.workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, a.workspaceId)
  const r = await room(a.ctx.actorId, a.workspaceId, p)
  const s = await schedule(samToken, r, doc('only ours'))

  // The other company: an empty list, and every call on it 404.
  assert.deepEqual(await mine(b.token), [])
  assert.equal((await call(`/api/scheduled-messages/${s.id}`, b.token, { method: 'PATCH', body: { body: doc('x') } })).status, 404)
  assert.equal((await call(`/api/scheduled-messages/${s.id}/send`, b.token, { method: 'POST' })).status, 404)
  assert.equal((await call(`/api/scheduled-messages/${s.id}`, b.token, { method: 'DELETE' })).status, 404)
  assert.equal(
    (await call(`/api/conversations/${r}/scheduled-messages`, b.token, { method: 'POST', body: { body: doc('in'), preset: 'tomorrow' } }))
      .status,
    404,
  )

  // A room Sam is not in — the owner's and Ada's — is not there to schedule into.
  const dm = (await call('/api/conversations/direct', a.token, { method: 'POST', body: { actor_ids: [ada.actorId] } })).body.id as string
  assert.equal(
    (await call(`/api/conversations/${dm}/scheduled-messages`, samToken, { method: 'POST', body: { body: doc('in'), preset: 'tomorrow' } }))
      .status,
    404,
  )
  // Nor round the endpoint: the policy asks the room, and the author is the writer.
  await assert.rejects(
    withActor(
      sam.actorId,
      (tx) => tx`insert into scheduled_message (id, workspace_id, conversation_id, actor_id, body, send_at)
                 values (${uuidv7()}, ${a.workspaceId}, ${dm}, ${sam.actorId}, '{}', now() + interval '1 day')`,
    ),
  )
  await assert.rejects(
    withActor(
      sam.actorId,
      (tx) => tx`insert into scheduled_message (id, workspace_id, conversation_id, actor_id, body, send_at)
                 values (${uuidv7()}, ${a.workspaceId}, ${r}, ${ada.actorId}, '{}', now() + interval '1 day')`,
    ),
    'nobody schedules a message as somebody else',
  )
  // Ada cannot move Sam's, nor carry it to another room.
  const moved = await withActor(ada.actorId, (tx) => tx`update scheduled_message set send_at = now() where id = ${s.id} returning id`)
  assert.equal(moved.length, 0)
  await assert.rejects(withActor(sam.actorId, (tx) => tx`update scheduled_message set conversation_id = ${dm} where id = ${s.id}`))
})

test('the worker sends it once, as its author, at the moment it goes, through the same send', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const ada = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  const head = await say(token, r, 'the launch plan')

  const top = await schedule(samToken, r, doc('wake up and read this', { id: ada.actorId, label: 'Ada' }))
  const reply = await schedule(samToken, r, doc('and the reply in the thread'), {
    preset: 'tomorrow',
    parent_id: head,
    also_in_room: true,
  })
  assert.equal(reply.parent_id, head)
  await due(sam.actorId, top.id)
  await due(sam.actorId, reply.id)
  const before = Date.now()

  // Two passes at once, and a third: each message once.
  await Promise.all([sendScheduledDue(), sendScheduledDue()])
  await sendScheduledDue()
  const [m] = await said(ctx.actorId, r, 'wake up and read this')
  assert.ok(m, 'sent')
  assert.equal((await said(ctx.actorId, r, 'wake up and read this')).length, 1)
  assert.equal(m.author_id, sam.actorId)
  assert.ok(m.created_at.getTime() >= before - 1000, 'its time is when it went')
  assert.notEqual(m.id, top.id, 'a new id, made when it went')
  const replies = await said(ctx.actorId, r, 'and the reply in the thread')
  assert.equal(replies.length, 1)
  assert.equal(replies[0]!.parent_id, head)
  assert.equal(replies[0]!.also_in_room, true)
  assert.deepEqual(await mine(samToken), [], 'sent, they are gone')

  // The same send: Ada, named, has her note; the thread's head its reply.
  const notes = await withActor(
    ada.actorId,
    (tx) => tx<{ reason: string }[]>`
      select reason::text from notification where actor_id = ${ada.actorId} and object_id = ${r} and deleted_at is null`,
  )
  assert.ok(
    notes.some((n) => n.reason === 'mentioned'),
    JSON.stringify(notes),
  )
  const owner = await withActor(
    ctx.actorId,
    (tx) => tx<{ reason: string }[]>`
      select reason::text from notification where actor_id = ${ctx.actorId} and object_id = ${r} and deleted_at is null`,
  )
  assert.ok(
    owner.some((n) => n.reason === 'replied'),
    JSON.stringify(owner),
  )
})

test('a stopped worker loses nothing, and one that died half-way is sent on a later pass, once', async () => {
  const { ctx, workspaceId } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  const s = await schedule(samToken, r, doc('sent late, never lost'))
  await due(sam.actorId, s.id)

  // Nobody running: it waits.
  assert.equal((await mine(samToken)).length, 1)
  // Claimed by a worker that then died: not given out again at once…
  const claimed = await asWorker((tx) => tx<{ id: string }[]>`select id from claim_scheduled_messages(100)`)
  assert.ok(claimed.some((c) => c.id === s.id))
  await sendScheduledDue()
  assert.equal((await said(ctx.actorId, r, 'never lost')).length, 0)
  // …and a minute on, claimed again and sent.
  await withActor(sam.actorId, (tx) => tx`update scheduled_message set claimed_at = now() - interval '2 minutes' where id = ${s.id}`)
  await sendScheduledDue()
  assert.equal((await said(ctx.actorId, r, 'never lost')).length, 1)
  await sendScheduledDue()
  assert.equal((await said(ctx.actorId, r, 'never lost')).length, 1)
})

test('send now: at once, as the worker would, and once', async () => {
  const { ctx, workspaceId } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  const s = await schedule(samToken, r, doc('no need to wait'))
  const sent = await call(`/api/scheduled-messages/${s.id}/send`, samToken, { method: 'POST' })
  assert.equal(sent.status, 201, JSON.stringify(sent.body))
  const [m] = await said(ctx.actorId, r, 'no need to wait')
  assert.equal(m?.id, sent.body.id)
  assert.equal(m?.author_id, sam.actorId)
  assert.equal((await call(`/api/scheduled-messages/${s.id}/send`, samToken, { method: 'POST' })).status, 404)
  assert.deepEqual(await mine(samToken), [])
})

test('rights asked again when it goes: a room lost, or the thread gone, keeps it unsent and says so', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  const head = await say(token, r, 'a thread that goes')

  const lost = await schedule(samToken, r, doc('to a room Sam leaves'))
  const orphan = await schedule(samToken, r, doc('to a thread deleted'), { preset: 'tomorrow', parent_id: head })
  assert.ok((await call(`/api/messages/${head}`, token, { method: 'DELETE' })).status < 300)
  await due(sam.actorId, orphan.id)
  await sendScheduledDue()
  assert.equal((await rowOf(sam.actorId, orphan.id))?.unsent, 'thread')
  assert.deepEqual(await said(ctx.actorId, r, 'to a thread deleted'), [])

  // Taken off the project before the moment comes.
  await due(sam.actorId, lost.id)
  assert.equal((await call(`/api/projects/${p}/members/${sam.actorId}`, token, { method: 'DELETE' })).status, 200)
  await sendScheduledDue()
  assert.deepEqual(await said(ctx.actorId, r, 'Sam leaves'), [])
  assert.equal((await rowOf(sam.actorId, lost.id))?.unsent, 'room')
  // Its words are kept, for Sam to read on the Chat page.
  const kept = await mine(samToken)
  assert.ok(JSON.stringify(kept).includes('Sam leaves'))
  // A new time needs the room back; Send now is not offered on it.
  const again = await call(`/api/scheduled-messages/${lost.id}`, samToken, { method: 'PATCH', body: { preset: 'tomorrow' } })
  assert.equal(again.status, 409)
  assert.equal(again.body.error && (again.body.error as { reason: string }).reason, 'room')
  assert.equal((await call(`/api/scheduled-messages/${lost.id}/send`, samToken, { method: 'POST' })).status, 404)
  // Sending more there is refused at once.
  assert.equal(
    (await call(`/api/conversations/${r}/scheduled-messages`, samToken, { method: 'POST', body: { body: doc('x'), preset: 'tomorrow' } }))
      .status,
    404,
  )

  // Sam is told — about Sam, naming no room and no words — and the note opens the Chat page.
  const notes = await withActor(
    sam.actorId,
    (tx) => tx<{ id: string; reason: string; object_type: string; object_id: string; what: string }[]>`
      select id, reason::text, object_type::text, object_id, what from notification
      where actor_id = ${sam.actorId} and reason = 'unsent' and deleted_at is null`,
  )
  assert.equal(notes.length, 1, 'merged while unread')
  assert.equal(notes[0]!.object_type, 'actor')
  assert.equal(notes[0]!.object_id, sam.actorId)
  assert.equal(notes[0]!.what, 'A scheduled message wasn’t sent')
  const box = (await call('/api/inbox', samToken)).body as { notifications: { reason: string }[]; unread: Record<string, string> }
  assert.ok(box.notifications.some((n) => n.reason === 'unsent'))
  assert.equal(Number(box.unread.unsent), 1)
  const push = await about(
    {
      id: notes[0]!.id,
      workspace_id: workspaceId,
      actor_id: sam.actorId,
      reason: 'unsent',
      object_type: 'actor',
      object_id: sam.actorId,
      what: notes[0]!.what,
    },
    'en',
  )
  assert.equal(push?.title, 'Message not sent')
  assert.ok(push?.url.endsWith('/chat'), push?.url)
  assert.ok(!JSON.stringify(push).includes('Sam leaves'))
  assert.ok(!JSON.stringify(push).includes('general'))

  // Deleted, it is gone.
  assert.equal((await call(`/api/scheduled-messages/${lost.id}`, samToken, { method: 'DELETE' })).status, 200)
})

test('leaving the workspace takes them, and a hundred waiting is the most', async () => {
  const { ctx, workspaceId } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  await schedule(samToken, r, doc('before leaving'))

  const ended = await withActor(
    ctx.actorId,
    (tx) => tx`update membership set deleted_at = now() where actor_id = ${sam.actorId} and workspace_id = ${workspaceId}
               and deleted_at is null returning id`,
  )
  await withActor(ctx.actorId, (tx) => tx`update membership set deleted_at = null where id = ${ended[0]!.id}`)
  assert.deepEqual(await mine(samToken), [])

  await withActor(
    sam.actorId,
    (tx) => tx`insert into scheduled_message (id, workspace_id, conversation_id, actor_id, body, send_at)
               select gen_random_uuid(), ${workspaceId}, ${r}, ${sam.actorId}, '{}', now() + interval '1 day'
               from generate_series(1, 100)`,
  )
  const full = await call(`/api/conversations/${r}/scheduled-messages`, samToken, {
    method: 'POST',
    body: { body: doc('one more'), preset: 'tomorrow' },
  })
  assert.equal(full.status, 400)
  // The list is paged by the moment and the id, every row once.
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const page = (await call(`/api/scheduled-messages?limit=30${cursor ? `&cursor=${cursor}` : ''}`, samToken)).body as {
      scheduled_messages: Scheduled[]
      next_cursor: string | null
    }
    for (const s of page.scheduled_messages) seen.add(s.id)
    cursor = page.next_cursor
  } while (cursor)
  assert.equal(seen.size, 100)
  assert.equal((await call('/api/scheduled-messages?cursor=nonsense', samToken)).status, 400)
})
