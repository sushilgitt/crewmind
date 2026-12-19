import { test } from 'node:test'
import assert from 'node:assert/strict'

/*
 * What was shared in a room has an address:
 * `/chat/:room/shared` from the column, `/:project/messages/:room/shared`
 * in a project's Chat tab, and which kind in `?kind=`, Media saying none.
 */
;(globalThis as { location?: unknown }).location = new URL('https://usetuff.test/')
const { format, known, parse } = await import('../src/data/route.js')

const P = '0190a000-0000-7000-8000-000000000001'
const R = '0190a000-0000-7000-8000-0000000000aa'
known({ workspace: 'acme', projects: [{ id: P, slug: 'site' }] })

test('a room’s shared things are read from the address and written back', () => {
  assert.deepEqual(parse(`/acme/chat/${R}/shared`), { view: 'chat', roomId: R, shared: 'media' })
  assert.deepEqual(parse(`/acme/chat/${R}/shared?kind=links`), { view: 'chat', roomId: R, shared: 'links' })
  assert.equal(format({ view: 'chat', roomId: R, shared: 'media' }), `/acme/chat/${R}/shared`)
  assert.equal(format({ view: 'chat', roomId: R, shared: 'files' }), `/acme/chat/${R}/shared?kind=files`)
  // A kind it does not know is the first.
  assert.deepEqual(parse(`/acme/chat/${R}/shared?kind=everything`), { view: 'chat', roomId: R, shared: 'media' })
})

test('in a project’s Chat tab too, and nowhere else in a project', () => {
  assert.deepEqual(parse(`/acme/site/messages/${R}/shared?kind=files`), {
    view: 'projects',
    projectId: P,
    tool: 'messages',
    objectId: R,
    shared: 'files',
  })
  assert.equal(
    format({ view: 'projects', projectId: P, tool: 'messages', objectId: R, shared: 'links' }),
    `/acme/site/messages/${R}/shared?kind=links`,
  )
  assert.equal(format({ view: 'projects', projectId: P, tool: 'tasks', objectId: R, shared: 'links' }), `/acme/site/tasks/${R}`)
})

test('a message’s own address is still a message', () => {
  const M = '0190a000-0000-7000-8000-0000000000bb'
  assert.deepEqual(parse(`/acme/chat/${R}/${M}`), { view: 'chat', roomId: R, messageId: M })
})
