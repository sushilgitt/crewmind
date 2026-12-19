import type { Tx } from './db.js'

/*
 * One person on a task, unless its project says several.
 *
 * The three questions every path that writes `assignee_ids` asks, in one
 * place so they cannot drift apart: whether the project allows several,
 * whether a write that would leave several is refused, and what a path
 * that brings people in keeps. The trigger of migration 356 says the first
 * two again on the row.
 */

/** The refusal, said the same way by every route that gives it. */
export const oneAssignee = {
  error: {
    code: 'one_assignee',
    message: 'A task in this project can have one assignee. To add more, turn on Several people on a task in the project’s settings.',
  },
}

/** Whether this project's tasks may have several people on them. Read as
    the caller, who has already been let into the project. */
export async function severalAllowed(tx: Tx, projectId: string): Promise<boolean> {
  const [p] = await tx<{ several: boolean }[]>`
    select several_assignees as several from project where id = ${projectId}`
  return p?.several === true
}

/**
 * Whether a write giving the task `next` is refused: more than one person,
 * in a project that is off, and not only taking people off the ones it
 * has (`had`, null for a task being made). Asks the project only when the
 * answer depends on it.
 */
export async function refusesSeveral(
  tx: Tx,
  projectId: string,
  next: readonly string[] | undefined,
  had: readonly string[] | null,
): Promise<boolean> {
  if (!next || next.length < 2) return false
  if (had && next.every((x) => had.includes(x))) return false
  return !(await severalAllowed(tx, projectId))
}

/** What a path that brings people in keeps: all of them, or the first. */
export const keptOf = (ids: readonly string[], several: boolean): string[] => (several ? [...ids] : ids.slice(0, 1))
