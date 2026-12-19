import { EVENT_EARLIEST, EVENT_LATEST, addDays, daysBetween, occurrencesOf, shortestGap, type Repeat } from './repeat.js'

/**
 * An event's times.
 *
 * Here rather than in the server because two sides read them: the server
 * works out a repeating event's occurrences in the days asked for, and the
 * web turns the window's day and time, in the event's own zone, into the
 * moment it sends. No library: the platform's `Intl` knows the zones, and a
 * wall clock in a zone becomes an instant by asking what the zone's clock
 * reads at a guess and correcting by the difference — twice, for the hour a
 * clock changes.
 */

/** The longest an event may last, in days, its first and last included. */
export const EVENT_DAYS_MOST = 366

/**
 * How long before the start an event reminds its people, in minutes.
 * None is null.
 * An all-day event has no start to count back from: 0 is nine in the
 * morning of its day, 1440 nine in the morning before, in each person's
 * own zone.
 */
export const EVENT_REMINDERS = [0, 5, 10, 30, 60, 1440] as const
export const ALL_DAY_REMINDERS = [0, 1440] as const
/** Ten minutes before; an all-day event's own morning. */
export const reminderDefault = (allDay: boolean): number => (allDay ? 0 : 10)
/** The hour an all-day event's reminder is said, on the person's clock — a task's *Due tomorrow*'s. */
export const REMINDER_MORNING = '09:00'

/**
 * The choice as its kind reads it: an all-day event's anything under a day
 * is its morning. A row kept before the choice was is the default, ten.
 */
export function reminderOf(allDay: boolean, minutes: number | null | undefined): number | null {
  if (minutes === null) return null
  if (minutes === undefined) return reminderDefault(allDay)
  if (allDay) return minutes >= 1440 ? 1440 : 0
  return (EVENT_REMINDERS as readonly number[]).includes(minutes) ? minutes : reminderDefault(false)
}

/** Whether this is a choice an event of this kind may be given. */
export function reminderOk(allDay: boolean, minutes: unknown): minutes is number | null {
  if (minutes === null) return true
  return ((allDay ? ALL_DAY_REMINDERS : EVENT_REMINDERS) as readonly unknown[]).includes(minutes)
}

/* `EVENT_EARLIEST` and `EVENT_LATEST`, the days an event may be on, are
   `repeat.ts`'s, which bounds its walks by them. */

/**
 * The most times one event is drawn in the days asked for — two months of a
 * daily one. The rest are left out: a read is never a walk of every day
 * somebody can make an event repeat on.
 */
export const OCCURRENCES_MOST = 62

/**
 * A zone's own name, as the platform spells it — `Europe/Paris` for
 * `europe/PARIS` — or null for a zone it does not know. What is stored is
 * this, so an event's zone is one spelling whoever typed it.
 */
export function canonicalZone(zone: unknown): string | null {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return null
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(zone)) return null
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone
  } catch {
    return null
  }
}

/** Whether this is a zone the platform knows by its IANA name. */
export function isZone(zone: unknown): zone is string {
  return canonicalZone(zone) !== null
}

/*
 * A clock for each zone read, kept: making one is most of what reading a
 * time costs. Keyed by the zone's own name and never by the spelling it
 * came in — the security review of 2 December 2026 grew a server by 658 MB
 * with twenty thousand casings of one zone — and the fewest used go past
 * `READERS_MOST`.
 */
