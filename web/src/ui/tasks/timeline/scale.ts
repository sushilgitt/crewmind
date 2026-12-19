/**
 * The timeline's arithmetic.
 *
 * A day is a whole number: days since 1 January 1970, counted on UTC dates
 * so that no zone and no clock change can move a bar by one. A task's dates
 * are days with no zone (`due_on`, `starts_on`), and this is the only place
 * that turns them into numbers and back. Nothing here knows about React or
 * the page, so it is tested on its own (`web/test/timeline-scale.test.ts`).
 */

export type Scale = 'weeks' | 'months'

/** How wide a day is drawn, in pixels. */
export const DAY_PX: Record<Scale, number> = { weeks: 32, months: 8 }

/** How far either way of today the scale reaches, in days: about six
    months. Scrolling stops there; a task dated past it is drawn clipped at
    the edge, and a drag or a drawing stops at it. */
export const REACH = 183

const MS = 86_400_000

/** `2026-12-03` as a day number. */
export function dayOf(iso: string): number {
  const y = Number(iso.slice(0, 4))
  const m = Number(iso.slice(5, 7))
  const d = Number(iso.slice(8, 10))
  return Math.round(Date.UTC(y, m - 1, d) / MS)
}

/** A day number as `2026-12-03`. */
export function isoOf(day: number): string {
  return new Date(day * MS).toISOString().slice(0, 10)
}

/** Today where this machine is, as a day number: the calendar the person
    reads, not UTC's. */
export function todayDay(now: Date = new Date()): number {
  return Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / MS)
}

/** Monday 1 … Sunday 7. 1 January 1970 was a Thursday. */
export function weekdayOf(day: number): number {
  return ((((day + 3) % 7) + 7) % 7) + 1
}

/** Saturday and Sunday, which are shaded. */
export function isWeekend(day: number): boolean {
  return weekdayOf(day) >= 6
}

/** The day of the month, 1 … 31. */
export function dateOf(day: number): number {
  return new Date(day * MS).getUTCDate()
}

/** The first day of the month this day is in. */
export function monthStart(day: number): number {
  const d = new Date(day * MS)
  return Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / MS)
}

/** The first day of the next month. */
export function nextMonth(day: number): number {
  const d = new Date(day * MS)
  return Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / MS)
}

/**
 * The days to draw: what shows and a screen's width either side, inside
 * the scale's reach. `left` is how far the scale is scrolled, `width` how
 * wide the window onto it is, `origin` the first day of the scale.
 */
export function daysDrawn(origin: number, left: number, width: number, px: number): { from: number; to: number } {
  const first = Math.floor((left - width) / px)
  const last = Math.ceil((left + 2 * width) / px)
  return { from: origin + Math.max(0, first), to: origin + Math.min(2 * REACH, last) }
}

/** The first days of the weeks in a range — Mondays, or the ISO day the
    project's week starts on. */
export function mondays(from: number, to: number, starts = 1): number[] {
  const out: number[] = []
  let d = from + ((starts - weekdayOf(from) + 7) % 7)
  for (; d <= to; d += 7) out.push(d)
  return out
}

/** The first days of the months in a range, the one the range starts in included. */
export function monthStarts(from: number, to: number): number[] {
  const out: number[] = []
  for (let d = monthStart(from); d <= to; d = nextMonth(d)) out.push(d)
  return out
}

/**
 * What a task is on the scale, from its two dates:
 *
 * - both — a bar from the start of its first day to the end of its last;
 * - a due date only — a diamond on that day, a deadline and not a span;
 * - a start only — a bar of one day;
 * - neither — not on the scale at all.
 */
export type Mark = { kind: 'bar'; from: number; to: number } | { kind: 'diamond'; on: number }

export function markOf(t: { starts_on?: string | null | undefined; due_on?: string | null | undefined }): Mark | null {
  if (t.starts_on && t.due_on) {
    const from = dayOf(t.starts_on)
    const to = dayOf(t.due_on)
    /* Starting and due on one day is that day's deadline: a diamond, as a
       task given the day by a click is — a call, after a span
       shortened to one day stayed a square. */
    if (from === to) return { kind: 'diamond', on: to }
    return { kind: 'bar', from: Math.min(from, to), to: Math.max(from, to) }
  }
  if (t.due_on) return { kind: 'diamond', on: dayOf(t.due_on) }
  if (t.starts_on) {
    const on = dayOf(t.starts_on)
    return { kind: 'bar', from: on, to: on }
  }
  return null
}

