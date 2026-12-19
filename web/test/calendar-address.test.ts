import { test } from 'node:test'
import assert from 'node:assert/strict'

/*
 * The calendar's addresses: a project's at
 * `?view=calendar` on its tasks, and My Tasks' at `?view=calendar` on the
 * workspace's own root, beside the tab.
 */
;(globalThis as { location?: unknown }).location = new URL('https://usetuff.test/')
const { format, known, parse } = await import('../src/data/route.js')

const P = '0190a000-0000-7000-8000-000000000001'
known({ workspace: 'acme', projects: [{ id: P, slug: 'site' }] })

test("a project's calendar is its tasks' view", () => {
  const r = parse('/acme/site/tasks?view=calendar')
  assert.deepEqual(r, { view: 'projects', projectId: P, tool: 'tasks', mode: 'calendar' })
  assert.equal(format(r), '/acme/site/tasks?view=calendar')
})

test("My Tasks' calendar is read beside its tab and written back, the list and Assigned left out", () => {
  assert.deepEqual(parse('/acme?view=calendar'), { view: 'my', mode: 'calendar' })
  assert.equal(format({ view: 'my', mode: 'calendar' }), '/acme/?view=calendar')
  const both = parse('/acme?tab=created&view=calendar')
  assert.deepEqual(both, { view: 'my', tab: 'created', mode: 'calendar' })
  assert.equal(format(both), '/acme/?tab=created&view=calendar')
  /* The list is the default and says nothing; another word is no view. */
  assert.equal(format({ view: 'my', tab: 'created' }), '/acme/?tab=created')
  assert.deepEqual(parse('/acme?view=board'), { view: 'my' })
  assert.equal(format({ view: 'my', tab: 'assigned', mode: 'list' }), '/acme')
})
