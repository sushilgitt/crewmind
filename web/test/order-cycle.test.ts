import { test } from 'node:test'
import assert from 'node:assert/strict'
import { drawnSort, inOrder, viewOf, type Task } from '../src/ui/tasks/model.jsx'

/* Ordered by sprint. */

const task = (title: string, cycle_id: string | null, sort_key: string): Task => ({
  id: title,
  number: 1,
  title,
  list_id: 'doing',
  cycle_id,
  assignee_id: null,
  due_on: null,
  priority: null,
  starts_at: null,
  ends_at: null,
  sort_key,
  completed_at: null,
  decided_at: '2026-12-01T00:00:00Z',
  parent_id: null,
})

/* The project's sprints as the server gives them and the bands grouped by
   sprint stand: newest first by when they start. */
const cycles = [{ id: 's3' }, { id: 's2' }, { id: 's1' }]
const rows = [
  task('S1 a', 's1', 'a1'),
  task('S2 b', 's2', 'a2'),
  task('None', null, 'a0'),
  task('S3 b', 's3', 'a2'),
  task('S2 a', 's2', 'a1'),
  task('Gone', 'removed-sprint', 'a0'),
  task('S3 a', 's3', 'a1'),
]
const titles = (ts: Task[]) => ts.map((t) => t.title)

test('by sprint is the order the sprints stand in as bands, and a sprint’s tasks keep their manual order', () => {
  assert.deepEqual(titles(inOrder(rows, 'cycle', 'asc', [], cycles)), [
    'S3 a',
    'S3 b',
    'S2 a',
    'S2 b',
    'S1 a',
    // No sprint, or one the project no longer has: after every sprint.
    'None',
    'Gone',
  ])
})

test('the other way round turns the sprints, not the tasks inside one', () => {
  assert.deepEqual(titles(inOrder(rows, 'cycle', 'desc', [], cycles)), ['S1 a', 'S2 a', 'S2 b', 'S3 a', 'S3 b', 'None', 'Gone'])
})

test('a task with no sprint field at all goes with the ones in none, and the input is left alone', () => {
  const before = titles(rows)
  const bare: Task = { ...task('Bare', null, 'a0') }
  delete bare.cycle_id
  assert.deepEqual(titles(inOrder([bare, rows[0]!], 'cycle', 'asc', [], cycles)), ['S1 a', 'Bare'])
  assert.deepEqual(titles(rows), before)
})

test('by sprint settles to manual only where the sprints are the groups', () => {
  const wide = true
  assert.equal(drawnSort('cycle', viewOf('list', 'cycle', wide), 'cycle'), 'manual')
  assert.equal(drawnSort('cycle', viewOf('timeline', 'cycle', false), 'cycle'), 'manual')
  assert.equal(drawnSort('cycle', viewOf('list', 'list', wide), 'list'), 'cycle')
  assert.equal(drawnSort('cycle', viewOf('list', 'who', wide), 'who'), 'cycle')
  // A board's columns are lists, members or labels — never the sprints.
  assert.equal(drawnSort('cycle', viewOf('board', 'list', wide), 'list'), 'cycle')
  assert.equal(drawnSort('cycle', viewOf('board', 'cycle', wide), 'cycle'), 'cycle')
  assert.equal(drawnSort('cycle', viewOf('board', 'who', wide), 'who'), 'cycle')
  assert.equal(drawnSort('cycle', viewOf('board', 'label', wide), 'label'), 'cycle')
})
