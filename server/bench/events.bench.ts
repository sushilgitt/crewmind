import { test } from 'node:test'
import assert from 'node:assert/strict'
import { occurrencesIn, type EventTimes } from '@tracker/shared-schema'
import { took } from './time.js'

/*
 * What a repeating event costs a read,
 * after the security review of 2 December 2026. Worked out on every read
 * of the calendar, of My Tasks and of `read_project`, and for every event
 * in every pass of the reminders: the cost is the days asked for, never
 * the event's age. A monthly event from the year 100 was 58 ms a read; one
 * from 1970 asked about in 2199, the furthest the rules allow, is a few
 * steps now. `pnpm bench`, on a quiet machine.
 */

const oldest = (repeat: EventTimes['repeat'], allDay = false): EventTimes =>
  allDay
    ? { all_day: true, starts_on: '1970-01-31', ends_on: '1970-01-31', time_zone: 'UTC', repeat }
    : { all_day: false, starts_at: '1970-01-31T09:00:00Z', ends_at: '1970-01-31T09:30:00Z', time_zone: 'Europe/Paris', repeat }

for (const [name, e] of [
  ['a monthly event', oldest({ every: 'month', day: 31 })],
  ['an all-day event on the last day of the month', oldest({ every: 'month', day: -1 }, true)],
  ['an event every other month', oldest({ every: 'month', interval: 2, day: 31 })],
  ['a yearly event on the 29th of February', oldest({ every: 'year', month: 2, day: 29 })],
  ['a daily event', oldest({ every: 'day' })],
  ['a weekly event on five days', oldest({ every: 'week', weekdays: [1, 2, 3, 4, 5] })],
  /* Its next week found by arithmetic, not seven hundred days walked (the second review). */
  ['an event every 99 weeks', oldest({ every: 'week', interval: 99, weekdays: [1] })],
] as const) {
  test(`${name} begun in 1970 is read in 2199 in a moment`, () => {
    /* A hundred reads of a hundred days. The most a read draws is 62 times
       (`OCCURRENCES_MOST`), each a few readings of its zone's clock: a
       daily one is the dearest, and still a few milliseconds. */
    const ms =
      took(() => {
        for (let i = 0; i < 100; i++) occurrencesIn(e, '2199-09-01', '2199-12-09')
      }, 3) / 100
    assert.ok(ms < 8, `${name}: ${ms.toFixed(2)} ms a read`)
  })
}
