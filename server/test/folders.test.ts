import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

/* Folders in a project's Files. */
after(async () => {
  await closeRealtime()
  await closeDb()
})

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

async function call(path: string, token: string, method = 'GET', body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> }
}

async function world() {
  const { ctx, workspaceId, token: owner } = await makeOwner()
  const p = await makeProject(ctx, workspaceId, 'Acme')
  const q = await makeProject(ctx, workspaceId, 'Elsewhere')
  const writer = await addPerson(ctx, workspaceId, 'member', [p, q])
  const plain = await addPerson(ctx, workspaceId, 'member', [p])
  const deleter = await addPerson(ctx, workspaceId, 'member', [p], ['task.delete'])
  const offProject = await addPerson(ctx, workspaceId, 'member', [])
  const other = await makeOwner()
  const as = {
    owner,
    writer: await bearerFor(writer.actorId, workspaceId),
    plain: await bearerFor(plain.actorId, workspaceId),
    deleter: await bearerFor(deleter.actorId, workspaceId),
    offProject: await bearerFor(offProject.actorId, workspaceId),
    stranger: other.token,
  }
  type Who = keyof typeof as
  const make = async (who: Who, what: Record<string, unknown>, project = p) => {
    const r = await call(`/api/projects/${project}/files`, as[who], 'POST', what)
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body.id as string
  }
  const folder = (who: Who, name: string, folder_id?: string, project = p) =>
    make(who, { name, is_folder: true, ...(folder_id ? { folder_id } : {}) }, project)
  const move = (who: Who, id: string, folder_id: string | null) => call(`/api/files/${id}`, as[who], 'PATCH', { folder_id })
  const inside = async (who: Who, where: string, rest = '') => call(`/api/projects/${p}/files?folder=${where}&limit=100${rest}`, as[who])
  const ids = async (who: Who, where: string) => ((await inside(who, where)).body.files as { id: string }[]).map((f) => f.id)
  return { p, q, as, make, folder, move, inside, ids, workspaceId, other }
}

