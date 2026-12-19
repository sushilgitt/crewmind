import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ACTIONS_CAP, MOST_CARDS, cardsOf, isBoard, readBoard } from '../src/data/trello.js'

/* A Trello board's JSON export, read in the browser.
   The fixture is the export's shape as Trello's object
   definitions give it (`e2e/fixtures/trello-board.json`). */
const board = () =>
  JSON.parse(readFileSync(new URL('../../e2e/fixtures/trello-board.json', import.meta.url), 'utf8')) as Record<string, unknown>

const read = (raw: unknown, archived = false) => {
  const r = readBoard(raw, { archived })
  assert.ok(r.ok)
  return r
}

test('a board comes as its lists, its cards with their numbers, people, labels, dates, comments and checklists', () => {
  const r = read(board())
  const { plan } = r
  assert.deepEqual(plan.team, { id: '6740a1b2c3d4e5f601234567', key: '', name: 'Spring launch' })
  // Open lists in Trello's order, each a kind by its name; the closed one stays.
  assert.deepEqual(
    plan.states.map((s) => [s.name, s.type]),
    [
      ['To Do', 'unstarted'],
      ['Doing', 'started'],
      ['Done', 'completed'],
    ],
  )
  // Archived cards and cards in a closed list stay behind unless asked for.
  assert.equal(cardsOf(plan), 3)
  assert.equal(r.archived, 2)
  const brief = plan.issues.find((i) => i.origin === '6740a1b2c3d4e5f601232001')!
  assert.equal(brief.number, 1)
  assert.equal(plan.reserve, 3)
  assert.equal(brief.state, 'Doing')
  assert.equal(brief.startDate, '2026-03-02T09:00:00.000Z')
  assert.equal(brief.dueDate, '2026-03-06T17:00:00.000Z')
  // A label with no name is named by its colour.
  assert.deepEqual(brief.labels.sort(), ['Urgent', 'green'])
  // Two people on it: the project lets several.
  assert.equal(plan.several, true)
  assert.deepEqual(
    [brief.assignee, ...(brief.assignees ?? [])].map((p) => p?.key),
    ['5a1b2c3d4e5f60718293a4b5', '5a1b2c3d4e5f60718293a4b6'],
  )
  // People by Trello's id and name, never an email; how many tasks each.
  assert.deepEqual(
    plan.people.map((p) => [p.name, p.email, p.tasks]),
    [
      ['Ana Ruiz', null, 2],
      ['Ben Okafor', null, 2],
    ],
  )
  assert.equal(brief.creator?.name, 'Ana Ruiz')
  // Comments oldest first, under their writer's name.
  assert.deepEqual(
    brief.comments.map((c) => [c.user?.name, c.body]),
    [
      ['Ana Ruiz', 'First draft is in the doc.'],
      ['Ben Okafor', 'Legal wants it by Thursday.'],
    ],
  )
  // An uploaded file named with the card's link; a linked one is its link.
  assert.match(brief.body, /Attached in Trello: \[brief\.pdf\]\(https:\/\/trello\.com\/c\/Wb1Aa1Bb\)/)
  assert.match(brief.body, /\[Mood board\]\(https:\/\/www\.figma\.com\/file\/abc\/mood\)/)
  assert.equal(plan.left.files_withheld, 1)
  // A checklist is parts of the card, done when ticked, after it.
  const parts = plan.issues.filter((i) => i.parentOrigin === brief.origin)
  assert.deepEqual(
    parts.map((p) => [p.title, Boolean(p.completedAt), p.state, p.number]),
    [
      ['Draft the outline', true, 'Doing', undefined],
      ['Send it to legal', false, 'Doing', undefined],
    ],
  )
  assert.equal(parts[1]!.assignee?.key, '5a1b2c3d4e5f60718293a4b5')
  assert.ok(plan.issues.indexOf(parts[0]!) > plan.issues.indexOf(brief))
  // A card in a done list is done.
  const date = plan.issues.find((i) => i.title === 'Pick a date')!
  assert.ok(date.completedAt)
  assert.equal(plan.left.comments_older, undefined)
})

