import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeDb, withActor, uuidv7, makeOwner, addPerson, makeProject, bearerFor, asTableOwner } from './helpers.js'
import { remindChosenDue } from '../src/digest.js'
import { about } from '../src/push.js'
import { closeRealtime } from '../src/realtime.js'

/*
 * Remind me on a message and on an announcement.
 * The task's rule twice more:
 * only on what you can read, nobody else's, and asked again when it comes.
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

const doc = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })

async function room(ownerId: string, ws: string, project: string | null) {
  const id = uuidv7()
  await withActor(
    ownerId,
    (tx) => tx`insert into conversation (id, workspace_id, project_id, name) values (${id}, ${ws}, ${project}, 'general')`,
  )
  return id
}

async function say(token: string, roomId: string, words: string, parent?: string) {
  const id = uuidv7()
  const r = await call(`/api/conversations/${roomId}/messages`, token, {
    method: 'POST',
    body: { id, body: doc(words), ...(parent ? { parent_id: parent } : {}) },
  })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return id
}

async function announce(token: string, project: string, title: string, publish = true) {
  const r = await call(`/api/projects/${project}/posts`, token, { method: 'POST', body: { title, body: doc('news'), publish } })
  assert.ok(r.status < 300, JSON.stringify(r.body))
  return (r.body.id ?? (r.body.post as { id: string })?.id) as string
}

const set = (kind: 'messages' | 'posts', id: string, token: string, body: unknown = { preset: 'tomorrow' }) =>
  call(`/api/${kind}/${id}/reminder`, token, { method: 'PUT', body })

/* Brought to now, as the worker's clock would find it — the API refuses a past moment. */
/* As the tables' owner: a reminder is made due after its person may have
   lost the room, which their own session can no longer touch. */
const due = (actorId: string, table: 'message_reminder' | 'post_reminder', key: 'message_id' | 'post_id', id: string) => {
  const sql = asTableOwner()
  return sql`update ${sql(table)} set at = now() - interval '1 second' where ${sql(key)} = ${id} and actor_id = ${actorId}`
}

const notesAbout = async (actorId: string, id: string) => [
  ...(await withActor(
    actorId,
    (tx) => tx<{ id: string; reason: string; object_type: string; what: string | null }[]>`
      select id, reason::text, object_type::text, what from notification
      where actor_id = ${actorId} and object_id = ${id} and deleted_at is null order by created_at`,
  )),
]

const rows = (actorId: string, table: 'message_reminder' | 'post_reminder') =>
  withActor(actorId, (tx) => tx`select * from ${tx(table)} where actor_id = ${actorId}`)

test('a message: set, read back as yours only, moved and cleared', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  const m = await say(token, r, 'the printer wants the files by Thursday')

  const put = await set('messages', m, samToken)
  assert.equal(put.status, 200)
  const at = (put.body.reminder as { at: string }).at
  type Listed = { id: string; reminder_at: string | null }
  const listed = async (t: string) =>
    ((await call(`/api/conversations/${r}/messages`, t)).body.messages as Listed[]).find((x) => x.id === m)!
  assert.equal(new Date((await listed(samToken)).reminder_at!).toISOString(), at)
  // The owner reads the same message and not Sam's reminder on it.
  assert.equal((await listed(token)).reminder_at, null)
  assert.equal((await withActor(ctx.actorId, (tx) => tx`select * from message_reminder`)).length, 0)

  // Moved, not added.
  assert.equal((await set('messages', m, samToken, { preset: 'next_week' })).status, 200)
  assert.equal((await rows(sam.actorId, 'message_reminder')).length, 1)
  // Refused as a task's is: a time gone, or none.
  assert.equal((await set('messages', m, samToken, { at: '2020-01-01T09:00' })).status, 400)
  assert.equal((await set('messages', m, samToken, {})).status, 400)
  // Cleared, and clearing nothing is a state asked for.
  assert.equal((await call(`/api/messages/${m}/reminder`, samToken, { method: 'DELETE' })).status, 200)
  assert.equal((await call(`/api/messages/${m}/reminder`, samToken, { method: 'DELETE' })).status, 200)
  assert.equal((await listed(samToken)).reminder_at, null)
})