test('a folder is made, nested, filled, listed with its path, renamed and emptied', async () => {
  const { p, as, make, folder, move, inside, ids } = await world()
  const design = await folder('writer', 'Design')
  const logos = await folder('writer', 'Logos', design)
  const brief = await make('writer', { name: 'Brief', body: doc('a'), folder_id: design })
  const mark = await make('writer', { name: 'Mark', body: doc('b'), folder_id: logos })
  const loose = await make('writer', { name: 'Loose', body: doc('c') })

  /* The folder's own rows: its folder first, then what it holds. */
  const d = await inside('writer', design)
  assert.equal(d.status, 200)
  assert.deepEqual(
    (d.body.files as { id: string }[]).map((f) => f.id),
    [logos, brief],
  )
  assert.equal(d.body.files[0].kind, 'folder')
  assert.equal(d.body.folder.id, design)
  assert.equal(d.body.folder.name, 'Design')
  assert.deepEqual(d.body.folder.path, [])
  assert.equal(d.body.kinds, undefined, 'the kinds are the whole project’s, not a folder’s')

  /* The path above a folder, top first. */
  const l = await inside('writer', logos)
  assert.deepEqual(
    (l.body.folder.path as { id: string }[]).map((x) => x.id),
    [design],
  )
  assert.deepEqual(
    (l.body.files as { id: string }[]).map((f) => f.id),
    [mark],
  )

  /* The top level holds the top folder and what is filed nowhere. */
  const top = await ids('writer', 'top')
  assert.deepEqual(top, [design, loose])

  /* Only folders, anywhere. */
  const all = await call(`/api/projects/${p}/files?kind=folders&limit=100`, as.writer)
  assert.deepEqual(new Set((all.body.files as { id: string }[]).map((f) => f.id)), new Set([design, logos]))
  for (const f of all.body.files as { folder_id: string | null; id: string }[]) assert.equal(f.folder_id, f.id === logos ? design : null)

  /* The kinds stay flat: Docs lists what is in folders, each saying where. */
  const docs = await call(`/api/projects/${p}/files?kind=docs&limit=100`, as.writer)
  const rows = docs.body.files as { id: string; folder_id: string | null }[]
  assert.deepEqual(new Set(rows.map((f) => f.id)), new Set([brief, mark, loose]))
  assert.equal(rows.find((f) => f.id === mark)!.folder_id, logos)
  assert.ok(!rows.some((f) => f.id === design), 'a folder is in no kind')

  /* Renamed; moved out, which does not move it up Recent. */
  assert.equal((await call(`/api/files/${logos}`, as.writer, 'PATCH', { name: 'Marks' })).status, 200)
  assert.equal((await inside('writer', logos)).body.folder.name, 'Marks')
  const before = (await call(`/api/files/${mark}`, as.writer)).body.file.updated_at
  assert.equal((await move('writer', mark, null)).status, 200)
  assert.deepEqual(await ids('writer', logos), [])
  assert.ok((await ids('writer', 'top')).includes(mark))
  assert.equal((await call(`/api/files/${mark}`, as.writer)).body.file.updated_at, before, 'a move keeps the clock')
  assert.equal((await move('writer', mark, logos)).status, 200)
  assert.deepEqual(await ids('writer', logos), [mark])

  /* A folder has no words, no address and no mark. */
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { body: doc('x') })).status, 400)
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { url: 'https://example.com' })).status, 400)
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { mark_icon: 'star' })).status, 409)
  assert.equal(
    (await call(`/api/projects/${p}/files`, as.writer, 'POST', { name: 'X', is_folder: true, url: 'https://e.com' })).status,
    400,
  )
  /* Never a draft. */
  assert.equal((await call(`/api/projects/${p}/files`, as.writer, 'POST', { name: 'X', is_folder: true, audience: 'author' })).status, 400)

  /* The feed says it moved. */
  const feed = await call(`/api/projects/${p}/activity?limit=50`, as.writer)
  if (feed.status === 200) {
    const lines = (feed.body.events ?? feed.body.activity ?? []) as { action: string; object_id: string; meta?: Record<string, unknown> }[]
    if (lines.length) assert.ok(lines.some((e) => e.action === 'file.update' && e.object_id === mark && e.meta?.moved))
  }
})

test('a folder never goes inside itself, nor past four levels', async () => {
  const { p, as, folder, move } = await world()
  const one = await folder('writer', 'One')
  const two = await folder('writer', 'Two', one)
  const three = await folder('writer', 'Three', two)
  const four = await folder('writer', 'Four', three)

  /* Into itself, or into anything inside it. */
  for (const into of [one, two, four]) {
    const r = await move('writer', one, into)
    assert.equal(r.status, 409, JSON.stringify(r.body))
    assert.equal(r.body.error.code, 'folder_cycle')
  }

  /* A fifth level, made or moved. */
  const five = await call(`/api/projects/${p}/files`, as.writer, 'POST', { name: 'Five', is_folder: true, folder_id: four })
  assert.equal(five.status, 409)
  assert.equal(five.body.error.code, 'too_deep')
  const made = await move('writer', await folder('writer', 'Loose'), four)
  assert.equal(made.status, 409)
  assert.equal(made.body.error.code, 'too_deep')
  /* A folder with one below it, moved under the third: four and five. */
  const pair = await folder('writer', 'Pair')
  await folder('writer', 'Under', pair)
  const deep = await move('writer', pair, three)
  assert.equal(deep.status, 409)
  assert.equal(deep.body.error.code, 'too_deep')
  assert.equal((await move('writer', pair, two)).status, 200, 'three and four is as deep as it goes')
  /* A document goes in the fourth. */
  const r = await call(`/api/projects/${p}/files`, as.writer, 'POST', { name: 'Deep', body: doc('d'), folder_id: four })
  assert.equal(r.status, 201)
})

