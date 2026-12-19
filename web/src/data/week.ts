import { useSyncExternalStore } from 'react'

/**
 * Each project's week: the ISO day it starts on
 * (1 Monday … 7 Sunday) and the ISO days that are its weekend.
 *
 * Read by the date picker and the timeline wherever they are drawn, which
 * know the project by its id and nothing else of it — the same reason the
 * several-assignees switch is kept the same way (`several.ts`). Filled from
 * every project list the app reads and moved at once by the switch in
 * Settings. A project not in it, or no project, is Monday and Saturday–
 * Sunday: what every calendar here drew before.
 */
export type Week = { starts: number; weekend: readonly number[] }

export const PLAIN_WEEK: Week = { starts: 1, weekend: [6, 7] }

const weeks = new Map<string, Week>()
const heard = new Set<() => void>()
let version = 0

function told() {
  version += 1
  for (const fn of heard) fn()
}

const same = (a: Week, b: Week) => a.starts === b.starts && a.weekend.join() === b.weekend.join()

/** What the projects say, from a list the server answered. */
export function knowWeeks(projects: readonly { id: string; week_starts?: number | undefined; weekend?: number[] | undefined }[]): void {
  let moved = false
  for (const p of projects) {
    const now: Week = { starts: p.week_starts ?? 1, weekend: p.weekend ?? [6, 7] }
    const was = weeks.get(p.id)
    if (!was || !same(was, now)) {
      weeks.set(p.id, now)
      moved = true
    }
  }
  if (moved) told()
}

/** One project's week, moved by its own press before the server answers. */
export function setWeek(projectId: string, now: Week): void {
  const was = weeks.get(projectId)
  if (was && same(was, now)) return
  weeks.set(projectId, now)
  told()
}

export function weekIn(projectId: string | null | undefined): Week {
  return (projectId && weeks.get(projectId)) || PLAIN_WEEK
}

export function useWeek(projectId: string | null | undefined): Week {
  useSyncExternalStore(
    (fn) => {
      heard.add(fn)
      return () => heard.delete(fn)
    },
    () => version,
  )
  return weekIn(projectId)
}

/** The seven ISO days in the order a week starts with: `[7, 1, …, 6]` for Sunday. */
export function weekOrder(starts: number): number[] {
  return Array.from({ length: 7 }, (_, i) => ((starts - 1 + i) % 7) + 1)
}

/** ISO day, Monday 1 … Sunday 7, of a local date. */
export function isoDayOf(d: Date): number {
  return ((d.getDay() + 6) % 7) + 1
}

/** How many blank days a month's grid starts with, for a month whose first
    day is this ISO day, in a week that starts on `starts`. */
export function leadOf(firstIso: number, starts: number): number {
  return (firstIso - starts + 7) % 7
}

/** Whether an ISO day is one of the weekend's. */
export function isWeekendIn(iso: number, week: Week): boolean {
  return week.weekend.includes(iso)
}