test('archived cards come into a done list named Archived when asked', () => {
  const { plan } = read(board(), true)
  assert.equal(cardsOf(plan), 5)
  assert.deepEqual(plan.states.at(-1), { id: 'archived', name: 'Archived', type: 'completed', position: 3 })
  const away = plan.issues.filter((i) => i.state === 'Archived').map((i) => i.title)
  assert.deepEqual(away.sort(), ['An old idea', 'Put away in Trello'])
  assert.ok(plan.issues.filter((i) => i.state === 'Archived').every((i) => i.completedAt))
})

test('two cards of one number: the board is numbered here, and each card says its own', () => {
  const b = board()
  const cards = b.cards as Record<string, unknown>[]
  cards[1]!.idShort = 1
  const { plan } = read(b)
  assert.ok(plan.issues.every((i) => i.number === undefined))
  assert.equal(plan.reserve, undefined)
  assert.match(plan.issues.find((i) => i.title === 'Book the venue')!.body, /\[Card 1 in Trello\]\(https:\/\/trello\.com\/c\/Wb1Aa1Bc\)/)
})

test('a full export says older comments stayed in Trello', () => {
  const b = board()
  const one = (b.actions as unknown[])[0]
  b.actions = Array.from({ length: ACTIONS_CAP }, () => one)
  assert.equal(read(b).plan.left.comments_older, 1)
})

test('a file that is not a board is refused, and one past the limit too', () => {
  assert.equal(isBoard(null), false)
  assert.equal(isBoard([]), false)
  assert.equal(isBoard({ id: 'x', lists: [], cards: [] }), false)
  assert.deepEqual(readBoard({ name: 'no id', lists: [], cards: [] }), { ok: false, why: 'shape' })
  assert.deepEqual(readBoard('a string'), { ok: false, why: 'shape' })
  const b = board()
  b.cards = Array.from({ length: MOST_CARDS + 1 }, () => ({}))
  assert.deepEqual(readBoard(b), { ok: false, why: 'cards' })
})

test('the file is text and ids, never ours: links only to web and mail, nothing out of shape', () => {
  const b = board()
  const card = (b.cards as Record<string, unknown>[])[0]!
  card.attachments = [
    { name: 'evil', url: 'javascript:alert(1)', isUpload: false },
    { name: 'data', url: 'data:text/html,<script>alert(1)</script>', isUpload: false },
    { name: '[x](javascript:alert(1))', url: 'https://example.com/ok', isUpload: false },
  ]
  // Ids not of Trello's shape are not things of this board.
  card.idMembers = ['../../etc', '5a1b2c3d4e5f60718293a4b5', { id: 'x' }]
  ;(b.cards as unknown[]).push({ id: "'; drop table task;--", name: 'Forged', idList: '6740a1b2c3d4e5f601231001' })
  card.name = 'x'.repeat(5000)
  const { plan } = read(b)
  const brief = plan.issues.find((i) => i.origin === '6740a1b2c3d4e5f601232001')!
  // The card's own Markdown is the server's parser's to read (its links are held there); the files' lines are ours.
  assert.doesNotMatch(brief.body.split('\n\n').slice(1).join(), /\]\(javascript:|\]\(data:/)
  // A name is its words: the brackets a link is made of are escaped.
  assert.match(brief.body, /\\\[x\\\]\\\(javascript:alert\\\(1\\\)\\\)\]\(https:\/\/example\.com\/ok\)/)
  assert.deepEqual([brief.assignee?.key, ...(brief.assignees ?? []).map((p) => p.key)], ['5a1b2c3d4e5f60718293a4b5'])
  assert.ok(!plan.issues.some((i) => i.title === 'Forged'))
  assert.equal(brief.title.length, 1000)
})

test('a large board is read in time linear in its size', () => {
  const b = board()
  const card = (b.cards as Record<string, unknown>[])[1]!
  b.cards = Array.from({ length: MOST_CARDS }, (_, i) => ({
    ...card,
    id: `6740a1b2c3d4e5f6${String(i).padStart(8, '0')}`,
    idShort: i + 1,
    desc: '[a](https://x.example) '.repeat(20),
  }))
  const t = performance.now()
  const { plan } = read(b)
  assert.equal(cardsOf(plan), MOST_CARDS)
  assert.ok(performance.now() - t < 5000)
})