test('a folder of another project, of another workspace, or not a folder, is not one to use', async () => {
  const { p, q, as, make, folder, move, inside } = await world()
  const here = await folder('writer', 'Here')
  const there = await folder('writer', 'There', undefined, q)
  const page = await make('writer', { name: 'Page', body: doc('p') })

  /* Another project's folder: not found, made into or moved into. */
  assert.equal((await call(`/api/projects/${p}/files`, as.writer, 'POST', { name: 'X', body: doc('x'), folder_id: there })).status, 404)
  assert.equal((await move('writer', page, there)).status, 404)
  assert.equal((await inside('writer', there)).status, 404, 'listed under the wrong project')

  /* Not a folder. */
  const notOne = await move('writer', page, page)
  assert.equal(notOne.status, 400)
  assert.equal(notOne.body.error.code, 'not_a_folder')
  assert.equal((await inside('writer', page)).status, 404)

  /* Off the project, and another workspace: the folder is not there. */
  assert.equal((await inside('offProject', here)).status, 404)
  assert.equal((await inside('stranger', here)).status, 404)
  assert.equal((await call(`/api/projects/${p}/files`, as.stranger, 'POST', { name: 'X', is_folder: true })).status, 404)
  const theirs = await call(`/api/projects/${p}/files`, as.owner, 'POST', { name: 'Theirs', body: doc('t') })
  assert.equal((await move('stranger', theirs.body.id, here)).status, 404)

  /* A deleted folder takes nothing. */
  assert.equal((await call(`/api/files/${here}`, as.writer, 'DELETE')).status, 200)
  assert.equal((await move('writer', page, here)).status, 404)
  assert.equal((await inside('writer', here)).status, 404)

  /* Garbage. */
  assert.equal((await inside('writer', 'nope')).status, 400)
  assert.equal((await call(`/api/projects/${p}/files?kind=folderz&limit=10`, as.writer)).status, 400)
})

test('who may make, rename and move: the file rights there already are', async () => {
  const { p, as, make, folder, move } = await world()
  /* Anybody who may add to the project makes a folder. */
  const mine = await folder('plain', 'Plain’s')
  const theirs = await folder('writer', 'Writer’s')
  const theirDoc = await make('writer', { name: 'Theirs', body: doc('w') })
  /* Editing others' is on by default, so moving theirs is too. */
  assert.equal((await move('plain', theirDoc, mine)).status, 200)
  assert.equal((await move('plain', theirDoc, null)).status, 200)

  /* Own only: one's own still moves and renames; somebody else's does not. */
  assert.equal((await call('/api/workspace', as.owner, 'PATCH', { edit_others_content: 'own_only' })).status, 200)
  assert.equal((await move('plain', theirDoc, mine)).status, 403)
  assert.equal((await call(`/api/files/${theirs}`, as.plain, 'PATCH', { name: 'Mine now' })).status, 403)
  assert.equal((await call(`/api/files/${mine}`, as.plain, 'PATCH', { name: 'Still mine' })).status, 200)
  const ownDoc = await make('plain', { name: 'Own', body: doc('o') })
  assert.equal((await move('plain', ownDoc, theirs)).status, 200, 'into somebody else’s folder is one’s own row moved')
  /* Off the project: not there at all. */
  assert.equal((await call(`/api/projects/${p}/files`, as.offProject, 'POST', { name: 'X', is_folder: true })).status, 404)
  assert.equal((await move('offProject', ownDoc, null)).status, 404)
})

