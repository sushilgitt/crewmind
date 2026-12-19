import { test } from 'node:test'
import assert from 'node:assert/strict'
import { anyAgent, wakesOf } from '../src/data/wakes.js'
import { WAKES } from '../src/words/wakes.js'

/* Who a line wakes, said under it before it is sent. */

const people = [
  { actor_id: 'me', name: 'Yuri' },
  { actor_id: 'sam', name: 'Sam' },
  { actor_id: 'helper', name: 'Helper', agent: true, may_give_work: true },
  { actor_id: 'reviewer', name: 'Reviewer', agent: true },
  { actor_id: 'ops', name: 'Ops', agent: true, may_give_work: false },
]

test('the agents a line names are woken; a person named is not said, and nothing named is nothing', () => {
  assert.deepEqual(wakesOf([], people), { wakes: [], untold: [], note: false })
  assert.deepEqual(wakesOf(['sam'], people), { wakes: [], untold: [], note: false })
  assert.deepEqual(wakesOf(['helper', 'sam', 'reviewer'], people), { wakes: ['Helper', 'Reviewer'], untold: [], note: false })
})

test('an agent the reader may not give work to is said apart, as not told', () => {
  assert.deepEqual(wakesOf(['ops', 'helper'], people), { wakes: ['Helper'], untold: ['Ops'], note: false })
})

test('@everyone calls in every agent of a room, and means nothing on a comment', () => {
  assert.deepEqual(wakesOf(['everyone'], people, { room: true, me: 'me' }), {
    wakes: ['Helper', 'Reviewer'],
    untold: ['Ops'],
    note: false,
  })
  assert.deepEqual(wakesOf(['everyone'], people), { wakes: [], untold: [], note: false })
})

test('in a room, where people do not say `agent`, an agent is known by whom it takes work from', () => {
  const room = [
    { actor_id: 'sam', name: 'Sam' },
    { actor_id: 'helper', name: 'Helper', takes_work_from: 'project', may_give_work: true },
  ]
  assert.deepEqual(wakesOf(['helper', 'sam'], room, { room: true }), { wakes: ['Helper'], untold: [], note: false })
})

test('a note wakes nobody, whoever it names', () => {
  assert.deepEqual(wakesOf(['helper', 'ops'], people, { note: true }), { wakes: [], untold: [], note: true })
})

test('a line can wake somebody only where there is an agent to name', () => {
  assert.equal(anyAgent(people), true)
  assert.equal(anyAgent(people.filter((p) => !('agent' in p))), false)
  assert.equal(anyAgent([{ actor_id: 'a', name: 'A', agent: true }], 'a'), false)
})

test('the words: one, two, three and many', () => {
  assert.equal(WAKES.wakes(['Helper']), 'Wakes Helper')
  assert.equal(WAKES.wakes(['Helper', 'Reviewer']), 'Wakes Helper and Reviewer')
  assert.equal(WAKES.wakes(['A', 'B', 'C']), 'Wakes A, B and C')
  assert.equal(WAKES.wakes(['A', 'B', 'C', 'D']), 'Wakes 4 agents')
  assert.equal(WAKES.untold(['Ops']), 'Ops won’t be told')
  assert.equal(WAKES.untold(['Ops', 'Bot']), 'Ops and Bot won’t be told')
})
