import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DAY_PX,
  REACH,
  arrowPath,
  clampMark,
  dateOf,
  datesFor,
  dayOf,
  daysDrawn,
  isLate,
  isWeekend,
  isoOf,
  markOf,
  mondays,
  monthStarts,
  moved,
  todayDay,
  weekdayOf,
} from '../src/ui/tasks/timeline/scale.js'

/*
 * The timeline's arithmetic. Days are whole
 * numbers on UTC dates, so no zone and no clock change moves a bar.
 */

test('a day and its number go there and back, across a year, a leap day and a clock change', () => {
  for (const iso of ['1970-01-01', '2026-03-29', '2026-10-25', '2028-02-29', '2026-12-31', '2027-01-01']) {
    assert.equal(isoOf(dayOf(iso)), iso)
  }
  assert.equal(dayOf('1970-01-01'), 0)
  assert.equal(dayOf('2027-01-01') - dayOf('2026-12-31'), 1)
  assert.equal(dayOf('2026-03-30') - dayOf('2026-03-29'), 1, 'the night the clocks go forward is still one day')
})

test('today is the day on this machine’s calendar, whatever UTC says', () => {
  /* Eleven at night on the 3rd, local: still the 3rd. */
  assert.equal(isoOf(todayDay(new Date(2026, 11, 3, 23, 30))), '2026-12-03')
  assert.equal(isoOf(todayDay(new Date(2026, 11, 4, 0, 5))), '2026-12-04')
})

test('weekdays and weekends', () => {
  assert.equal(weekdayOf(dayOf('2026-12-01')), 2, '1 December 2026 is a Tuesday')
  assert.equal(weekdayOf(dayOf('2026-11-30')), 1)
  assert.equal(weekdayOf(dayOf('2026-12-06')), 7)
  assert.equal(isWeekend(dayOf('2026-12-05')), true)
  assert.equal(isWeekend(dayOf('2026-12-06')), true)
  assert.equal(isWeekend(dayOf('2026-12-07')), false)
  assert.equal(weekdayOf(dayOf('1969-12-29')), 1, 'before the first day too')
})

test('the Mondays and the months a range holds', () => {
  assert.deepEqual(mondays(dayOf('2026-12-01'), dayOf('2026-12-21')).map(isoOf), ['2026-12-07', '2026-12-14', '2026-12-21'])
  assert.deepEqual(mondays(dayOf('2026-11-30'), dayOf('2026-12-06')).map(isoOf), ['2026-11-30'])
  assert.deepEqual(monthStarts(dayOf('2026-11-15'), dayOf('2027-02-01')).map(isoOf), [
    '2026-11-01',
    '2026-12-01',
    '2027-01-01',
    '2027-02-01',
  ])
  assert.equal(dateOf(dayOf('2028-02-29')), 29)
})

test('only the days that show and a screen either side are drawn, inside the reach', () => {
  const px = DAY_PX.weeks
  const origin = 1000
  /* A window 640 wide at 3200 in: 100 days in, 20 wide. */
  assert.deepEqual(daysDrawn(origin, 3200, 640, px), { from: origin + 80, to: origin + 140 })
  /* At the very start nothing before the scale. */
  assert.equal(daysDrawn(origin, 0, 640, px).from, origin)
  /* And nothing past its end. */
  assert.equal(daysDrawn(origin, 2 * REACH * px, 640, px).to, origin + 2 * REACH)
  assert.equal(DAY_PX.months, 8)
})

test('a task is a bar, a diamond, a day, or nothing', () => {
  assert.deepEqual(markOf({ starts_on: '2026-12-03', due_on: '2026-12-09' }), {
    kind: 'bar',
    from: dayOf('2026-12-03'),
    to: dayOf('2026-12-09'),
  })
  assert.deepEqual(markOf({ starts_on: null, due_on: '2026-12-09' }), { kind: 'diamond', on: dayOf('2026-12-09') })
  assert.deepEqual(markOf({ starts_on: '2026-12-03', due_on: null }), { kind: 'bar', from: dayOf('2026-12-03'), to: dayOf('2026-12-03') })
  assert.equal(markOf({ starts_on: null, due_on: null }), null)
})