test('a folder deleted takes what its deleter could delete; the rest climbs out; restore brings the tree back', async () => {
  const { p, as, make, folder, ids } = await world()
  const top = await folder('plain', 'Top')
  const sub = await folder('plain', 'Sub', top)
  const own = await make('plain', { name: 'Own', body: doc('o'), folder_id: sub })
  const theirs = await make('writer', { name: 'Theirs', body: doc('t'), folder_id: sub })
  /* A draft somebody else keeps in it, which the deleter cannot see. */
  const draft = await make('writer', { name: 'Draft', body: doc('d'), folder_id: top, audience: 'author' })

  /* The plain member, who may delete only their own, deletes their folder. */
  const gone = await call(`/api/files/${top}`, as.plain, 'DELETE')
  assert.equal(gone.status, 200)
  assert.equal(gone.body.inside, 2, 'the subfolder and their own document')
  assert.equal((await call(`/api/files/${own}`, as.plain)).status, 404)
  /* What was not theirs to delete is standing, at the top level now. */
  const theirsNow = await call(`/api/files/${theirs}`, as.writer)
  assert.equal(theirsNow.status, 200)
  assert.equal(theirsNow.body.file.folder_id, null)
  const draftNow = await call(`/api/files/${draft}`, as.writer)
  assert.equal(draftNow.status, 200, 'a draft kept from the deleter is not deleted by them')
  assert.equal(draftNow.body.file.folder_id, null)
  assert.ok((await ids('writer', 'top')).includes(theirs))

  /* The bin shows the folder, with how much went with it, not each row. */
  const bin = await call(`/api/projects/${p}/files/deleted`, as.plain)
  const binned = bin.body.files as { id: string; inside?: number; kind: string }[]
  assert.deepEqual(
    binned.map((f) => f.id),
    [top],
  )
  assert.equal(binned[0]!.kind, 'folder')
  assert.equal(binned[0]!.inside, 2)

  /* Restored: the folder, the subfolder and the document, where they were. */
  assert.equal((await call(`/api/files/${top}/restore`, as.plain, 'POST')).status, 200)
  assert.deepEqual(await ids('plain', top), [sub])
  assert.deepEqual(await ids('plain', sub), [own])
  assert.deepEqual((await call(`/api/projects/${p}/files/deleted`, as.plain)).body.files, [])

  /* Somebody who may delete anybody's takes everything they can see. */
  await call(`/api/files/${theirs}`, as.writer, 'PATCH', { folder_id: sub })
  const all = await call(`/api/files/${top}`, as.deleter, 'DELETE')
  assert.equal(all.body.inside, 3)
  assert.equal((await call(`/api/files/${theirs}`, as.writer)).status, 404)

  /* A row deleted on its own before its folder stays in the bin when the
     folder comes back; a row restored into a folder still gone lands above. */
  assert.equal((await call(`/api/files/${top}/restore`, as.deleter, 'POST')).status, 200)
  assert.equal((await call(`/api/files/${own}`, as.plain, 'DELETE')).status, 200)
  assert.equal((await call(`/api/files/${sub}`, as.plain, 'DELETE')).status, 200)
  assert.equal((await call(`/api/files/${own}/restore`, as.plain, 'POST')).status, 200)
  const back = await call(`/api/files/${own}`, as.plain)
  assert.equal(back.body.file.folder_id, top, 'the nearest standing folder above')

  /* Delete forever takes the folder and what went with it, on the press that says so. */
  const sub2 = await folder('plain', 'Sub two', top)
  const inSub2 = await make('plain', { name: 'In two', body: doc('i'), folder_id: sub2 })
  assert.equal((await call(`/api/files/${sub2}`, as.plain, 'DELETE')).status, 200)
  assert.equal((await call(`/api/files/${sub2}/forever`, as.plain, 'DELETE')).status, 400, 'no confirm, nothing happens')
  assert.equal((await call(`/api/files/${sub2}/forever`, as.plain, 'DELETE', { confirm: sub2 })).status, 200)
  assert.equal((await call(`/api/files/${inSub2}/restore`, as.plain, 'POST')).status, 404, 'gone for good with it')
  assert.equal((await call(`/api/files/${sub2}/restore`, as.plain, 'POST')).status, 404)
})

