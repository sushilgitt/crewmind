import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readList, isAList, mayBeAList } from '../src/data/taskList.js'

/* A list into tasks. */

test('each top-level item is a task, items under it its parts, and a tick is done', () => {
  const r = readList(
    [
      '# Launch',
      '',
      'What has to happen first:',
      '',
      '- [x] Write the brief',
      '- Build the page',
      '  - [ ] Header',
      '  - [x] Footer',
      '* Ship it',
    ].join('\n'),
  )
  assert.deepEqual(
    r.items.map((i) => [i.title, i.done, i.parts.map((p) => [p.title, p.done])]),
    [
      ['Write the brief', true, []],
      [
        'Build the page',
        false,
        [
          ['Header', false],
          ['Footer', true],
        ],
      ],
      ['Ship it', false, []],
    ],
  )
  assert.equal(r.tasks, 3)
  assert.equal(r.parts, 2)
  assert.equal(r.done, 2)
})

test('numbers are bullets too, and a tab is four spaces', () => {
  const r = readList('1. One\n\t1) Under one\n2) Two')
  assert.deepEqual(
    r.items.map((i) => [i.title, i.parts.map((p) => p.title)]),
    [
      ['One', ['Under one']],
      ['Two', []],
    ],
  )
})

test('an item three deep is a part of the task at the top of its branch, in order', () => {
  const r = readList('- Top\n  - Middle\n    - Deep\n  - Next\n- Other')
  assert.deepEqual(
    r.items.map((i) => [i.title, i.parts.map((p) => p.title)]),
    [
      ['Top', ['Middle', 'Deep', 'Next']],
      ['Other', []],
    ],
  )
})

test('with no list items, each line is a task and a heading loses its marks', () => {
  const r = readList('## Call the printer\n\nBook the room\n   \nSend the invites\n')
  assert.deepEqual(
    r.items.map((i) => i.title),
    ['Call the printer', 'Book the room', 'Send the invites'],
  )
  assert.equal(r.parts, 0)
})

test('fenced code is left out, and an empty item is skipped', () => {
  const r = readList('- Real\n```\n- not a task\n```\n- \n- [ ] \n- Also real')
  assert.deepEqual(
    r.items.map((i) => i.title),
    ['Real', 'Also real'],
  )
})

test('a long line is titled by the shared rule, and the whole of it kept', () => {
  const long = `- ${'word '.repeat(80).trim()}`
  const [item] = readList(long).items
  assert.ok(item)
  assert.ok(item.title.length <= 300)
  assert.ok(item.title.endsWith('…'))
  assert.equal(item.whole, 'word '.repeat(80).trim())
})

test('one line is not a list; two are', () => {
  assert.equal(isAList(readList('Just a title')), false)
  assert.equal(isAList(readList('- Just one item')), false)
  assert.equal(isAList(readList('One\nTwo')), true)
  assert.equal(isAList(readList('- One\n  - its part')), true)
})

test('a file is a list by its name or its type', () => {
  assert.equal(mayBeAList({ name: 'plan.md', type: '' }), true)
  assert.equal(mayBeAList({ name: 'PLAN.TXT', type: '' }), true)
  assert.equal(mayBeAList({ name: 'notes', type: 'text/plain' }), true)
  assert.equal(mayBeAList({ name: 'photo.png', type: 'image/png' }), false)
})
