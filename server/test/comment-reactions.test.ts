import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { addPerson, asTableOwner, bearerFor, closeDb, inWorkspace, makeOwner, makeProject, uuidv7, withActor } from './helpers.js'

after(async () => {
  await closeRealtime()
  await closeDb()
})

/*
 * An emoji on a comment. The
 * chat's reaction on a comment: whoever can read the comment, and nobody
 * else; one per person per emoji; nobody told.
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

const thumbs = encodeURIComponent('👍')

test('whoever can read a comment reacts to it, once per emoji, and takes it back', async () => {
  const { ctx, workspaceId, token: owner } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const t = uuidv7()
  await withActor(ctx.actorId, async (tx) => {
    await tx`insert into task (id, workspace_id, project_id, author_id, title, sort_key)
             values (${t}, ${workspaceId}, ${p}, ${ctx.actorId}, 'Ship it', 'a0')`
  })
  const said = await call(`/api/tasks/${t}/comments`, owner, 'POST', { body: doc('done, here is the PR') })
  assert.equal(said.status, 201, JSON.stringify(said.body))
  const id = said.body.id as string

  /* Somebody on the project who may read it and not write in it. */
  const reader = await addPerson(ctx, workspaceId, 'member', [p], [])
  const asReader = await bearerFor(reader.actorId, workspaceId)
  /* And somebody in the workspace who is not on the project. */
  const stranger = await addPerson(ctx, workspaceId, 'member', [])
  const asStranger = await bearerFor(stranger.actorId, workspaceId)

  assert.equal((await call(`/api/comments/${id}/reactions/${thumbs}`, owner, 'PUT')).status, 204)
  assert.equal((await call(`/api/comments/${id}/reactions/${thumbs}`, owner, 'PUT')).status, 204, 'twice is once')
  assert.equal((await call(`/api/comments/${id}/reactions/${thumbs}`, asReader, 'PUT')).status, 204, 'a reader reacts')
  assert.equal((await call(`/api/comments/${id}/reactions/${encodeURIComponent('🎉')}`, asReader, 'PUT')).status, 204)

  /* Not seen, not there: a 404, and nothing written. */
  assert.equal((await call(`/api/comments/${id}/reactions/${thumbs}`, asStranger, 'PUT')).status, 404)
  assert.equal((await call(`/api/comments/${uuidv7()}/reactions/${thumbs}`, owner, 'PUT')).status, 404)
  assert.equal((await call(`/api/comments/${id}/reactions/not-an-emoji`, owner, 'PUT')).status, 400)

  const read = await call(`/api/tasks/${t}`, owner)
  const c = (read.body.comments as { id: string; reactions: { emoji: string; actors: string[]; names: string[] }[] }[]).find(
    (x) => x.id === id,
  )!
  assert.deepEqual(
    c.reactions.map((r) => [r.emoji, r.actors, r.names]),
    [
      ['👍', [ctx.actorId, reader.actorId], [read.body.comments.find((x: { id: string }) => x.id === id).author_name, 'member']],
      ['🎉', [reader.actorId], ['member']],
    ],
  )
  /* The same through the comments' own page. */
  const page = await call(`/api/tasks/${t}/comments`, asReader)
  assert.equal(page.body.comments[0].reactions.length, 2)

  /* Taken back: only one's own. */
  assert.equal((await call(`/api/comments/${id}/reactions/${thumbs}`, asReader, 'DELETE')).status, 204)
  const after = await call(`/api/tasks/${t}/comments`, owner)
  assert.deepEqual(
    after.body.comments[0].reactions.map((r: { emoji: string; actors: string[] }) => [r.emoji, r.actors]),
    [
      ['👍', [ctx.actorId]],
      ['🎉', [reader.actorId]],
    ],
  )

  /* Nobody was told: no notification about it for the comment's author. */
  const [n] = await asTableOwner()<{ n: number }[]>`
    select count(*)::int as n from notification where actor_id = ${ctx.actorId} and object_id = ${t}`
  assert.equal(n?.n, 0)

  /* The stranger reads none of them, straight from the table. */
  const seen = await inWorkspace(stranger.actorId, workspaceId, (tx) => tx`select 1 from message_reaction where comment_id = ${id}`)
  assert.equal(seen.length, 0)
  /* And cannot write one in by hand either. */
  await assert.rejects(
    inWorkspace(
      stranger.actorId,
      workspaceId,
      (tx) => tx`insert into message_reaction (id, workspace_id, comment_id, actor_id, emoji)
                values (${uuidv7()}, ${workspaceId}, ${id}, ${stranger.actorId}, '👀')`,
    ),
  )
  /* A row on both a message and a comment, or on neither, is refused. */
  await assert.rejects(
    asTableOwner()`insert into message_reaction (id, workspace_id, actor_id, emoji)
                   values (${uuidv7()}, ${workspaceId}, ${ctx.actorId}, '👀')`,
  )
})

test('a deleted comment takes no reaction, and an announcement’s comment takes one', async () => {
  const { ctx, workspaceId, token: owner } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const post = await call(`/api/projects/${p}/posts`, owner, 'POST', { title: 'News', body: doc('We shipped.') })
  assert.ok(post.status < 300, JSON.stringify(post.body))
  const said = await call(`/api/posts/${post.body.id}/comments`, owner, 'POST', { body: doc('Nice') })
  assert.equal(said.status, 201, JSON.stringify(said.body))
  assert.equal((await call(`/api/comments/${said.body.id}/reactions/${thumbs}`, owner, 'PUT')).status, 204)
  const read = await call(`/api/posts/${post.body.id}/comments`, owner)
  assert.equal(read.body.comments[0].reactions[0].emoji, '👍')

  assert.equal((await call(`/api/comments/${said.body.id}`, owner, 'DELETE')).status, 200)
  assert.equal((await call(`/api/comments/${said.body.id}/reactions/${encodeURIComponent('🎉')}`, owner, 'PUT')).status, 404)
})
