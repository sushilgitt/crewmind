import { test } from 'node:test'
import assert from 'node:assert/strict'

/*
 * A new task from a link: the
 * address only fills the window, its words are plain text cut to what a
 * person could type, and nothing but its four names is read.
 */
;(globalThis as { location?: unknown }).location = new URL('https://usetuff.test/')
const { askedFor, format, known, parse } = await import('../src/data/route.js')
const { askedOf, bodyDoc, oneNamed, TITLE_MOST, BODY_MOST } = await import('../src/data/newTaskLink.js')

const P = '0190a000-0000-7000-8000-000000000001'
known({ workspace: 'acme', projects: [{ id: P, slug: 'site' }] })

test('into a project: its tasks, with the window asked for over them', () => {
  const r = parse('/acme/site/tasks/new?title=Fix%20the%20footer&body=It%20overlaps&list=Doing&labels=bug,web')
  assert.deepEqual(r, {
    view: 'projects',
    projectId: P,
    tool: 'tasks',
    making: { title: 'Fix the footer', body: 'It overlaps', list: 'Doing', labels: ['bug', 'web'] },
  })
  /* Settled, the address is the tasks: `format` never writes the window. */
  assert.equal(format(r), '/acme/site/tasks')
  /* `new` is no task's number anywhere else. */
  assert.deepEqual(parse('/acme/site/tasks/41'), { view: 'projects', projectId: P, tool: 'tasks', at: 41 })
})

test('with no project, `/new` alone, which no workspace may be called', () => {
  assert.deepEqual(parse('/new?title=Hello'), { view: 'my', making: { title: 'Hello' } })
  assert.equal(askedFor('https://usetuff.test/new?title=Hello'), '')
  /* After a workspace it is a project's name, as `new` may be. */
  assert.deepEqual(parse('/acme/new'), { view: 'projects', unknown: 'new' })
  /* A project nobody here knows is waited for by its name, as any link is. */
  assert.deepEqual(parse('/acme/elsewhere/tasks/new?title=x'), {
    view: 'projects',
    unknown: 'elsewhere',
    tool: 'tasks',
    making: { title: 'x' },
  })
})

test('only the four names are read, each as plain text, cut to a typed length', () => {
  const asked = askedOf(
    new URLSearchParams({
      title: `  <img src=x onerror=alert(1)>​‮ line\nbreak  ${'x'.repeat(400)}`,
      body: '<script>alert(1)</script>\r\nsecond line',
      assignee: 'someone',
      priority: 'urgent',
      due: '2026-12-31',
    }),
  )
  assert.deepEqual(Object.keys(asked).sort(), ['body', 'title'])
  assert.ok(asked.title!.startsWith('<img src=x onerror=alert(1)> line break '))
  assert.equal(asked.title!.length <= TITLE_MOST, true)
  assert.doesNotMatch(asked.title!, /[​‮\n]/)
  assert.equal(asked.body, '<script>alert(1)</script>\nsecond line')
  assert.equal(askedOf(new URLSearchParams({ body: 'y'.repeat(BODY_MOST + 50) })).body!.length, BODY_MOST)
  assert.deepEqual(askedOf(new URLSearchParams('title=%20%20&labels=,,')), {})
})

test('the body is text nodes, a paragraph a line — never markup', () => {
  assert.deepEqual(bodyDoc('<b>bold</b>\n\nend'), {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '<b>bold</b>' }] },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'end' }] },
    ],
  })
})

test('a list or a label is found by id or by its name in any case, or not at all', () => {
  const lists = [
    { id: 'a', name: 'Todo' },
    { id: 'b', name: 'Doing' },
  ]
  assert.equal(oneNamed(lists, 'b')?.name, 'Doing')
  assert.equal(oneNamed(lists, 'doing')?.id, 'b')
  assert.equal(oneNamed(lists, 'Done'), undefined)
})
