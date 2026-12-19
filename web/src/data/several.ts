import { useSyncExternalStore } from 'react'

/**
 * Which projects let a task have several people on it.
 *
 * Read by the person picker on a task wherever it is drawn: off, a pick is
 * the answer and closes the menu. Kept here rather than handed down through
 * every screen that draws a face, because a row, a card, the task's own
 * screen and the new-task window each know the project by its id and
 * nothing else of it. Filled from every project list the app reads, and
 * moved at once when the switch in Settings is pressed.
 *
 * A project not in it — a board's page, a window opened before the list
 * arrived — reads as off, which is what the server holds for a new one;
 * a project that is on is told the moment the list lands.
 */
const on = new Map<string, boolean>()
const heard = new Set<() => void>()
let version = 0

function told() {
  version += 1
  for (const fn of heard) fn()
}

/** What the projects say, from a list the server answered. */
export function knowSeveral(projects: readonly { id: string; several_assignees?: boolean | undefined }[]): void {
  let moved = false
  for (const p of projects) {
    const now = p.several_assignees === true
    if (on.get(p.id) !== now) {
      on.set(p.id, now)
      moved = true
    }
  }
  if (moved) told()
}

/** One project's switch, moved by its own press before the server answers. */
export function setSeveral(projectId: string, now: boolean): void {
  if (on.get(projectId) === now) return
  on.set(projectId, now)
  told()
}

/** Whether this project's tasks may have several people; true when no
    project is named, which is the picker's own default. */
export function severalIn(projectId: string | null | undefined): boolean {
  if (projectId === undefined) return true
  return projectId !== null && on.get(projectId) === true
}

export function useSeveral(projectId: string | null | undefined): boolean {
  useSyncExternalStore(
    (fn) => {
      heard.add(fn)
      return () => heard.delete(fn)
    },
    () => version,
  )
  return severalIn(projectId)
}