test('dragging: the body moves both, an end moves alone and never past the other', () => {
  const bar = markOf({ starts_on: '2026-12-03', due_on: '2026-12-09' })!
  assert.deepEqual(datesFor({ starts_on: '2026-12-03', due_on: '2026-12-09' }, moved(bar, 'body', 2)), {
    starts_on: '2026-12-05',
    due_on: '2026-12-11',
  })
  assert.deepEqual(datesFor({ starts_on: '2026-12-03', due_on: '2026-12-09' }, moved(bar, 'end', 3)), {
    starts_on: '2026-12-03',
    due_on: '2026-12-12',
  })
  /* Shortened to one day, it is that day, due: a diamond, with no start. */
  assert.deepEqual(datesFor({ starts_on: '2026-12-03', due_on: '2026-12-09' }, moved(bar, 'end', -10)), {
    starts_on: null,
    due_on: '2026-12-03',
  })
  assert.deepEqual(datesFor({ starts_on: '2026-12-03', due_on: '2026-12-09' }, moved(bar, 'start', 9)), {
    starts_on: null,
    due_on: '2026-12-09',
  })
  assert.deepEqual(markOf({ starts_on: '2026-12-09', due_on: '2026-12-09' }), { kind: 'diamond', on: dayOf('2026-12-09') })
  const diamond = markOf({ starts_on: null, due_on: '2026-12-09' })!
  /* A diamond's ends, opened under the pointer, stretch it into a span from its day. */
  assert.deepEqual(datesFor({ starts_on: null, due_on: '2026-12-09' }, moved(diamond, 'end', 2)), {
    starts_on: '2026-12-09',
    due_on: '2026-12-11',
  })
  assert.deepEqual(datesFor({ starts_on: null, due_on: '2026-12-09' }, moved(diamond, 'start', -3)), {
    starts_on: '2026-12-06',
    due_on: '2026-12-09',
  })
  assert.deepEqual(moved(diamond, 'end', -2), diamond)
  assert.deepEqual(datesFor({ starts_on: null, due_on: '2026-12-09' }, moved(diamond, 'diamond', -1)), {
    starts_on: null,
    due_on: '2026-12-08',
  })
  /* A start alone stays a start alone when carried, and gets a due date when stretched. */
  const day = markOf({ starts_on: '2026-12-03', due_on: null })!
  assert.deepEqual(datesFor({ starts_on: '2026-12-03', due_on: null }, moved(day, 'body', 1)), { starts_on: '2026-12-04', due_on: null })
  assert.deepEqual(datesFor({ starts_on: '2026-12-03', due_on: null }, moved(day, 'end', 2)), {
    starts_on: '2026-12-03',
    due_on: '2026-12-05',
  })
})

test('late is due before today and not finished', () => {
  const today = dayOf('2026-12-10')
  assert.equal(isLate('2026-12-09', today, false), true)
  assert.equal(isLate('2026-12-10', today, false), false, 'due today is not late yet')
  assert.equal(isLate('2026-12-09', today, true), false)
  assert.equal(isLate(null, today, false), false)
})

test('an arrow goes straight in when there is room, and round when there is not', () => {
  assert.equal(arrowPath(100, 16, 200, 48, 16), 'M100 16H108V48H200')
  assert.equal(arrowPath(100, 16, 90, 48, 16), 'M100 16H108V32H82V48H90')
  assert.equal(arrowPath(100, 48, 90, 16, 16), 'M100 48H108V32H82V16H90')
})

test('a drag stops at the scale’s reach: a body whole, an end or a diamond at the edge', () => {
  const bar = { kind: 'bar' as const, from: 10, to: 14 }
  assert.deepEqual(clampMark({ kind: 'bar', from: -3, to: 1 }, 'body', 0, 100), { kind: 'bar', from: 0, to: 4 })
  assert.deepEqual(clampMark({ kind: 'bar', from: 98, to: 103 }, 'body', 0, 100), { kind: 'bar', from: 95, to: 100 })
  assert.deepEqual(clampMark({ kind: 'bar', from: 10, to: 120 }, 'end', 0, 100), { kind: 'bar', from: 10, to: 100 })
  assert.deepEqual(clampMark({ kind: 'diamond', on: -5 }, 'diamond', 0, 100), { kind: 'diamond', on: 0 })
  assert.deepEqual(clampMark(bar, 'body', 0, 100), bar)
  assert.equal(REACH, 183, 'about six months either way')
})