test('a message in a room you are not in is not there to be reminded of, by the endpoint or round it', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const elsewhere = await makeProject(ctx, workspaceId, 'Private')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const ada = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  // A project Sam is not on, and a conversation of the owner and Ada.
  const hidden = await say(token, await room(ctx.actorId, workspaceId, elsewhere), 'not for Sam')
  const dm = (await call('/api/conversations/direct', token, { method: 'POST', body: { actor_ids: [ada.actorId] } })).body.id as string
  const between = await say(token, dm, 'just us two')

  for (const id of [hidden, between, uuidv7()]) {
    assert.equal((await set('messages', id, samToken)).status, 404, id)
    assert.equal((await call(`/api/messages/${id}/reminder`, samToken, { method: 'DELETE' })).status, 404, id)
  }
  assert.equal((await call('/api/messages/not-an-id/reminder', samToken, { method: 'PUT', body: { preset: 'tomorrow' } })).status, 404)
  // Nor written round the endpoint: the policy asks the message's own.
  await assert.rejects(
    withActor(
      sam.actorId,
      (tx) => tx`insert into message_reminder (workspace_id, message_id, actor_id, at)
                 values (${workspaceId}, ${between}, ${sam.actorId}, now() + interval '1 day')`,
    ),
  )
  // Nor for somebody else.
  const mine = await say(token, await room(ctx.actorId, workspaceId, p), 'for everyone')
  await assert.rejects(
    withActor(
      sam.actorId,
      (tx) => tx`insert into message_reminder (workspace_id, message_id, actor_id, at)
                 values (${workspaceId}, ${mine}, ${ctx.actorId}, now() + interval '1 day')`,
    ),
    'nobody sets one for somebody else',
  )
  // Nothing of any of it was kept.
  assert.equal((await rows(sam.actorId, 'message_reminder')).length, 0)
})

test('it comes once, opens the message where it was said, and says nothing of what it said on a lock screen', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const r = await room(ctx.actorId, workspaceId, p)
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const root = await say(samToken, r, 'the launch moves to Friday')
  const reply = await say(samToken, r, 'and the press release with it', root)

  for (const id of [root, reply]) assert.equal((await set('messages', id, token)).status, 200)
  await due(ctx.actorId, 'message_reminder', 'message_id', root)
  await due(ctx.actorId, 'message_reminder', 'message_id', reply)
  await Promise.all([remindChosenDue(), remindChosenDue()])
  await remindChosenDue()

  for (const id of [root, reply]) {
    const told = await notesAbout(ctx.actorId, id)
    assert.deepEqual(
      told.map((n) => [n.reason, n.object_type, n.what]),
      [['reminder', 'message', 'Reminder']],
    )
  }
  assert.equal((await rows(ctx.actorId, 'message_reminder')).length, 0, 'sent, they are gone')

  // In the inbox, with the room and the message to open at.
  const box = (await call('/api/inbox', token)).body as {
    notifications: {
      object_id: string
      reason: string
      conversation_id: string
      said_id: string
      said_thread: string
      said: string
      project_id: string
    }[]
    unread: Record<string, string>
  }
  const atRoot = box.notifications.find((n) => n.object_id === root)!
  assert.equal(atRoot.reason, 'reminder')
  assert.equal(atRoot.conversation_id, r)
  assert.equal(atRoot.said_id, root)
  assert.equal(atRoot.said_thread, root)
  assert.equal(atRoot.said, 'the launch moves to Friday')
  assert.equal(atRoot.project_id, p)
  const atReply = box.notifications.find((n) => n.object_id === reply)!
  assert.equal(atReply.said_thread, root, 'a reply opens in its thread')
  assert.equal(Number(box.unread.reminder), 2)

  // The push names the room, never the words, and opens at the message.
  const [note] = await notesAbout(ctx.actorId, reply)
  const push = await about(
    {
      id: note!.id,
      workspace_id: workspaceId,
      actor_id: ctx.actorId,
      reason: 'reminder',
      object_type: 'message',
      object_id: reply,
      what: 'Reminder',
    },
    'en',
  )
  assert.equal(push?.title, '#general')
  assert.equal(push?.body, 'Reminder')
  assert.ok(push?.url.endsWith(`/chat/${r}/${root}/${reply}`), push?.url)
  assert.ok(!JSON.stringify(push).includes('press release'))
})

test('lost access, or the message gone, before the moment: nothing is sent, nothing is listed, and the reminder goes', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  const kept = await say(token, r, 'Sam will lose this room')
  const deleted = await say(token, r, 'this one goes')

  assert.equal((await set('messages', kept, samToken)).status, 200)
  assert.equal((await set('messages', deleted, token)).status, 200)
  // Taken off the project before the moment; the other message deleted.
  assert.equal((await call(`/api/projects/${p}/members/${sam.actorId}`, token, { method: 'DELETE' })).status, 200)
  assert.equal((await call(`/api/messages/${deleted}`, token, { method: 'DELETE' })).status < 300, true)
  /* Due only now, after the changes: a pass another test file runs on the
     shared database meanwhile would otherwise send them between the two. */
  await due(sam.actorId, 'message_reminder', 'message_id', kept)
  await due(ctx.actorId, 'message_reminder', 'message_id', deleted)

  await remindChosenDue()
  assert.deepEqual(await notesAbout(sam.actorId, kept), [])
  assert.deepEqual(await notesAbout(ctx.actorId, deleted), [])
  assert.equal((await rows(sam.actorId, 'message_reminder')).length, 0)
  assert.equal((await rows(ctx.actorId, 'message_reminder')).length, 0)
  // And a note about a message the reader can no longer open — one written
  // before they lost the room — is not listed.
  await withActor(
    sam.actorId,
    (tx) => tx`insert into notification (id, workspace_id, actor_id, reason, object_type, object_id, what, kind)
               values (${uuidv7()}, ${workspaceId}, ${sam.actorId}, 'reminder', 'message', ${kept}, 'Reminder', 'reminder')`,
  )
  const box = (await call('/api/inbox', samToken)).body as { notifications: { object_id: string }[] }
  assert.ok(!box.notifications.some((n) => n.object_id === kept))
})

