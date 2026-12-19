import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import type { WSContext } from 'hono/ws'
import { isBlockId } from '@tracker/shared-schema'
import { closeDb, makeOwner, addPerson, makeProject, bearerFor, asTableOwner } from './helpers.js'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { authenticate, type AuthContext } from '../src/auth/context.js'
import { join, leave } from '../src/coedit.js'
import { fromMarkdown } from '../src/mcp/markdown.js'
import { FRAGMENT, anchorState, bodyOf, mergeInto, replaceLines, stateFrom, toElement, type PmNode } from '../src/yjson.js'

/*
 * A link to a paragraph of a document. Every
 * paragraph and heading carries an anchor of its own, given when the
 * document is first opened and kept through everything an edit from the
 * people or from outside does to the block.
 */

after(async () => {
  await closeRealtime()
  await closeDb()
})

const para = (t: string, blockId?: string): PmNode => ({
  type: 'paragraph',
  ...(blockId ? { attrs: { blockId } } : {}),
  content: [{ type: 'text', text: t }],
})
const doc = (...blocks: PmNode[]) => ({ type: 'doc', content: blocks })
const plain = (...lines: string[]) => doc(...lines.map((t) => para(t)))
const words = (body: { content: PmNode[] }) => body.content.map((p) => (p.content ?? []).map((t) => t.text).join(''))
const ids = (body: { content: PmNode[] }) => body.content.map((p) => (p.attrs as { blockId?: string } | undefined)?.blockId)

function live(body: unknown, anchored = true): Y.Doc {
  const d = new Y.Doc()
  Y.applyUpdate(d, stateFrom(body))
  if (anchored) anchorState(d)
  return d
}

test('every paragraph and heading is given an anchor of its own, once', () => {
  const body = doc(
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] },
    para('First', 'same0001'),
    para('Second', 'same0001'),
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('In a list')] }] },
    { type: 'codeBlock', content: [{ type: 'text', text: 'no anchor' }] },
  )
  const d = live(body, false)
  assert.equal(anchorState(d, true), true)
  assert.equal(anchorState(d), true)
  const out = bodyOf(d)
  const all = [ids(out)[0], ids(out)[1], ids(out)[2], (out.content[3]!.content![0]!.content![0]!.attrs as { blockId: string }).blockId]
  for (const id of all) assert.ok(isBlockId(id), String(id))
  // The first of two sharing one keeps it; the second is given its own.
  assert.equal(all[1], 'same0001')
  assert.equal(new Set(all).size, 4)
  // A code block is not something a link points into.
  assert.equal(out.content[4]!.attrs, undefined)
  // Asked again, nothing changes.
  let changed = false
  d.on('update', () => {
    changed = true
  })
  assert.equal(anchorState(d), false)
  assert.equal(changed, false)
})

test('a body read before the anchors merges as the same body, and a block rewritten keeps its anchor', () => {
  const base = plain('One', 'Two', 'Three')
  const d = live(base)
  const had = ids(bodyOf(d))
  // The caller read the body before anybody opened it, and changed the second line.
  assert.equal(mergeInto(d, base, plain('One', 'Two, better', 'Three')).changed, true)
  const now = bodyOf(d)
  assert.deepEqual(words(now), ['One', 'Two, better', 'Three'])
  assert.deepEqual(ids(now), had)
  // From Markdown too: an agent's update_doc.
  assert.equal(mergeInto(d, now, fromMarkdown('One\n\nTwo, best\n\nThree'), true).changed, true)
  assert.deepEqual(ids(bodyOf(d)), had)
})

test('a block added from outside has an anchor, and a copy of one is given its own', () => {
  const base = plain('One', 'Two')
  const d = live(base)
  const [one] = ids(bodyOf(d))
  mergeInto(d, bodyOf(d), doc(para('One', one), para('A copy of one', one), para('Two', ids(bodyOf(d))[1])))
  const out = bodyOf(d)
  assert.deepEqual(words(out), ['One', 'A copy of one', 'Two'])
  assert.equal(ids(out)[0], one)
  assert.ok(isBlockId(ids(out)[1]))
  assert.equal(new Set(ids(out)).size, 3)
})

