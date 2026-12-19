import { daysAfter, onCalendar } from './calendar.js'
import type { TimeSpan } from './route.js'

/**
 * Which days a project's time log is about.
 *
 * The presets are worked out here, on this device's calendar, the weeks
 * starting on the project's own day (ISO 1 Monday …
 * 7 Sunday). A custom stretch is the address's as it is. This month when
 * nothing is said.
 */
export function stretchOf(span: TimeSpan, today: string, weekStarts: number): { from: string; to: string } {
  if (span.from && span.to) return { from: span.from, to: span.to }
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  const day = new Date(y, m - 1, d)
  if (span.range === 'this-week' || span.range === 'last-week') {
    const iso = ((day.getDay() + 6) % 7) + 1
    const back = (iso - weekStarts + 7) % 7
    const first = daysAfter(today, -back - (span.range === 'last-week' ? 7 : 0))
    return { from: first, to: daysAfter(first, 6) }
  }
  const month = span.range === 'last-month' ? m - 2 : m - 1
  return { from: onCalendar(new Date(y, month, 1)), to: onCalendar(new Date(y, month + 1, 0)) }
}

/** The first page's question, the same words each time so its last answer is found again. */
export function timeLogPath(projectId: string, stretch: { from: string; to: string }, who?: string): string {
  return `/time/entries?project=${projectId}&from=${stretch.from}&to=${stretch.to}${who ? `&who=${who}` : ''}`
}

/** Which preset the address says, Custom for a stretch of its own. */
export function rangeOf(span: TimeSpan): string {
  return span.from && span.to ? 'custom' : (span.range ?? 'this-month')
}
