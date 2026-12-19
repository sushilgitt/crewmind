import type { Tx } from './db.js'
import type { AuthContext } from './auth/context.js'
import { PASSES_MOST } from './notify.js'
import { severalAllowed } from './oneAssignee.js'

/**
 * A pipeline of lists.
 * A task moved into a list an agent takes is given to that
 * agent whoever is on it: the agent that moved it and the agents of the
 * project's other lists come off, people and an agent put on by hand stay.
 */

/** A task as the plan needs it: where it is and who is on it. */
type Placed = { project_id: string; list_id: string | null; assignee_ids: string[] }

/**
 * Who is on the task once it is given to `taker`, the agent of the list
 * `into`, and who comes off — or null when it is not given: the agent has
 * it already, the list it leaves names the same agent, or a project with
 * one person a task would be left with two. `taker` was asked whom it
 * takes work from and whether it is on the project (`listTaker`).
 */
export async function passPlan(
  tx: Tx,
  ctx: AuthContext,
  t: Placed,
  into: string,
  taker: string,
): Promise<{ next: string[]; off: string[] } | null> {
  if (t.assignee_ids.includes(taker)) return null
  const lists = await tx<{ id: string; agent_id: string }[]>`
    select id, agent_id from task_list
    where project_id = ${t.project_id} and deleted_at is null and agent_id is not null`
  if (t.list_id && lists.some((l) => l.id === t.list_id && l.agent_id === taker)) return null
  /* The agents of the other lists: on the task as a step, which it has left. */
  const steps = new Set(lists.filter((l) => l.id !== into).map((l) => l.agent_id))
  const off = t.assignee_ids.filter((x) => x !== taker && (steps.has(x) || (ctx.agent && x === ctx.actorId)))
  const next = [...t.assignee_ids.filter((x) => !off.includes(x)), taker]
  if (next.length > 1 && !(await severalAllowed(tx, t.project_id))) return null
  return { next, off }
}

/**
 * Whether agents have passed this task between lists as often as they may
 * since a person last handed it on — `task_passes`, migration 400. Asked of
 * an agent's move only: a person's move is the person's, and starts it again.
 */
export async function passesSpent(tx: Tx, taskId: string): Promise<boolean> {
  const [n] = await tx<{ n: number }[]>`select task_passes(${taskId}) as n`
  return (n?.n ?? 0) >= PASSES_MOST
}