test('a line edited in place keeps its anchor', () => {
  const d = live(plain('Friday', 'Saturday'))
  const had = ids(bodyOf(d))
  // As `edit_doc` sends it: the edited body without the anchor.
  assert.equal(replaceLines(d, plain('Friday morning', 'Saturday'), [[0]]), true)
  assert.deepEqual(words(bodyOf(d)), ['Friday morning', 'Saturday'])
  assert.deepEqual(ids(bodyOf(d)), had)
})

test('a deleted block takes its anchor with it, and the others keep theirs', () => {
  const d = live(plain('Keep', 'Go', 'Stay'))
  const [keep, , stay] = ids(bodyOf(d))
  d.getXmlFragment(FRAGMENT).delete(1, 1)
  d.getXmlFragment(FRAGMENT).insert(0, [toElement(para('New first'))])
  anchorState(d)
  const out = bodyOf(d)
  assert.deepEqual(ids(out).slice(1), [keep, stay])
})

/* ---------------------------------------------------------------- opening */

const call = (token: string) => (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

async function ctxOf(actorId: string, workspaceId: string): Promise<AuthContext> {
  const ctx = await authenticate(`Bearer ${await bearerFor(actorId, workspaceId)}`)
  assert.ok(ctx)
  return ctx
}

function socket() {
  const said: { t: string; u?: string }[] = []
  const ws = { send: (f: string) => said.push(JSON.parse(f)), close: () => {}, readyState: 1 } as unknown as WSContext
  return { ws, said }
}

const anchorsOf = (sync: { u?: string }) => {
  const d = new Y.Doc()
  Y.applyUpdate(d, new Uint8Array(Buffer.from(sync.u ?? '', 'base64')))
  return ids(bodyOf(d))
}

test('a reader opening a document written before anchors gives it them, without rewriting it', async () => {
  const { ctx: owner, workspaceId, token } = await makeOwner()
  const p = await makeProject(owner, workspaceId, 'Acme')
  // Lee may read the owner's documents and not change them.
  assert.equal((await call(token)('PATCH', '/api/workspace', { edit_others_content: 'own_only' })).status, 200)
  const lee = await addPerson(owner, workspaceId, 'member', [p])
  const made = await call(token)('POST', `/api/projects/${p}/files`, { name: 'Spec', body: plain('Intro', 'Detail') })
  assert.equal(made.status, 201)
  const id = ((await made.json()) as { id: string }).id
  const [was] = await asTableOwner()<{ updated_at: Date; body: unknown }[]>`select updated_at, body from file where id = ${id}`

  const a = socket()
  const seat = await join(await ctxOf(lee.actorId, workspaceId), id, a.ws)
  assert.ok(seat)
  const first = anchorsOf(a.said[0]!)
  for (const x of first) assert.ok(isBlockId(x))
  await leave(seat)

  // Opened again, the same anchors: they are the state's, not made per look.
  const b = socket()
  const again = await join(owner, id, b.ws)
  assert.ok(again)
  assert.deepEqual(anchorsOf(b.said[0]!), first)
  await leave(again)

  // The stored body and its clock are as they were: a look is not an edit.
  const [now] = await asTableOwner()<{ updated_at: Date; body: unknown }[]>`select updated_at, body from file where id = ${id}`
  assert.deepEqual(now!.body, was!.body)
  assert.equal(now!.updated_at.getTime(), was!.updated_at.getTime())

  // An edit from outside writes the body, and the anchors with it.
  const read = (await (await call(token)('GET', `/api/files/${id}`)).json()) as { file: { rev: number } }
  const patched = await call(token)('PATCH', `/api/files/${id}`, { body: plain('Intro', 'Detail, longer'), base_rev: read.file.rev })
  assert.equal(patched.status, 200)
  const [after_] = await asTableOwner()<{ body: { content: PmNode[] } }[]>`select body from file where id = ${id}`
  assert.deepEqual(words(after_!.body), ['Intro', 'Detail, longer'])
  assert.deepEqual(ids(after_!.body), first)
})
