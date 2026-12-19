/**
 * The calendar's arithmetic.
 *
 * Days are the timeline's whole numbers (`timeline/scale.ts`): days since
 * 1 January 1970 on UTC dates, so no zone and no clock change moves a task
 * by one. Which days a month or a week shows, how the tasks of a week are
 * laid in lanes, how many of them a cell has room for, and where a
 * repeating task falls next. Nothing here knows about React or the page,
 * so it is tested on its own (`web/test/calendar-month.test.ts`).
 */
import { nextDue, type Repeat } from '@tracker/shared-schema'
import { dayOf, isoOf, markOf, monthStart, nextMonth, weekdayOf } from '../timeline/scale.js'

export type CalScale = 'month' | 'week'

/** A month is always six weeks, so the grid is one height from month to month. */
export const WEEKS = 6

/** The first day of the week a day is in, for a week that starts on the ISO day `starts`. */
export function weekStartOf(day: number, starts: number): number {
  return day - ((weekdayOf(day) - starts + 7) % 7)
}

/**
 * The days a calendar shows around a day: for a month, six weeks from the
 * week its first day is in; for a week, that week. `weeks` are the first
 * day of each row.
 */
export function gridOf(anchor: number, scale: CalScale, starts: number): { from: number; to: number; weeks: number[] } {
  const first = weekStartOf(scale === 'month' ? monthStart(anchor) : anchor, starts)
  const n = scale === 'month' ? WEEKS : 1
  const weeks = Array.from({ length: n }, (_, i) => first + 7 * i)
  return { from: first, to: first + 7 * n - 1, weeks }
}

/** A month or a week on, or back: the first of the month, or the day a week away. */
export function stepped(anchor: number, scale: CalScale, by: number): number {
  if (scale === 'week') return anchor + 7 * by
  let d = monthStart(anchor)
  if (by > 0) for (let i = 0; i < by; i++) d = nextMonth(d)
  else for (let i = 0; i < -by; i++) d = monthStart(d - 1)
  return d
}

/** The days a task is on: its start to its due date; a date at one end only is that day. */
export function spanOf(t: {
  starts_on?: string | null | undefined
  due_on?: string | null | undefined
}): { from: number; to: number } | null {
  const m = markOf(t)
  if (!m) return null
  return m.kind === 'bar' ? { from: m.from, to: m.to } : { from: m.on, to: m.on }
}

/** What is laid out: a task's days, or a repeat's, which is drawn and never counted. */
export type Item = { id: string; from: number; to: number; ghost?: boolean }

/** An item in one week's row: its columns, its lane, and whether it goes on past either edge. */
export type Placed = { id: string; col0: number; col1: number; lane: number; cutStart: boolean; cutEnd: boolean; ghost: boolean }

/**
 * One week laid out: every item on one of its seven days, in the order of
 * its first day — the longer first on the same day, a repeat after a task
 * — each in the first lane free across the days it is on in this week.
 */
export function laneWeek(items: readonly Item[], week: number): Placed[] {
  const end = week + 6
  const here = items
    .map((it, i) => ({ it, i }))
    .filter(({ it }) => it.from <= end && it.to >= week)
    .sort(
      (a, b) =>
        a.it.from - b.it.from || b.it.to - b.it.from - (a.it.to - a.it.from) || Number(!!a.it.ghost) - Number(!!b.it.ghost) || a.i - b.i,
    )
  const lanes: boolean[][] = []
  const out: Placed[] = []
  for (const { it } of here) {
    const col0 = Math.max(0, it.from - week)
    const col1 = Math.min(6, it.to - week)
    let lane = 0
    for (; ; lane++) {
      const row = (lanes[lane] ??= Array(7).fill(false) as boolean[])
      let free = true
      for (let c = col0; c <= col1; c++) if (row[c]) free = false
      if (free) {
        for (let c = col0; c <= col1; c++) row[c] = true
        break
      }
    }
    out.push({ id: it.id, col0, col1, lane, cutStart: it.from < week, cutEnd: it.to > end, ghost: !!it.ghost })
  }
  return out
}

/**
 * What a week's cells have room for, when each holds `cap` lanes: which
 * items are drawn, and how many of each day's tasks are not — said as
 * *+N more* in the last lane of that day. An item is drawn when it is in
 * a lane before the last, or in the last on days that need no *+N more*.
 * A repeat is never counted: it is not a task yet.
 */
