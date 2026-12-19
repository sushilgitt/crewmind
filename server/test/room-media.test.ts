import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { linksOf } from '../src/http/shared.js'
import { addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject, stamp } from './helpers.js'

after(async () => {
  await closeRealtime()
  await closeDb()
})

/*
 * What was shared in a room. Its
 * pictures and videos, its other files and its links, newest first, a page
 * at a time; to whoever may read the room and nobody else; nothing deleted.
 */

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

type Item = {
  id: string
  message_id: string
  parent_id: string | null
  author_id: string | null
  author_name: string
  file?: { id: string; name: string; thumb_url: string | null }
  link?: { url: string; title: string | null }
}

async function call(method: string, path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await r.text()
  return { status: r.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> }
}

async function upload(room: string, token: string, name: string, type: string, bytes: Buffer): Promise<string> {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(bytes)], name, { type }))
  const r = await app.request(`/api/conversations/${room}/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  })
  assert.equal(r.status, 201, await r.clone().text())
  return ((await r.json()) as { id: string }).id
}

async function say(room: string, token: string, content: unknown[], parent?: string): Promise<string> {
  const r = await call('POST', `/api/conversations/${room}/messages`, token, {
    body: { type: 'doc', content },
    ...(parent ? { parent_id: parent } : {}),
  })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.id as string
}

async function shared(room: string, token: string, kind: string, extra = '') {
  return call('GET', `/api/conversations/${room}/shared?kind=${kind}${extra}`, token)
}
const items = (r: { body: Record<string, unknown> }) => (r.body.items ?? []) as Item[]

const words = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) })
const line = (...content: unknown[]) => ({ type: 'paragraph', content })

test('a room lists its media, its files and its links, each in its tab', async () => {
  const o = await makeOwner()
  const P = await makeProject(o.ctx, o.workspaceId, 'Shared things')
  const ben = await addPerson(o.ctx, o.workspaceId, 'member', [P])
  const benB = await bearerFor(ben.actorId, o.workspaceId)
  const room = (await call('POST', `/api/projects/${P}/conversations`, o.token, { name: `media-${stamp().slice(-5)}` })).body.id as string

  const pic = await upload(room, benB, 'shot.png', 'image/png', Buffer.from(PNG, 'base64'))
  const doc = await upload(room, benB, 'notes.txt', 'text/plain', Buffer.from('hello'))
  const withPic = await say(room, benB, [
    { type: 'attachment', attrs: { fileId: pic, name: 'shot.png', kind: 'image' } },
    { type: 'attachment', attrs: { fileId: doc, name: 'notes.txt', kind: 'file' } },
  ])
  const linked = await say(room, o.token, [
    line(words('See https://example.com/a, and '), words('the spec', [{ type: 'link', attrs: { href: 'https://example.com/spec' } }])),
    line(words('https://example.com/code', [{ type: 'code' }]), words(' and www.example.org.')),
    { type: 'blockquote', content: [line(words('quoted https://example.com/quoted'))] },
    { type: 'codeBlock', content: [words('https://example.com/block')] },
    { type: 'preview', attrs: { url: 'https://example.com/a', title: 'Page A' } },
  ])
  // Only in code: a candidate the index lets through, holding nothing.
  await say(room, o.token, [line(words('https://example.com/only-code', [{ type: 'code' }]))])
  // And a reply in a thread, whose link is the room's too.
  const reply = await say(room, benB, [line(words('in a thread https://example.com/reply'))], linked)

  const media = items(await shared(room, o.token, 'media'))
  assert.equal(media.length, 1)
  assert.equal(media[0]!.file!.id, pic)
  assert.equal(media[0]!.message_id, withPic)
  assert.equal(media[0]!.author_id, ben.actorId)
  assert.ok(media[0]!.file!.thumb_url, 'a picture comes with its link')

  const files = items(await shared(room, o.token, 'files'))
  assert.deepEqual(
    files.map((f) => f.file!.id),
    [doc],
  )
  assert.equal(files[0]!.file!.thumb_url, null)

  const links = items(await shared(room, benB, 'links'))
  assert.deepEqual(
    links.map((l) => [l.message_id, l.link!.url, l.link!.title]),
    [
      [reply, 'https://example.com/reply', null],
      [linked, 'https://example.com/a', 'Page A'],
      [linked, 'https://example.com/spec', 'the spec'],
      [linked, 'https://www.example.org', null],
    ],
  )
  assert.equal(links[0]!.parent_id, linked)

  // The tab defaults to media, and a word it does not know is refused.
  assert.equal(items(await call('GET', `/api/conversations/${room}/shared`, o.token)).length, 1)
  assert.equal((await shared(room, o.token, 'everything')).status, 400)
  assert.equal((await shared(room, o.token, 'media', '&cursor=yesterday')).status, 400)
})

test('a room nobody let you into is not there', async () => {
  const o = await makeOwner()
  const P = await makeProject(o.ctx, o.workspaceId, 'Inside')
  const Q = await makeProject(o.ctx, o.workspaceId, 'Elsewhere')
  const off = await addPerson(o.ctx, o.workspaceId, 'member', [Q])
  const ben = await addPerson(o.ctx, o.workspaceId, 'member', [P])
  const offB = await bearerFor(off.actorId, o.workspaceId)
  const benB = await bearerFor(ben.actorId, o.workspaceId)
  const room = (await call('POST', `/api/projects/${P}/conversations`, o.token, { name: `in-${stamp().slice(-5)}` })).body.id as string
  await say(room, o.token, [line(words('https://example.com/inside'))])

  // Somebody off the project, and somebody in another workspace.
  const other = await makeOwner()
  for (const t of [offB, other.token]) {
    for (const kind of ['media', 'files', 'links']) assert.equal((await shared(room, t, kind)).status, 404, kind)
  }
  // A room that is nobody's.
  assert.equal((await shared('01900000-0000-7000-8000-000000000000', o.token, 'links')).status, 404)
  assert.equal((await shared('nothing', o.token, 'links')).status, 404)

  // A direct conversation is its people's alone.
  const dm = (await call('POST', '/api/conversations/direct', o.token, { actor_ids: [ben.actorId] })).body.id as string
  await say(dm, benB, [line(words('just us https://example.com/dm'))])
  assert.equal(items(await shared(dm, o.token, 'links')).length, 1)
  assert.equal(items(await shared(dm, benB, 'links')).length, 1)
  assert.equal((await shared(dm, offB, 'links')).status, 404)
})

test('what was deleted is not listed', async () => {
  const o = await makeOwner()
  const P = await makeProject(o.ctx, o.workspaceId, 'Taken back')
  const ben = await addPerson(o.ctx, o.workspaceId, 'member', [P])
  const benB = await bearerFor(ben.actorId, o.workspaceId)
  const room = (await call('POST', `/api/projects/${P}/conversations`, o.token, { name: `gone-${stamp().slice(-5)}` })).body.id as string

  const pic = await upload(room, benB, 'gone.png', 'image/png', Buffer.from(PNG, 'base64'))
  const kept = await upload(room, benB, 'kept.png', 'image/png', Buffer.from(PNG, 'base64'))
  const goes = await say(room, benB, [{ type: 'attachment', attrs: { fileId: pic, name: 'gone.png', kind: 'image' } }])
  await say(room, benB, [{ type: 'attachment', attrs: { fileId: kept, name: 'kept.png', kind: 'image' } }])
  const said = await say(room, benB, [line(words('https://example.com/gone'))])
  assert.equal(items(await shared(room, o.token, 'media')).length, 2)
  assert.equal(items(await shared(room, o.token, 'links')).length, 1)

  // A message taken back by its writer, with what it brought.
  assert.equal((await call('DELETE', `/api/messages/${goes}`, benB)).status, 200)
  assert.equal((await call('DELETE', `/api/messages/${said}`, benB)).status, 200)
  assert.deepEqual(
    items(await shared(room, o.token, 'media')).map((m) => m.file!.id),
    [kept],
  )
  assert.equal(items(await shared(room, o.token, 'links')).length, 0)

  // A file deleted in Docs, its message still there.
  await asTableOwner()`update file set deleted_at = now() where id = ${kept}`
  assert.equal(items(await shared(room, o.token, 'media')).length, 0)
})

test('the tabs read in pages, newest first, without a repeat or a gap', async () => {
  const o = await makeOwner()
  const P = await makeProject(o.ctx, o.workspaceId, 'Pages')
  const room = (await call('POST', `/api/projects/${P}/conversations`, o.token, { name: `pages-${stamp().slice(-5)}` })).body.id as string

  const said: string[] = []
  for (let i = 0; i < 5; i++) {
    said.push(await say(room, o.token, [line(words(`link ${i} https://example.com/${i}`))]))
    // A message whose only address is code, between them: passed over.
    await say(room, o.token, [line(words(`https://example.com/code-${i}`, [{ type: 'code' }]))])
  }
  const pics: string[] = []
  for (let i = 0; i < 3; i++) {
    const f = await upload(room, o.token, `p${i}.png`, 'image/png', Buffer.from(PNG, 'base64'))
    await say(room, o.token, [{ type: 'attachment', attrs: { fileId: f, name: `p${i}.png`, kind: 'image' } }])
    pics.push(f)
  }

  const walk = async (kind: string) => {
    const seen: Item[] = []
    let cursor: string | null = null
    for (let n = 0; n < 10; n++) {
      const r = await shared(room, o.token, kind, `&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
      assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.ok(items(r).length <= 2)
      seen.push(...items(r))
      cursor = (r.body.next_cursor as string | null) ?? null
      if (!cursor) break
    }
    return seen
  }
  assert.deepEqual(
    (await walk('links')).map((l) => l.link!.url),
    [4, 3, 2, 1, 0].map((i) => `https://example.com/${i}`),
  )
  assert.deepEqual(
    (await walk('media')).map((m) => m.file!.id),
    [...pics].reverse(),
  )
})

test('the addresses of a body are read by the rule the screen links by', () => {
  assert.deepEqual(
    linksOf({ type: 'doc', content: [line(words('(see https://x.com/a) and https://en.wikipedia.org/wiki/Heat_(film).'))] }),
    [
      { url: 'https://x.com/a', title: null },
      { url: 'https://en.wikipedia.org/wiki/Heat_(film)', title: null },
    ],
  )
  assert.deepEqual(linksOf({ type: 'doc', content: [line(words('mailto me', [{ type: 'link', attrs: { href: 'mailto:a@b.c' } }]))] }), [])
  assert.deepEqual(linksOf(null), [])
})
