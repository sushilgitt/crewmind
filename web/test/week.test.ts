import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PLAIN_WEEK, isWeekendIn, isoDayOf, knowWeeks, leadOf, weekIn, weekOrder } from '../src/data/week.js'
import { mondays, dayOf, isoOf } from '../src/ui/tasks/timeline/scale.js'

/* A project's week. */

test('a week in the order it starts with', () => {
  assert.deepEqual(weekOrder(1), [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(weekOrder(7), [7, 1, 2, 3, 4, 5, 6], 'Sunday first')
  assert.deepEqual(weekOrder(6), [6, 7, 1, 2, 3, 4, 5], 'Saturday first')
})

test('a month’s grid leads with the days before its first, in that week', () => {
  /* 1 December 2026 is a Tuesday (2). */
  const first = isoDayOf(new Date(2026, 11, 1, 12))
  assert.equal(first, 2)
  assert.equal(leadOf(first, 1), 1, 'Monday first: one blank, the Monday')
  assert.equal(leadOf(first, 7), 2, 'Sunday first: Sunday and Monday blank')
  assert.equal(leadOf(first, 6), 3, 'Saturday first: three blanks')
  assert.equal(leadOf(first, 2), 0, 'it starts the week itself')
})

test('a weekend of Friday and Saturday', () => {
  const week = { starts: 7, weekend: [5, 6] }
  assert.equal(isWeekendIn(5, week), true)
  assert.equal(isWeekendIn(6, week), true)
  assert.equal(isWeekendIn(7, week), false)
  assert.equal(isWeekendIn(7, PLAIN_WEEK), true)
})

test('the week’s first days in a range, Sunday or Saturday first', () => {
  assert.deepEqual(mondays(dayOf('2026-12-01'), dayOf('2026-12-14'), 7).map(isoOf), ['2026-12-06', '2026-12-13'])
  assert.deepEqual(mondays(dayOf('2026-12-01'), dayOf('2026-12-14'), 6).map(isoOf), ['2026-12-05', '2026-12-12'])
  assert.deepEqual(mondays(dayOf('2026-12-01'), dayOf('2026-12-14')).map(isoOf), ['2026-12-07', '2026-12-14'])
})

test('a project the app has not heard of is Monday and Saturday–Sunday', () => {
  assert.deepEqual(weekIn('nobody'), PLAIN_WEEK)
  knowWeeks([{ id: 'p', week_starts: 7, weekend: [5, 6] }])
  assert.deepEqual(weekIn('p'), { starts: 7, weekend: [5, 6] })
  knowWeeks([{ id: 'q' }])
  assert.deepEqual(weekIn('q'), PLAIN_WEEK)
})