/** The day a mark ends on, and the day it starts on — where an arrow
    leaves and where it arrives. */
export const endOf = (m: Mark): number => (m.kind === 'bar' ? m.to : m.on)
export const startOf = (m: Mark): number => (m.kind === 'bar' ? m.from : m.on)

/**
 * Where a drag lands, in whole days: the body moves both ends by the same
 * number, an end moves alone and never past the other, a diamond moves its
 * day. `by` is the pointer's travel in days, already rounded.
 */
export type Grip = 'body' | 'start' | 'end' | 'diamond'

export function moved(m: Mark, grip: Grip, by: number): Mark {
  /* A diamond's ends, shown as a day's bar under the pointer, stretch it
     into a span: its day stays where the other end is. Not stretched, it
     stays a diamond. */
  if (m.kind === 'diamond' && grip === 'start') return by < 0 ? { kind: 'bar', from: m.on + by, to: m.on } : m
  if (m.kind === 'diamond' && grip === 'end') return by > 0 ? { kind: 'bar', from: m.on, to: m.on + by } : m
  if (m.kind === 'diamond') return { kind: 'diamond', on: m.on + by }
  if (grip === 'start') return { kind: 'bar', from: Math.min(m.from + by, m.to), to: m.to }
  if (grip === 'end') return { kind: 'bar', from: m.from, to: Math.max(m.to + by, m.from) }
  return { kind: 'bar', from: m.from + by, to: m.to + by }
}

/**
 * The dates a task is given for a mark where it was put, as the request
 * sends them: a start that was a start only stays a start only when it was
 * not stretched, and a diamond keeps no start.
 */
export function datesFor(
  was: { starts_on?: string | null | undefined; due_on?: string | null | undefined },
  m: Mark,
): { starts_on: string | null; due_on: string | null } {
  if (m.kind === 'diamond') return { starts_on: null, due_on: isoOf(m.on) }
  if (!was.due_on && m.from === m.to) return { starts_on: isoOf(m.from), due_on: null }
  /* A span shortened to one day is that day, due: a diamond, with no start. */
  if (m.from === m.to) return { starts_on: null, due_on: isoOf(m.to) }
  return { starts_on: isoOf(m.from), due_on: isoOf(m.to) }
}

/** Late: due before today and not finished. A start with no due date is
    never late — there is nothing it is late for. */
export function isLate(due: string | null | undefined, today: number, finished: boolean): boolean {
  return !finished && !!due && dayOf(due) < today
}

/**
 * A row's arrow from the end of the blocker to the start of the one that
 * waits — out of the right end, down, and into the left end. When the one
 * that waits starts too soon to go straight in, it goes round: out, down to
 * the gap between the rows, back, and down into the start.
 */
export function arrowPath(x1: number, y1: number, x2: number, y2: number, gap: number): string {
  const out = x1 + 8
  if (x2 - 8 >= out) return `M${x1} ${y1}H${out}V${y2}H${x2}`
  const mid = y2 > y1 ? y2 - gap : y2 + gap
  return `M${x1} ${y1}H${out}V${mid}H${x2 - 8}V${y2}H${x2}`
}

/**
 * A mark held inside the scale's reach, from `lo` to `hi`: a carried body
 * stops with its length whole, an end or a diamond stops at the edge.
 */
export function clampMark(m: Mark, grip: Grip, lo: number, hi: number): Mark {
  const held = (d: number) => Math.min(hi, Math.max(lo, d))
  if (m.kind === 'diamond') return { kind: 'diamond', on: held(m.on) }
  if (grip === 'body') {
    const shift = m.from < lo ? lo - m.from : m.to > hi ? hi - m.to : 0
    return { kind: 'bar', from: m.from + shift, to: m.to + shift }
  }
  return { kind: 'bar', from: held(m.from), to: held(m.to) }
}