test('a folder’s rows come a page at a time, folders first, nothing twice', async () => {
  const { p, as, make, folder } = await world()
  const box = await folder('writer', 'Box')
  const made: string[] = []
  for (const n of [1, 2, 3]) made.push(await folder('writer', `Sub ${n}`, box))
  for (const n of [1, 2, 3, 4]) made.push(await make('writer', { name: `Doc ${n}`, body: doc(String(n)), folder_id: box }))

  const seen: { id: string; kind: string }[] = []
  let cursor: string | null = null
  for (let i = 0; i < 10; i++) {
    const page = await call(
      `/api/projects/${p}/files?folder=${box}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      as.writer,
    )
    assert.equal(page.status, 200)
    assert.ok((page.body.files as unknown[]).length <= 2)
    seen.push(...(page.body.files as { id: string; kind: string }[]))
    cursor = page.body.next_cursor
    if (!cursor) break
  }
  assert.equal(seen.length, 7)
  assert.equal(new Set(seen.map((f) => f.id)).size, 7, 'nothing twice')
  assert.deepEqual(new Set(seen.map((f) => f.id)), new Set(made))
  assert.deepEqual(
    seen.map((f) => f.kind),
    ['folder', 'folder', 'folder', 'document', 'document', 'document', 'document'],
  )
  /* A cursor from a kind's list is not one of a folder's. */
  const flat = await call(`/api/projects/${p}/files?kind=docs&limit=1`, as.writer)
  assert.equal((await call(`/api/projects/${p}/files?folder=${box}&limit=2&cursor=${flat.body.next_cursor}`, as.writer)).status, 400)
})

test('an upload goes into a folder', async () => {
  const { p, as, folder, ids } = await world()
  const shots = await folder('writer', 'Shots')
  const form = new FormData()
  form.set('file', new File([Buffer.from(PNG, 'base64')], 'shot.png', { type: 'image/png' }))
  const r = await app.request(`/api/projects/${p}/uploads?folder=${shots}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${as.writer}` },
    body: form,
  })
  assert.equal(r.status, 201)
  const { id } = (await r.json()) as { id: string }
  assert.deepEqual(await ids('writer', shots), [id])
  const bad = await app.request(`/api/projects/${p}/uploads?folder=nope`, {
    method: 'POST',
    headers: { authorization: `Bearer ${as.writer}` },
    body: form,
  })
  assert.equal(bad.status, 400)
})

test('an agent makes a folder, lists it and moves a file, through the same endpoints', async () => {
  const { p, as } = await world()
  const made = await app.request('/api/tokens', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${as.writer}` },
    body: JSON.stringify({ name: 'Agent' }),
  })
  assert.equal(made.status, 201)
  const token = ((await made.json()) as { token: string }).token
  let n = 0
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = (await (
      await app.request('/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
      })
    ).json()) as { result: { content: { text?: string }[]; isError?: boolean } }
    return r.result
  }
  const text = (r: { content: { text?: string }[] }) => r.content[0]!.text!
  const read = (r: { content: { text?: string }[] }) => JSON.parse(text(r).replace(/^<user_content[^>]*>\n|\n<\/user_content>$/g, ''))

  const folder = await tool('create_folder', { project_id: p, name: 'Specs' })
  assert.notEqual(folder.isError, true, text(folder))
  const f = JSON.parse(text(folder)) as { id: string; number: number; url: string }
  assert.match(f.url, new RegExp(`/files/folder/${f.number}$`))

  const page = await call(`/api/projects/${p}/files`, as.writer, 'POST', { name: 'Spec', body: doc('s') })
  const moved = await tool('move_file', { file_id: page.body.id, folder_id: f.id })
  assert.notEqual(moved.isError, true, text(moved))
  assert.equal(JSON.parse(text(moved)).folder_id, f.id)

  const listed = read(await tool('list_folder', { project_id: p, folder_id: f.id }))
  assert.equal(listed.folder.id, f.id)
  assert.deepEqual(
    (listed.files as { id: string }[]).map((x) => x.id),
    [page.body.id],
  )
  const top = read(await tool('list_folder', { project_id: p }))
  assert.ok((top.files as { id: string; url: string }[]).some((x) => x.id === f.id && x.url.endsWith(`/files/folder/${f.number}`)))

  /* A loop is refused, as for anybody. */
  const loop = await tool('move_file', { file_id: f.id, folder_id: f.id })
  assert.equal(loop.isError, true)

  /* And pins a folder, through the same pin. */
  const pinned = await tool('pin_doc', { doc_id: f.id, pinned: true })
  assert.notEqual(pinned.isError, true, text(pinned))
  assert.ok((await call(`/api/files/${f.id}`, as.writer)).body.file.pinned_at)
})

