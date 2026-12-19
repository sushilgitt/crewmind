import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RepeatAt, RepeatAtInput, momentOf, nextRunAt, slotsOf, wallOf } from '../src/schedule.js'
import type { Repeat } from '../src/repeat.js'

/* The moments a task with a time runs at. */

const iso = (ms: number) => new Date(ms).toISOString()
const at = (s: string) => Date.parse(s)

test('the shape: a time, a zone, every 1–12 hours, a wait of 15 minutes to a week', () => {
  assert.ok(RepeatAt.safeParse({ time: '09:00', zone: 'Europe/Paris' }).success)
  assert.ok(RepeatAt.safeParse({ time: '23:59', zone: 'UTC', hours: 12, wait: 15 }).success)
  assert.ok(!RepeatAt.safeParse({ time: '24:00', zone: 'UTC' }).success)
  assert.ok(!RepeatAt.safeParse({ time: '9:00', zone: 'UTC' }).success)
  assert.ok(!RepeatAt.safeParse({ time: '09:00', zone: 'Mars/Olympus' }).success)
  assert.ok(!RepeatAt.safeParse({ time: '09:00', zone: 'UTC', hours: 5 }).success)
  assert.ok(!RepeatAt.safeParse({ time: '09:00', zone: 'UTC', wait: 10 }).success)
  assert.ok(!RepeatAt.safeParse({ time: '09:00', zone: 'UTC', cron: '* * * * *' }).success)
  assert.ok(!RepeatAt.safeParse({ time: '09:00' }).success, 'the stored one has its zone')
  assert.ok(RepeatAtInput.safeParse({ time: '09:00' }).success, 'a request may leave it to the sender')
})

test('the slots of a day: the time, and every so many hours after it until midnight', () => {
  assert.deepEqual(slotsOf({ time: '09:30' }), [570])
  assert.deepEqual(slotsOf({ time: '00:00', hours: 6 }), [0, 360, 720, 1080])
  assert.deepEqual(slotsOf({ time: '20:15', hours: 2 }), [1215, 1335])
})

test('a wall time in a zone, and back, on both sides of a change of clock', () => {
  // Paris went to summer time on 29 March 2026 at 02:00.
  assert.equal(iso(momentOf('2026-03-28', 9 * 60, 'Europe/Paris')), '2026-03-28T08:00:00.000Z')
  assert.equal(iso(momentOf('2026-03-30', 9 * 60, 'Europe/Paris')), '2026-03-30T07:00:00.000Z')
  // 02:30 that morning does not exist: moved on by the hour the clock skips, 03:30.
  assert.equal(iso(momentOf('2026-03-29', 150, 'Europe/Paris')), '2026-03-29T01:30:00.000Z')
  // 02:30 on 25 October happens twice: the first.
  assert.equal(iso(momentOf('2026-10-25', 150, 'Europe/Paris')), '2026-10-25T00:30:00.000Z')
  assert.deepEqual(wallOf(at('2026-12-04T23:30:00Z'), 'Europe/Paris'), { date: '2026-12-05', minutes: 30 })
})

const weekdays: Repeat = { every: 'week', weekdays: [1, 2, 3, 4, 5] }

test('every weekday at 09:00: today when it is still to come, the next weekday when it has gone', () => {
  const paris = { time: '09:00', zone: 'Europe/Paris' }
  // Friday 4 December 2026, 07:00 in Paris.
  assert.equal(iso(nextRunAt(weekdays, paris, at('2026-12-04T06:00:00Z'))), '2026-12-04T08:00:00.000Z')
  // Friday at 10:00 in Paris: Monday.
  assert.equal(iso(nextRunAt(weekdays, paris, at('2026-12-04T09:00:00Z'))), '2026-12-07T08:00:00.000Z')
  // Run on Friday, counted from it: Monday.
  assert.equal(iso(nextRunAt(weekdays, paris, at('2026-12-04T08:00:00Z'), '2026-12-04')), '2026-12-07T08:00:00.000Z')
  // On Saturday, with nothing run yet: Monday.
  assert.equal(iso(nextRunAt(weekdays, paris, at('2026-12-05T12:00:00Z'))), '2026-12-07T08:00:00.000Z')
})

test('every hour: the next whole hour, past midnight onto the next day', () => {
  const hourly = { time: '00:00', zone: 'UTC', hours: 1 }
  assert.equal(iso(nextRunAt({ every: 'day' }, hourly, at('2026-12-04T10:20:00Z'), '2026-12-04')), '2026-12-04T11:00:00.000Z')
  assert.equal(iso(nextRunAt({ every: 'day' }, hourly, at('2026-12-04T23:00:00Z'), '2026-12-04')), '2026-12-05T00:00:00.000Z')
})

test('the 1st of the month at 10:00, and Sunday at 22:00 in another zone', () => {
  const first: Repeat = { every: 'month', day: 1 }
  assert.equal(iso(nextRunAt(first, { time: '10:00', zone: 'UTC' }, at('2026-12-04T10:00:00Z'))), '2027-01-01T10:00:00.000Z')
  const sunday: Repeat = { every: 'week', weekdays: [7] }
  assert.equal(iso(nextRunAt(sunday, { time: '22:00', zone: 'Europe/Paris' }, at('2026-12-04T10:00:00Z'))), '2026-12-06T21:00:00.000Z')
})

test('missed days are walked past, not made up', () => {
  const daily = { time: '09:00', zone: 'UTC' }
  // Last run a week ago; it is now the 4th at noon.
  assert.equal(iso(nextRunAt({ every: 'day' }, daily, at('2026-12-04T12:00:00Z'), '2026-11-27')), '2026-12-05T09:00:00.000Z')
  // The same, and today's time still to come.
  assert.equal(iso(nextRunAt({ every: 'day' }, daily, at('2026-12-04T08:00:00Z'), '2026-11-27')), '2026-12-04T09:00:00.000Z')
})

test('every two weeks counts from the day it last ran', () => {
  const fortnight: Repeat = { every: 'week', interval: 2, weekdays: [1] }
  // Ran Monday 30 November: the next is 14 December, not 7.
  assert.equal(
    iso(nextRunAt(fortnight, { time: '09:00', zone: 'UTC' }, at('2026-11-30T09:00:00Z'), '2026-11-30')),
    '2026-12-14T09:00:00.000Z',
  )
})

test('the first run of every two weeks is the next of its days, and the interval counts from it', () => {
  const fortnight: Repeat = { every: 'week', interval: 2, weekdays: [1] }
  // Set on Friday 4 December: Monday 7, not Monday 14.
  assert.equal(iso(nextRunAt(fortnight, { time: '09:00', zone: 'UTC' }, at('2026-12-04T12:00:00Z'))), '2026-12-07T09:00:00.000Z')
  // Every 3 months on the 1st, set on 4 December: 1 January.
  assert.equal(
    iso(nextRunAt({ every: 'month', interval: 3, day: 1 }, { time: '10:00', zone: 'UTC' }, at('2026-12-04T12:00:00Z'))),
    '2027-01-01T10:00:00.000Z',
  )
})