const READERS_MOST = 256
const readers = new Map<string, Intl.DateTimeFormat>()
function reader(zone: string): Intl.DateTimeFormat {
  let f = readers.get(zone)
  let key = zone
  if (!f) {
    key = canonicalZone(zone) ?? zone
    f = readers.get(key)
  }
  if (f) {
    /* Used: last to go. */
    readers.delete(key)
    readers.set(key, f)
    return f
  }
  f = new Intl.DateTimeFormat('en-US', {
    timeZone: key,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  readers.set(key, f)
  if (readers.size > READERS_MOST) readers.delete(readers.keys().next().value!)
  return f
}

/** How many clocks are kept, and for which zones — for the test that holds them to it. */
export const readersKept = (): string[] => [...readers.keys()]

/** What a clock in this zone reads at this moment: its day and its time, `HH:MM`. */
export function wallClock(at: Date | string, zone: string): { day: string; time: string } {
  const p = Object.fromEntries(
    reader(zone)
      .formatToParts(typeof at === 'string' ? new Date(at) : at)
      .map((x) => [x.type, x.value]),
  )
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}` }
}

/** The moment this zone's clock reads `day` at `time`. */
export function momentAt(day: string, time: string, zone: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const wall = Date.UTC(y!, m! - 1, d!, h!, mi!)
  const ahead = (t: number) => {
    const c = wallClock(new Date(t), zone)
    const [cy, cm, cd] = c.day.split('-').map(Number)
    const [ch, cmi] = c.time.split(':').map(Number)
    return Date.UTC(cy!, cm! - 1, cd!, ch!, cmi!) - t
  }
  let t = wall - ahead(wall)
  t = wall - ahead(t)
  return new Date(t)
}

/**
 * Whether a link is one an event may carry: an absolute `http` or `https`
 * address with a host, no name or password in it, at most 2 000 characters.
 * A `javascript:` or `data:` address pressed from the window would run in
 * the page; a name and password in one is how a link pretends to be another.
 */
export function eventLinkOk(link: unknown): link is string {
  if (typeof link !== 'string' || link.length === 0 || link.length > 2000) return false
  if (/\s/.test(link)) return false
  let u: URL
  try {
    u = new URL(link)
  } catch {
    return false
  }
  return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.length > 0 && !u.username && !u.password
}

/**
 * A link's host, as the platform spells it — `xn--pple-43d.com` for one
 * written in look-alike letters — which is what a window draws of an
 * event's link, the whole address being the link's own. The security
 * review of 2 December 2026: the address drawn whole let a homograph pass
 * for the real host.
 */
export function linkHost(link: string): string {
  try {
    return new URL(link).hostname || link
  } catch {
    return link
  }
}

/** What an event's times are, as a row and the answers carry them. */
export type EventTimes = {
  all_day: boolean
  starts_at?: string | null | undefined
  ends_at?: string | null | undefined
  starts_on?: string | null | undefined
  ends_on?: string | null | undefined
  time_zone: string
  repeat?: Repeat | null | undefined
}

/** One time an event happens: its moments, or its days for an all-day one. */
export type Occurrence = {
  starts_at: string | null
  ends_at: string | null
  starts_on: string | null
  ends_on: string | null
}

/** Its first and last day in its own zone, and the times on its clock. */
export function daysOfEvent(e: EventTimes): { first: string; last: string; from?: string; until?: string } | null {
  if (e.all_day) {
    if (!e.starts_on || !e.ends_on) return null
    return { first: e.starts_on, last: e.ends_on }
  }
  if (!e.starts_at || !e.ends_at) return null
  const a = wallClock(e.starts_at, e.time_zone)
  const b = wallClock(e.ends_at, e.time_zone)
  return { first: a.day, last: b.day < a.day ? a.day : b.day, from: a.time, until: b.time }
}

/**
 * Whether one time a repeating event happens ends before the next begins:
 * a timed one shorter than the fewest days between two of its times
 * (`shortestGap`), an all-day one on fewer days than that — a daily all-day event is one day. As Google
 * Calendar refuses; the security review of 2 December 2026 found a daily
 * event a year long, four hundred times over in every read.
 */
export function repeatFits(e: EventTimes, rule: Repeat): boolean {
  const days = daysOfEvent(e)
  if (!days) return false
  /* The fewest days between two of its times, not the rule's whole period:
     a week of seven named days is a day apart, and a first day the rule
     does not name may be a day before its next (the second review). */
  const period = shortestGap(rule, days.first)
  if (e.all_day) return Boolean(e.starts_on && e.ends_on) && daysBetween(e.starts_on!, e.ends_on!) < period
  if (!e.starts_at || !e.ends_at) return false
  return Date.parse(e.ends_at) - Date.parse(e.starts_at) < period * 86_400_000
}

/** Whether an event's days lie between `EVENT_EARLIEST` and `EVENT_LATEST`. */
export function eventYearsOk(e: EventTimes): boolean {
  const days = daysOfEvent(e)
  return Boolean(days) && days!.first >= EVENT_EARLIEST && days!.last <= EVENT_LATEST
}

/** How far from today an event's days may be set, either way — fifty years
    in all, a decision of 2 December 2026. */
export const EVENT_YEARS_AROUND = 25

/** Whether an event's days lie within `EVENT_YEARS_AROUND` years of `today`
    (an ISO day), both ways. */
export function eventNearToday(e: EventTimes, today: string): boolean {
  const days = daysOfEvent(e)
  if (!days) return false
  const y = Number(today.slice(0, 4))
  const rest = today.slice(4)
  const pad = (n: number) => String(n).padStart(4, '0')
  return days.first >= `${pad(y - EVENT_YEARS_AROUND)}${rest}` && days.last <= `${pad(y + EVENT_YEARS_AROUND)}${rest}`
}

/**
 * The times it happens that touch `from` … `to`, both included, in order — a
 * timed one's days read in its own zone, a day either side, since whoever
 * reads it may be a day ahead or behind. One without a repeat is itself, if
 * it touches them. Each repeat keeps the wall-clock times and the length.
 * At most `most` of them, the first ones (`OCCURRENCES_MOST`).
 */
export function occurrencesIn(e: EventTimes, from: string, to: string, most = OCCURRENCES_MOST): Occurrence[] {
  const days = daysOfEvent(e)
  if (!days) return []
  const pad = e.all_day ? 0 : 1
  const lo = addDays(from, -pad)
  const hi = addDays(to, pad)
  const length = daysBetween(days.first, days.last)
  const starts = e.repeat ? occurrencesOf(e.repeat, days.first, addDays(lo, -length), hi, most) : [days.first]
  const out: Occurrence[] = []
  for (const d of starts) {
    if (out.length >= most) break
    const end = addDays(d, length)
    if (end < lo || d > hi) continue
    if (e.all_day) {
      out.push({ starts_at: null, ends_at: null, starts_on: d, ends_on: end })
      continue
    }
    if (!e.repeat) {
      out.push({ starts_at: e.starts_at ?? null, ends_at: e.ends_at ?? null, starts_on: null, ends_on: null })
      continue
    }
    const a = momentAt(d, days.from!, e.time_zone)
    const b = momentAt(end, days.until!, e.time_zone)
    out.push({
      starts_at: a.toISOString(),
      ends_at: (b < a ? a : b).toISOString(),
      starts_on: null,
      ends_on: null,
    })
  }
  return out
}