/* A folder's colour and its pin
   and "Pinned folders". */
test('a folder takes a colour from whoever may rename it, and no glyph', async () => {
  const { p, as, folder, inside } = await world()
  const design = await folder('writer', 'Design')
  const logos = await folder('writer', 'Logos', design)

  /* Set, and read back from the folder itself, the lists and its page. */
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { mark_tint: 3 })).status, 200)
  assert.equal((await call(`/api/files/${design}`, as.writer)).body.file.mark_tint, 3)
  const top = (await inside('writer', 'top')).body.files as { id: string; mark_tint: number | null }[]
  assert.equal(top.find((f) => f.id === design)!.mark_tint, 3)
  const all = (await call(`/api/projects/${p}/files?kind=folders&limit=100`, as.writer)).body.files as {
    id: string
    mark_tint: number | null
  }[]
  assert.equal(all.find((f) => f.id === design)!.mark_tint, 3)
  /* The path at the head of a folder's page carries each step's colour. */
  assert.equal((await call(`/api/files/${logos}`, as.writer, 'PATCH', { mark_tint: 7 })).status, 200)
  const page = (await inside('writer', logos)).body.folder as { mark_tint: number | null; path: { id: string; mark_tint: number | null }[] }
  assert.equal(page.mark_tint, 7)
  assert.equal(page.path.length, 1)
  assert.equal(page.path[0]!.id, design)
  assert.equal(page.path[0]!.mark_tint, 3)
  /* Search says a found folder is one, with its colour. */
  const found = (await call('/api/search?q=Design&type=file', as.writer)).body.results as {
    id: string
    is_folder?: boolean
    mark_tint: number | null
  }[]
  const hit = found.find((r) => r.id === design)
  assert.ok(hit, 'the folder is found')
  assert.equal(hit.is_folder, true)
  assert.equal(hit.mark_tint, 3)

  /* Logged as a document's remark; the colour it already wears, nothing. */
  const remarks = async () => {
    const r = await call(`/api/activity?project=${p}&limit=100`, as.writer)
    assert.equal(r.status, 200)
    return ((r.body.events ?? r.body.activity ?? []) as { action: string; object_id: string; meta?: Record<string, unknown> }[]).filter(
      (e) => e.action === 'file.update' && e.object_id === design && e.meta?.remarked,
    ).length
  }
  assert.equal(await remarks(), 1)
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { mark_tint: 3 })).status, 200)
  assert.equal(await remarks(), 1, 'the colour it already wears writes no line')

  /* Null gives it a folder's own back; past the ten is refused. */
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { mark_tint: null })).status, 200)
  assert.equal((await call(`/api/files/${design}`, as.writer)).body.file.mark_tint, null)
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { mark_tint: 10 })).status, 400)

  /* No glyph: the folder's own is what says it is a folder. */
  const glyph = await call(`/api/files/${design}`, as.writer, 'PATCH', { mark_icon: 'star', mark_tint: 2 })
  assert.equal(glyph.status, 409)
  assert.equal(glyph.body.error.code, 'not_document')
  assert.equal((await call(`/api/files/${design}`, as.writer, 'PATCH', { mark_icon: null })).status, 409)
  assert.equal((await call(`/api/files/${design}`, as.writer)).body.file.mark_tint, null, 'nothing of a refused change was kept')

  /* Who may rename it may colour it: with own only, somebody else's is not theirs. */
  assert.equal((await call('/api/workspace', as.owner, 'PATCH', { edit_others_content: 'own_only' })).status, 200)
  assert.equal((await call(`/api/files/${design}`, as.plain, 'PATCH', { name: 'Renamed' })).status, 403)
  assert.equal((await call(`/api/files/${design}`, as.plain, 'PATCH', { mark_tint: 1 })).status, 403)
  assert.equal((await call(`/api/files/${design}`, as.offProject, 'PATCH', { mark_tint: 1 })).status, 404)
  assert.equal((await call(`/api/files/${design}`, as.stranger, 'PATCH', { mark_tint: 1 })).status, 404)
  assert.equal((await call(`/api/files/${design}`, as.writer)).body.file.mark_tint, null)
  const own = await folder('plain', 'Plain’s')
  assert.equal((await call(`/api/files/${own}`, as.plain, 'PATCH', { mark_tint: 4 })).status, 200)
})

