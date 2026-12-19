import { test } from 'node:test'
import assert from 'node:assert/strict'

/*
 * Files' places and its Type filter:
 * the top level at `/files`, a type in
 * `?type=`, Recently Deleted at `/files/deleted`, while `/files/7` is still a
 * file. The kinds' old addresses are still read, as their kind,
 * for the screen to settle on `?type=`.
 */
;(globalThis as { location?: unknown }).location = new URL('https://usetuff.test/')
const { format, known, parse } = await import('../src/data/route.js')

const P = '0190a000-0000-7000-8000-000000000001'
known({ workspace: 'acme', projects: [{ id: P, slug: 'site' }] })

test('Recently Deleted is read from its address and written back to it', () => {
  const r = parse('/acme/site/files/deleted')
  assert.deepEqual(r, { view: 'projects', projectId: P, tool: 'files', kind: 'deleted' })
  assert.equal(format(r), '/acme/site/files/deleted')
})

test('the type is read from ?type= and written back to it', () => {
  for (const type of ['docs', 'images', 'uploads', 'links']) {
    const r = parse(`/acme/site/files?type=${type}`)
    assert.deepEqual(r, { view: 'projects', projectId: P, tool: 'files', type }, type)
    assert.equal(format(r), `/acme/site/files?type=${type}`)
  }
  /* A word that is no type is no filter. */
  assert.deepEqual(parse('/acme/site/files?type=videos'), { view: 'projects', projectId: P, tool: 'files' })
  assert.equal(format({ view: 'projects', projectId: P, tool: 'files', type: 'videos' }), '/acme/site/files')
})

test('a type narrows a folder too, and never the bin or a file open', () => {
  const r = parse('/acme/site/files/folder/12?type=images')
  assert.deepEqual(r, { view: 'projects', projectId: P, tool: 'files', kind: 'folder:12', type: 'images' })
  assert.equal(format(r), '/acme/site/files/folder/12?type=images')
  assert.deepEqual(parse('/acme/site/files/deleted?type=images'), { view: 'projects', projectId: P, tool: 'files', kind: 'deleted' })
  assert.equal(format({ view: 'projects', projectId: P, tool: 'files', kind: 'deleted', type: 'images' }), '/acme/site/files/deleted')
  assert.equal(format({ view: 'projects', projectId: P, tool: 'files', type: 'images', at: 7 }), '/acme/site/files/7')
  /* Only under files. */
  assert.equal(format({ view: 'projects', projectId: P, tool: 'posts', type: 'images' }), '/acme/site/posts')
  assert.deepEqual(parse('/acme/site/posts?type=images'), { view: 'projects', projectId: P, tool: 'posts' })
})

test('the kinds’ old addresses are still read, as their kind, for the screen to settle', () => {
  for (const kind of ['docs', 'images', 'uploads', 'links']) {
    assert.deepEqual(parse(`/acme/site/files/${kind}`), { view: 'projects', projectId: P, tool: 'files', kind }, kind)
    /* What the screen settles on: the type, the old place dropped. */
    assert.equal(format({ view: 'projects', projectId: P, tool: 'files', type: kind }), `/acme/site/files?type=${kind}`)
  }
})

test('a number after files is still a file, and a bare /files names no place', () => {
  assert.deepEqual(parse('/acme/site/files/7'), { view: 'projects', projectId: P, tool: 'files', at: 7 })
  assert.deepEqual(parse('/acme/site/files'), { view: 'projects', projectId: P, tool: 'files' })
  assert.equal(format({ view: 'projects', projectId: P, tool: 'files' }), '/acme/site/files')
})

test('a file open wins over the place it was opened from', () => {
  assert.equal(format({ view: 'projects', projectId: P, tool: 'files', kind: 'deleted', at: 7 }), '/acme/site/files/7')
})

test('the words mean a place only under files', () => {
  assert.deepEqual(parse('/acme/site/tasks/deleted'), { view: 'projects', projectId: P, tool: 'tasks', objectId: 'deleted' })
  assert.equal(format({ view: 'projects', projectId: P, tool: 'posts', kind: 'images' }), '/acme/site/posts')
  assert.deepEqual(parse('/acme/site/files/whatever'), { view: 'projects', projectId: P, tool: 'files', objectId: 'whatever' })
})

/* A folder is a place too. */
test('a folder is read from /files/folder/:number and written back to it', () => {
  const r = parse('/acme/site/files/folder/12')
  assert.deepEqual(r, { view: 'projects', projectId: P, tool: 'files', kind: 'folder:12' })
  assert.equal(format(r), '/acme/site/files/folder/12')
  /* A file opened from a folder wins over it, as over a kind. */
  assert.equal(format({ view: 'projects', projectId: P, tool: 'files', kind: 'folder:12', at: 7 }), '/acme/site/files/7')
  /* `folder` without a number is no place. */
  assert.deepEqual(parse('/acme/site/files/folder'), { view: 'projects', projectId: P, tool: 'files', objectId: 'folder' })
  assert.deepEqual(parse('/acme/site/files/folder/x'), { view: 'projects', projectId: P, tool: 'files', objectId: 'folder' })
})
