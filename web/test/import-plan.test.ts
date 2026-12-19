import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fit, kindOf, MOST, pagesOf, safeLink, type Issue } from '../src/data/importPlan.js'

/* What every file import reads its file into before a byte is sent. */

const issue = (more: Partial<Issue> = {}): Issue => ({
  origin: 'o',
  title: 't',
  body: '',
  priority: 0,
  dueDate: null,
  createdAt: '2026-10-01T00:00:00Z',
  completedAt: null,
  state: null,
  assignee: null,
  creator: null,
  labels: [],
  cycle: null,
  parent: null,
  comments: [],
  ...more,
})

test('a list is a kind by its name', () => {
  assert.equal(kindOf('Backlog'), 'backlog')
  assert.equal(kindOf('Doing'), 'started')
  assert.equal(kindOf('Done ✅'), 'completed')
  assert.equal(kindOf('To Do'), 'unstarted')
})

test('a task’s comments are kept to what the server takes, and what was left is said', () => {
  const many = Array.from({ length: 2100 }, (_, i) => ({ body: `c${i}`, createdAt: '2026-10-01T00:00:00Z', user: null }))
  const out = fit(issue({ comments: many }), 'Trello')
  assert.equal(out.issue.comments.length, MOST.comments)
  assert.equal(out.left, 100)
  assert.match(out.issue.body, /100 later comments in Trello were too long to bring/)
  // A body past what one holds is cut, with a line saying so.
  const long = fit(issue({ body: 'x'.repeat(MOST.body + 10) }), 'Trello').issue.body
  assert.ok(long.length <= MOST.body)
  assert.match(long, /Shortened when brought from Trello/)
  // And a task that would not go in a page loses its last comments, not the page.
  const heavy = Array.from({ length: 40 }, () => ({ body: 'y'.repeat(90_000), createdAt: '2026-10-01T00:00:00Z', user: null }))
  const sent = fit(issue({ comments: heavy }), 'Trello')
  assert.ok(new TextEncoder().encode(JSON.stringify(sent.issue)).length <= MOST.page)
  assert.ok(sent.left > 0)
})

test('pages are a hundred at most and under two megabytes, in order', () => {
  const items = Array.from({ length: 250 }, (_, i) => issue({ origin: `o${i}` }))
  const pages = pagesOf(items)
  assert.deepEqual(
    pages.map((p) => p.length),
    [100, 100, 50],
  )
  assert.deepEqual(
    pages.flat().map((i) => i.origin),
    items.map((i) => i.origin),
  )
  const big = Array.from({ length: 5 }, (_, i) => issue({ origin: `b${i}`, body: 'z'.repeat(600_000) }))
  assert.ok(pagesOf(big).every((p) => new TextEncoder().encode(JSON.stringify(p)).length <= MOST.page))
})

test('a link is a web or mail address, or nothing', () => {
  assert.equal(safeLink('https://trello.com/c/abc'), 'https://trello.com/c/abc')
  assert.equal(safeLink('mailto:ana@example.com'), 'mailto:ana@example.com')
  assert.equal(safeLink('javascript:alert(1)'), null)
  assert.equal(safeLink('data:text/html,<b>x</b>'), null)
  assert.equal(safeLink('JaVaScRiPt:alert(1)'), null)
  assert.equal(safeLink(42), null)
})