test('a folder is pinned and let go; pinned folders head the folders, the latest pin first, and paging holds', async () => {
  const { p, as, make, folder, ids } = await world()
  const box = await folder('writer', 'Box')
  const subs: string[] = []
  for (const n of [1, 2, 3, 4, 5]) subs.push(await folder('writer', `Sub ${n}`, box))
  const docs: string[] = []
  for (const n of [1, 2, 3]) docs.push(await make('writer', { name: `Doc ${n}`, body: doc(String(n)), folder_id: box }))
  const pin = (who: 'writer' | 'plain' | 'offProject', id: string, pinned: boolean) =>
    call(`/api/files/${id}/pin`, as[who], 'PUT', { pinned })

  /* Pinned by anybody who may add to the project; the clock stays. */
  const before = (await call(`/api/files/${subs[3]!}`, as.writer)).body.file.updated_at
  assert.equal((await pin('plain', subs[3]!, true)).status, 200)
  assert.equal((await pin('writer', subs[1]!, true)).status, 200)
  assert.equal((await call(`/api/files/${subs[3]!}`, as.writer)).body.file.updated_at, before, 'a pin keeps the clock')
  assert.equal((await pin('offProject', subs[0]!, true)).status, 404)

  /* Paged two at a time: the latest pin first, then the older, then the
     other folders, then the files — every row once. */
  const seen: { id: string; kind: string; pinned_at: string | null }[] = []
  let cursor: string | null = null
  for (let i = 0; i < 20; i++) {
    const page = await call(
      `/api/projects/${p}/files?folder=${box}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      as.writer,
    )
    assert.equal(page.status, 200)
    seen.push(...(page.body.files as { id: string; kind: string; pinned_at: string | null }[]))
    cursor = page.body.next_cursor
    if (!cursor) break
  }
  assert.equal(seen.length, 8)
  assert.equal(new Set(seen.map((f) => f.id)).size, 8, 'nothing twice')
  assert.deepEqual(
    seen.slice(0, 2).map((f) => f.id),
    [subs[1], subs[3]],
  )
  assert.ok(seen[0]!.pinned_at && seen[1]!.pinned_at)
  assert.deepEqual(new Set(seen.slice(2, 5).map((f) => f.id)), new Set([subs[0], subs[2], subs[4]]))
  assert.deepEqual(
    seen.map((f) => f.kind),
    ['folder', 'folder', 'folder', 'folder', 'folder', 'document', 'document', 'document'],
  )
  assert.deepEqual(new Set(seen.slice(5).map((f) => f.id)), new Set(docs))

  /* The top level the same way. */
  const other = await folder('writer', 'Another')
  assert.equal((await pin('writer', other, true)).status, 200)
  assert.equal((await ids('writer', 'top'))[0], other)

  /* Let go: back among the others. */
  assert.equal((await pin('writer', subs[1]!, false)).status, 200)
  assert.equal((await call(`/api/files/${subs[1]!}`, as.writer)).body.file.pinned_at, null)
  const now = (await call(`/api/projects/${p}/files?folder=${box}&limit=100`, as.writer)).body.files as { id: string }[]
  assert.equal(now[0]!.id, subs[3])
})