export function fit(placed: readonly Placed[], cap: number): { drawn: Set<string>; more: number[] } {
  const drawn = new Set<string>()
  const top = Math.max(1, Math.floor(cap))
  for (const p of placed) if (p.lane < top) drawn.add(p.id)
  const more = Array(7).fill(0) as number[]
  for (let again = true; again; ) {
    again = false
    for (let c = 0; c < 7; c++) more[c] = 0
    for (const p of placed) {
      if (drawn.has(p.id) || p.ghost) continue
      for (let c = p.col0; c <= p.col1; c++) more[c]! += 1
    }
    /* The last lane on a day with something not drawn is where *+N more*
       goes: whatever stood there is not drawn either, and is counted. */
    for (const p of placed) {
      if (p.lane !== top - 1 || !drawn.has(p.id)) continue
      let crowded = false
      for (let c = p.col0; c <= p.col1; c++) if (more[c]! > 0) crowded = true
      if (crowded) {
        drawn.delete(p.id)
        again = true
      }
    }
  }
  /* A repeat that would stand under *+N more*, or past the cell, is not drawn. */
  for (const p of placed) {
    if (!p.ghost || !drawn.has(p.id)) continue
    for (let c = p.col0; c <= p.col1; c++) if (more[c]! > 0 && p.lane >= top - 1) drawn.delete(p.id)
  }
  return { drawn, more }
}

/**
 * Where an open repeating task falls next: its one next due day, drawn as
 * that day alone, the server's own `nextDue`.
 * Never before today, as the server never makes one already late. A rule
 * that counts from the day it is done has no day yet, and none is drawn;
 * nor for a finished task, whose next is already a task.
 *
 * It was every repeat on the screen, each as long as the task: a task
 * repeating every weekday over six days laid a faint copy of itself on
 * every cell of the month, over the real work (the author's find). One,
 * on its day, says the same thing and takes one slot.
 */
export function repeatsOf(
  t: {
    id: string
    due_on?: string | null | undefined
    starts_on?: string | null | undefined
    completed_at?: string | null | undefined
    repeat?: Repeat | null | undefined
  },
  from: number,
  to: number,
  today: number,
): Item[] {
  const rule = t.repeat
  if (!rule || rule.from === 'done' || t.completed_at || !t.due_on) return []
  const due = dayOf(t.due_on)
  const on = dayOf(nextDue(rule, t.due_on, isoOf(Math.max(today, due + 1))))
  if (on < from || on > to) return []
  return [{ id: `${t.id}~${isoOf(on)}`, from: on, to: on, ghost: true }]
}

/**
 * The month a scrolled run of weeks names, from the first day in view and
 * how many weeks show: the one with the most of their days — on a tie, the
 * later, which is the one coming into view as the weeks go by.
 */
export function monthNamed(first: number, weeks: number): number {
  const days = new Map<number, number>()
  for (let d = first; d < first + 7 * weeks; d++) {
    const m = monthStart(d)
    days.set(m, (days.get(m) ?? 0) + 1)
  }
  let best = monthStart(first)
  let most = -1
  for (const [m, n] of days)
    if (n > most || (n === most && m > best)) {
      best = m
      most = n
    }
  return best
}

/** Whether a day is one the grid shows. */
export function inGrid(day: number, grid: { from: number; to: number }): boolean {
  return day >= grid.from && day <= grid.to
}

/**
 * The day under a point of the grid, from where its weeks' rows are drawn:
 * the row the point is in, and the seventh of it — or null off every row.
 * One week's last column and the next week's first are a day apart, not a
 * row apart, so a drag down to the next row's first day is the next day.
 */
export function dayAtPoint(
  x: number,
  y: number,
  rows: readonly { top: number; bottom: number; left: number; width: number }[],
  weeks: readonly number[],
): number | null {
  for (let i = 0; i < rows.length && i < weeks.length; i++) {
    const r = rows[i]!
    if (y < r.top || y >= r.bottom || x < r.left || x >= r.left + r.width) continue
    const col = Math.min(6, Math.max(0, Math.floor(((x - r.left) / r.width) * 7)))
    return weeks[i]! + col
  }
  return null
}

/** Which part of a task is carried: the whole of it, its start, or its end. */
export type CalGrip = 'body' | 'start' | 'end'

/**
 * A task's days with one end taken to the day under the pointer, as the
 * timeline's ends are: the end never before the start, the start never
 * after the end. A deadline's ends stretch it out from its own day.
 */
export function resized(span: { from: number; to: number }, grip: 'start' | 'end', day: number): { from: number; to: number } {
  if (grip === 'end') return { from: span.from, to: Math.max(day, span.from) }
  return { from: Math.min(day, span.to), to: span.to }
}
