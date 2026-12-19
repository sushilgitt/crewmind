import { test } from 'node:test'
import assert from 'node:assert/strict'
import { drawnSort, inOrder, viewOf, type Task } from '../src/ui/tasks/model.jsx'

/* Ordered by status. */

const task = (title: string, list_id: string | null, sort_key: string): Task => ({
  id: title,
  number: 1,
  title,
  list_id,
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

/* The project's lists as Settings → Lists has them: Doing was moved first. */
const lists = [{ id: 'doing' }, { id: 'backlog' }, { id: 'done' }]
const rows = [
  task('Done a', 'done', 'a1'),
  task('Backlog b', 'backlog', 'a2'),
  task('Doing b', 'doing', 'a2'),
  task('Nowhere', null, 'a0'),
  task('Backlog a', 'backlog', 'a1'),
  task('Doing a', 'doing', 'a1'),
  task('Gone', 'deleted-list', 'a0'),
]
const titles = (ts: Task[]) => ts.map((t) => t.title)

test('by status is the project’s list order, and a list’s tasks keep their manual order', () => {
  assert.deepEqual(titles(inOrder(rows, 'status', 'asc', lists)), [
    'Doing a',
    'Doing b',
    'Backlog a',
    'Backlog b',
    'Done a',
    // No list, or one the project no longer has: after every list.
    'Nowhere',
    'Gone',
  ])
})

test('the other way round turns the lists, not the tasks inside one', () => {
  assert.deepEqual(titles(inOrder(rows, 'status', 'desc', lists)), [
    'Done a',
    'Backlog a',
    'Backlog b',
    'Doing a',
    'Doing b',
    'Nowhere',
    'Gone',
  ])
})

test('the order follows the lists when they are moved, and leaves its input alone', () => {
  const before = titles(rows)
  const moved = [{ id: 'done' }, { id: 'doing' }, { id: 'backlog' }]
  assert.deepEqual(titles(inOrder(rows, 'status', 'asc', moved)).slice(0, 5), ['Done a', 'Doing a', 'Doing b', 'Backlog a', 'Backlog b'])
  assert.deepEqual(titles(rows), before)
})

test('by status means something only where the lists are not already the groups', () => {
  const wide = true
  // The list, grouped by anything but its lists.
  assert.equal(drawnSort('status', viewOf('list', 'who', wide), 'who'), 'status')
  assert.equal(drawnSort('status', viewOf('list', 'priority', wide), 'priority'), 'status')
  assert.equal(drawnSort('status', viewOf('list', 'label', wide), 'label'), 'status')
  assert.equal(drawnSort('status', viewOf('list', 'due', wide), 'due'), 'status')
  assert.equal(drawnSort('status', viewOf('list', 'cycle', wide), 'cycle'), 'status')
  // Grouped by list, every band is one list: the manual order.
  assert.equal(drawnSort('status', viewOf('list', 'list', wide), 'list'), 'manual')
  // A board of members or labels on a desk orders by it; a board of lists does not.
  assert.equal(drawnSort('status', viewOf('board', 'who', wide), 'who'), 'status')
  assert.equal(drawnSort('status', viewOf('board', 'label', wide), 'label'), 'status')
  assert.equal(drawnSort('status', viewOf('board', 'who', false), 'who'), 'manual')
  assert.equal(drawnSort('status', viewOf('board', 'priority', wide), 'priority'), 'manual')
  // The timeline's bands are its lists.
  assert.equal(drawnSort('status', viewOf('timeline', 'who', wide), 'who'), 'manual')
  // Below a desk the timeline is the list, grouped by assignee here.
  assert.equal(drawnSort('status', viewOf('timeline', 'who', false), 'who'), 'status')
  // Any other ordering is left as it was asked.
  assert.equal(drawnSort('due', viewOf('list', 'list', wide), 'list'), 'due')
})
