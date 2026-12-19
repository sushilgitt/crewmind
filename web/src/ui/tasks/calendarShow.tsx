import { CALENDAR as W } from '../../words/calendar.js'
import { Toggle } from '../kit.jsx'
import type { CalShow } from './calendarBar.jsx'

/**
 * What the calendar draws, as two switches — Tasks and Events — in place of
 * Both · Tasks · Events: the author's ask, since "both" is the two switches
 * on and needs no word of its own. One is always on: turning off the last
 * one turns the other on, as a calendar with nothing on it is not a view.
 */
export function ShowSwitches({
  value,
  onPick,
  wide = false,
}: {
  value: CalShow
  onPick: (to: CalShow) => void
  /** Sharing the width, two to a row, as the panel's other switches do. */
  wide?: boolean
}) {
  const tasks = value !== 'events'
  const events = value !== 'tasks'
  return (
    <>
      <Toggle testId="calendar-show-tasks" on={tasks} wide={wide} onChange={(on) => onPick(on ? 'both' : 'events')}>
        {W.showTasks}
      </Toggle>
      <Toggle testId="calendar-show-events" on={events} wide={wide} onChange={(on) => onPick(on ? 'both' : 'tasks')}>
        {W.showEvents}
      </Toggle>
    </>
  )
}
