/**
 * A task's start and due date, kept in order.
 *
 * The start is never after the due date. A change that would leave it
 * after moves the other one to the same day: a due date moved earlier than
 * the start takes the start with it, a start moved later than the due date
 * takes the due date. Refusing was the other choice, and it refused a
 * person moving a due date in the list, where the start is not even shown.
 *
 * One function for the server and the screens, so the answer a screen draws
 * before the server has spoken is the answer the server gives.
 */
export type TaskDates = { starts_on: string | null; due_on: string | null }

/**
 * The two dates after a change: `was` is what the task has, `sent` what
 * was asked for — a key absent from it is left alone. When both are sent
 * and disagree, the due date holds and the start comes to it: the deadline
 * is the one somebody else is waiting on.
 */
export function datesInOrder(was: TaskDates, sent: Partial<TaskDates>): TaskDates {
  const starts = sent.starts_on !== undefined ? sent.starts_on : was.starts_on
  const due = sent.due_on !== undefined ? sent.due_on : was.due_on
  if (!starts || !due || starts <= due) return { starts_on: starts, due_on: due }
  /* Only the start moved: the due date follows it. */
  if (sent.starts_on !== undefined && sent.due_on === undefined) return { starts_on: starts, due_on: starts }
  /* The due date moved, or both did: the start comes to the due date. */
  return { starts_on: due, due_on: due }
}
