import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dayOf, isoOf, weekdayOf } from '../src/ui/tasks/timeline/scale.js'
import {
  dayAtPoint,
  fit,
  gridOf,
  laneWeek,
  monthNamed,
  repeatsOf,
  resized,
  spanOf,
  stepped,
  weekStartOf,
  type Item,
} from '../src/ui/tasks/calendar/month.js'
import { datesFor } from '../src/ui/tasks/timeline/scale.js'

/**
 * The calendar's arithmetic: the six weeks of a
 * month from the project's first day of the week, the bars of a week laid
 * in lanes and cut where they go on into the next, what a cell has room
 * for, and where a repeat falls.
 */

const d = dayOf
const iso = isoOf

test('a month is six weeks from the week its first day is in, for a Monday, a Sunday and a Saturday start', () => {
  /* 1 December 2026 is a Tuesday. */
  assert.equal(weekdayOf(d('2026-12-01')), 2)
  const monday = gridOf(d('2026-12-17'), 'month', 1)
  assert.equal(iso(monday.from), '2026-11-30')
  assert.equal(iso(monday.to), '2027-01-10')
  assert.equal(monday.weeks.length, 6)
  assert.deepEqual(monday.weeks.map(iso), ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04'])

  const sunday = gridOf(d('2026-12-17'), 'month', 7)
  assert.equal(iso(sunday.from), '2026-11-29')
  assert.equal(weekdayOf(sunday.from), 7)
  assert.equal(iso(sunday.to), '2027-01-09')

  const saturday = gridOf(d('2026-12-17'), 'month', 6)
  assert.equal(iso(saturday.from), '2026-11-28')
  assert.equal(weekdayOf(saturday.from), 6)

  /* A month that starts on the week's first day starts the grid on it. */
  assert.equal(iso(gridOf(d('2027-02-14'), 'month', 1).from), '2027-02-01')
  assert.equal(iso(gridOf(d('2026-11-14'), 'month', 7).from), '2026-11-01')
  /* Every grid is forty-two days, whichever month: one height for all of them. */
  for (const m of ['2026-02-10', '2027-02-10', '2026-08-31', '2027-05-01'])
    for (const s of [1, 6, 7]) {
      const g = gridOf(d(m), 'month', s)
      assert.equal(g.to - g.from + 1, 42)
      assert.ok(g.from <= dayOf(`${m.slice(0, 7)}-01`))
    }
})

test('a week is seven days from its first; ‹ and › step a month or a week', () => {
  const w = gridOf(d('2026-12-03'), 'week', 1)
  assert.deepEqual([iso(w.from), iso(w.to)], ['2026-11-30', '2026-12-06'])
  assert.equal(iso(gridOf(d('2026-12-03'), 'week', 7).from), '2026-11-29')
  assert.equal(iso(weekStartOf(d('2026-12-05'), 6)), '2026-12-05')

  assert.equal(iso(stepped(d('2026-12-17'), 'month', 1)), '2027-01-01')
  assert.equal(iso(stepped(d('2026-12-17'), 'month', -1)), '2026-11-01')
  assert.equal(iso(stepped(d('2027-01-31'), 'month', 1)), '2027-02-01')
  assert.equal(iso(stepped(d('2026-03-31'), 'month', -13)), '2025-02-01')
  assert.equal(iso(stepped(d('2026-12-17'), 'week', -1)), '2026-12-10')
})

test('a task is on its days: start to due, a date at one end only is that day', () => {
  assert.deepEqual(spanOf({ starts_on: '2026-12-03', due_on: '2026-12-08' }), { from: d('2026-12-03'), to: d('2026-12-08') })
  assert.deepEqual(spanOf({ due_on: '2026-12-08' }), { from: d('2026-12-08'), to: d('2026-12-08') })
  assert.deepEqual(spanOf({ starts_on: '2026-12-03' }), { from: d('2026-12-03'), to: d('2026-12-03') })
  assert.equal(spanOf({}), null)
})

test('a bar over two weeks is one bar in each, cut where it goes on — for Monday and Sunday starts', () => {
  const span: Item = { id: 'a', from: d('2026-12-03'), to: d('2026-12-08') }
  /* Monday first: Thursday to Sunday, then Monday and Tuesday. */
  const mon = gridOf(d('2026-12-01'), 'month', 1)
  const first = laneWeek([span], mon.weeks[0]!)
  assert.deepEqual(first, [{ id: 'a', col0: 3, col1: 6, lane: 0, cutStart: false, cutEnd: true, ghost: false }])
  const second = laneWeek([span], mon.weeks[1]!)
  assert.deepEqual(second, [{ id: 'a', col0: 0, col1: 1, lane: 0, cutStart: true, cutEnd: false, ghost: false }])
  assert.deepEqual(laneWeek([span], mon.weeks[2]!), [])

  /* Sunday first: Thursday to Saturday, then Sunday to Tuesday. */
  const sun = gridOf(d('2026-12-01'), 'month', 7)
  assert.deepEqual(
    laneWeek([span], sun.weeks[0]!).map((p) => [p.col0, p.col1, p.cutEnd]),
    [[4, 6, true]],
  )
  assert.deepEqual(
    laneWeek([span], sun.weeks[1]!).map((p) => [p.col0, p.col1, p.cutStart]),
    [[0, 2, true]],
  )

  /* Longer than a week: every column of the middle one, cut both ends. */
  const long: Item = { id: 'l', from: d('2026-12-01'), to: d('2026-12-20') }
  assert.deepEqual(laneWeek([long], mon.weeks[1]!), [{ id: 'l', col0: 0, col1: 6, lane: 0, cutStart: true, cutEnd: true, ghost: false }])
})

test('the lanes of a week: by first day, the longer first, each in the first lane free across its days', () => {
  const week = d('2026-11-30')
  const items: Item[] = [
    { id: 'tue', from: week + 1, to: week + 1 },
    { id: 'monWed', from: week, to: week + 2 },
    { id: 'mon', from: week, to: week },
    { id: 'thuFri', from: week + 3, to: week + 4 },
    { id: 'repeat', from: week, to: week, ghost: true },
  ]
  const placed = laneWeek(items, week)
  const lane = Object.fromEntries(placed.map((p) => [p.id, p.lane]))
  /* The span starting Monday first, then Monday's one day, then the repeat. */
  assert.equal(lane.monWed, 0)
  assert.equal(lane.mon, 1)
  assert.equal(lane.repeat, 2)
  /* Tuesday: under the span, in the first lane free there. */
  assert.equal(lane.tue, 1)
  /* Thursday is free in the first lane again. */
  assert.equal(lane.thuFri, 0)
})

test('what a cell has room for: the last lane says +N more where a day has more, and repeats are not counted', () => {
  const week = d('2026-11-30')
  /* Four on Monday, one across Monday to Wednesday among them, and one on Friday. */
  const items: Item[] = [
    { id: 'span', from: week, to: week + 2 },
    { id: 'a', from: week, to: week },
    { id: 'b', from: week, to: week },
    { id: 'c', from: week, to: week },
    { id: 'fri', from: week + 4, to: week + 4 },
    { id: 'ghost', from: week + 4, to: week + 4, ghost: true },
  ]
  const placed = laneWeek(items, week)
  /* Room for three: Monday has four, so its third place says +2 more. */
  const three = fit(placed, 3)
  assert.deepEqual([...three.drawn].sort(), ['a', 'fri', 'ghost', 'span'])
  assert.equal(three.more[0], 2)
  assert.equal(three.more[1], 0)
  assert.equal(three.more[4], 0)
  /* Room for four: everything. */
  const four = fit(placed, 4)
  assert.equal(four.drawn.size, 6)
  assert.deepEqual(four.more, [0, 0, 0, 0, 0, 0, 0])
  /* Room for one: Monday's span would stand where +N more goes, so it is counted too. */
  const one = fit(placed, 1)
  assert.equal(one.drawn.has('span'), false)
  assert.equal(one.more[0], 4)
  assert.equal(one.more[1], 1)
  assert.equal(one.drawn.has('fri'), true)
  /* The repeat on Friday is under its task, past a one-lane cell: not drawn, not counted. */
  assert.equal(one.drawn.has('ghost'), false)
  assert.equal(one.more[4], 0)
})

test('the next repeat of a task: its one next due day, from its due date by its rule, never before today', () => {
  const today = d('2026-12-01')
  const weekly = {
    id: 't',
    due_on: '2026-12-04',
    starts_on: '2026-12-03',
    completed_at: null,
    repeat: { every: 'week' as const, weekdays: [5] },
  }
  /* One, on its day alone — not a copy of the span, and not every repeat in the month. */
  const r = repeatsOf(weekly, d('2026-11-30'), d('2027-01-10'), today)
  assert.deepEqual(
    r.map((x) => [iso(x.from), iso(x.to)]),
    [['2026-12-11', '2026-12-11']],
  )
  assert.ok(r.every((x) => x.ghost))
  /* Every weekday over six days: still one. */
  const weekdays = {
    id: 'w',
    due_on: '2026-11-22',
    starts_on: '2026-11-17',
    completed_at: null,
    repeat: { every: 'week' as const, weekdays: [1, 2, 3, 4, 5] },
  }
  assert.equal(repeatsOf(weekdays, d('2026-11-30'), d('2027-01-10'), today).length, 1)
  /* Late: the next is today's or after, as the server makes it. */
  const daily = { id: 'd', due_on: '2026-11-20', completed_at: null, repeat: { every: 'day' as const } }
  assert.equal(iso(repeatsOf(daily, d('2026-11-30'), d('2026-12-06'), today)[0]!.to), '2026-12-01')
  /* Counted from when it is done, finished, or with no due date: none. */
  assert.deepEqual(repeatsOf({ ...weekly, repeat: { every: 'week', from: 'done' } }, d('2026-11-30'), d('2027-01-10'), today), [])
  assert.deepEqual(repeatsOf({ ...weekly, completed_at: '2026-12-01T10:00:00Z' }, d('2026-11-30'), d('2027-01-10'), today), [])
  assert.deepEqual(repeatsOf({ ...weekly, due_on: null }, d('2026-11-30'), d('2027-01-10'), today), [])
  /* Outside the days shown: none. */
  assert.deepEqual(repeatsOf(weekly, d('2027-02-01'), d('2027-02-28'), today), [])
})

test('the day under the pointer: its row and its seventh, the next row the next week, across the boundary', () => {
  /* Six rows of a hundred, seven days of a hundred each, from 30 November (a Monday). */
  const g = gridOf(d('2026-12-17'), 'month', 1)
  const rows = g.weeks.map((_, i) => ({ top: 100 * i, bottom: 100 * (i + 1), left: 0, width: 700 }))
  /* Sunday 6 December, the first week's last day; Monday 7, the next row's first. */
  assert.equal(iso(dayAtPoint(690, 50, rows, g.weeks)!), '2026-12-06')
  assert.equal(iso(dayAtPoint(10, 150, rows, g.weeks)!), '2026-12-07')
  /* A day's edges: its first pixel is it, the last pixel of the one before is not. */
  assert.equal(iso(dayAtPoint(100, 150, rows, g.weeks)!), '2026-12-08')
  assert.equal(iso(dayAtPoint(99, 150, rows, g.weeks)!), '2026-12-07')
  /* The bottom row's last day, and nothing off the grid. */
  assert.equal(iso(dayAtPoint(699, 599, rows, g.weeks)!), '2027-01-10')
  assert.equal(dayAtPoint(10, 600, rows, g.weeks), null)
  assert.equal(dayAtPoint(-1, 50, rows, g.weeks), null)
  assert.equal(dayAtPoint(700, 50, rows, g.weeks), null)
})

test('an end taken to a day: never past the other end; one day is a deadline, as the timeline has it', () => {
  const span = { from: d('2026-12-03'), to: d('2026-12-08') }
  /* The end across the week boundary, back to Friday the 4th, and on. */
  assert.deepEqual(resized(span, 'end', d('2026-12-04')), { from: d('2026-12-03'), to: d('2026-12-04') })
  assert.deepEqual(resized(span, 'end', d('2026-12-15')), { from: d('2026-12-03'), to: d('2026-12-15') })
  /* Before the start: held at the start. */
  assert.deepEqual(resized(span, 'end', d('2026-11-30')), { from: d('2026-12-03'), to: d('2026-12-03') })
  assert.deepEqual(resized(span, 'start', d('2026-12-01')), { from: d('2026-12-01'), to: d('2026-12-08') })
  assert.deepEqual(resized(span, 'start', d('2026-12-20')), { from: d('2026-12-08'), to: d('2026-12-08') })
  /* A deadline stretched from its day, either way. */
  const due = { from: d('2026-12-05'), to: d('2026-12-05') }
  assert.deepEqual(resized(due, 'end', d('2026-12-09')), { from: d('2026-12-05'), to: d('2026-12-09') })
  assert.deepEqual(resized(due, 'start', d('2026-12-02')), { from: d('2026-12-02'), to: d('2026-12-05') })
  /* Shortened to one day: due then, with no start. */
  const was = { starts_on: '2026-12-03', due_on: '2026-12-08' }
  const one = resized(span, 'end', d('2026-12-01'))
  assert.deepEqual(datesFor(was, { kind: 'bar', ...one }), { starts_on: null, due_on: '2026-12-03' })
  assert.deepEqual(datesFor(was, { kind: 'bar', ...resized(span, 'end', d('2026-12-06')) }), {
    starts_on: '2026-12-03',
    due_on: '2026-12-06',
  })
})

test('a scrolled run of weeks names the month with the most of its days in view, the later on a tie', () => {
  /* Six weeks from Monday 30 November: December's. */
  assert.equal(iso(monthNamed(d('2026-11-30'), 6)), '2026-12-01')
  /* From Monday 21 December: eleven of December's days and thirty-one of January's. */
  assert.equal(iso(monthNamed(d('2026-12-21'), 6)), '2027-01-01')
  /* From Monday 14 December: eighteen and twenty-four. */
  assert.equal(iso(monthNamed(d('2026-12-14'), 6)), '2027-01-01')
  /* From Monday 9 November: twenty-two of November's and twenty of December's. */
  assert.equal(iso(monthNamed(d('2026-11-09'), 6)), '2026-11-01')
  /* Fourteen days each, of two weeks: the later. */
  assert.equal(iso(monthNamed(d('2026-12-18'), 2)), '2026-12-01')
})