test('an announcement: published only, yours only, and re-checked when it comes', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const elsewhere = await makeProject(ctx, workspaceId, 'Private')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const news = await announce(token, p, 'Live on Monday')
  const draft = await announce(token, p, 'Not yet', false)
  const hidden = await announce(token, elsewhere, 'Elsewhere')

  // Sam's, read back on the announcement as Sam's alone.
  assert.equal((await set('posts', news, samToken)).status, 200)
  const reminderOf = async (t: string) =>
    ((await call(`/api/posts/${news}`, t)).body.post as { my_reminder: { at: string } | null }).my_reminder
  assert.ok(await reminderOf(samToken))
  assert.equal(await reminderOf(token), null)
  // A draft is its author's, in their drafts; a project Sam is not on is not there.
  assert.equal((await set('posts', draft, token)).status, 404)
  assert.equal((await set('posts', draft, samToken)).status, 404)
  assert.equal((await set('posts', hidden, samToken)).status, 404)
  await assert.rejects(
    withActor(
      sam.actorId,
      (tx) => tx`insert into post_reminder (workspace_id, post_id, actor_id, at)
                 values (${workspaceId}, ${hidden}, ${sam.actorId}, now() + interval '1 day')`,
    ),
  )

  // It comes, and opens the announcement.
  await due(sam.actorId, 'post_reminder', 'post_id', news)
  await remindChosenDue()
  const told = await notesAbout(sam.actorId, news)
  assert.deepEqual(
    told.filter((n) => n.reason === 'reminder').map((n) => [n.object_type, n.what]),
    [['post', 'Reminder']],
  )
  const push = await about(
    {
      id: told.at(-1)!.id,
      workspace_id: workspaceId,
      actor_id: sam.actorId,
      reason: 'reminder',
      object_type: 'post',
      object_id: news,
      what: 'Reminder',
    },
    'en',
  )
  assert.equal(push?.title, 'Live on Monday')
  assert.match(push?.url ?? '', /\/posts\/\d+$/)

  // Set again, then the announcement deleted before the moment: nothing.
  assert.equal((await set('posts', news, samToken)).status, 200)
  await due(sam.actorId, 'post_reminder', 'post_id', news)
  assert.ok((await call(`/api/posts/${news}`, token, { method: 'DELETE' })).status < 300)
  await remindChosenDue()
  assert.equal((await notesAbout(sam.actorId, news)).filter((n) => n.reason === 'reminder').length, 1)
  assert.equal((await rows(sam.actorId, 'post_reminder')).length, 0)
})

test('leaving the workspace takes them, and one ceiling holds across tasks, messages and announcements', async () => {
  const { ctx, workspaceId, token } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const sam = await addPerson(ctx, workspaceId, 'member', [p])
  const samToken = await bearerFor(sam.actorId, workspaceId)
  const r = await room(ctx.actorId, workspaceId, p)
  const m = await say(token, r, 'hello')
  const news = await announce(token, p, 'Hello')
  assert.equal((await set('messages', m, samToken)).status, 200)
  assert.equal((await set('posts', news, samToken)).status, 200)

  const ended = await withActor(
    ctx.actorId,
    (tx) => tx`update membership set deleted_at = now() where actor_id = ${sam.actorId} and workspace_id = ${workspaceId}
               and deleted_at is null returning id`,
  )
  await withActor(ctx.actorId, (tx) => tx`update membership set deleted_at = null where id = ${ended[0]!.id}`)
  assert.equal((await rows(sam.actorId, 'message_reminder')).length, 0)
  assert.equal((await rows(sam.actorId, 'post_reminder')).length, 0)

  // Five hundred waiting on tasks: a message is refused, moving a task's is not.
  const many: string[] = []
  for (let i = 0; i < 500; i++) many.push(uuidv7())
  await withActor(ctx.actorId, async (tx) => {
    await tx`insert into task (id, workspace_id, project_id, author_id, title, sort_key)
             select x, ${workspaceId}, ${p}, ${ctx.actorId}, 'Many', 'a0' from unnest(${many}::uuid[]) x`
    await tx`insert into task_reminder (workspace_id, task_id, actor_id, at)
             select ${workspaceId}, x, ${ctx.actorId}, now() + interval '1 day' from unnest(${many}::uuid[]) x`
  })
  assert.equal((await set('messages', m, token)).status, 400)
  assert.equal((await set('posts', news, token)).status, 400)
  assert.equal((await call(`/api/tasks/${many[0]}/reminder`, token, { method: 'PUT', body: { preset: 'next_week' } })).status, 200)
})
