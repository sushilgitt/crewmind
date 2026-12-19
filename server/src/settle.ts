import { asWorker, withActor } from './db.js'
import { contextOf } from './auth/context.js'
import { notify, type Kind } from './notify.js'
import { publish } from './realtime.js'

/**
 * The wakes a person's giving held while the task was still being written,
 * let go when it has been quiet.
 * The worker's, every few seconds.
 *
 * Each is woken as the person who gave it, through `notify`, the one path
 * every assignment takes, so whom the agent takes work from, the plan and
 * every cap are asked again now rather than trusted from a minute ago. An
 * agent taken off the task, a task finished or deleted, or a giver no
 * longer in the workspace or able to read it wakes nobody; a Stop pressed
 * meanwhile took the wait away already (migration 401), and so does the
 * same agent woken on the task at once by anything else (migration 410).
 *
 * One tried five times is not let go in silence: the worker's log says so,
 * with the task, the agent and who gave it (`agent_wakes_given_up`).
 */

type Due = {
  agent_id: string
  task_id: string
  workspace_id: string
  by_id: string
  reason: 'assigned' | 'mentioned'
  what: string | null
  kind: string | null
  created_at: Date
}

/** For the tests: a wake that fails as a database not answering would. Never set by the product. */
export const SETTLE_FAULTS: { wake: ((taskId: string) => boolean) | null } = { wake: null }

export async function releaseSettled(limit = 50): Promise<number> {
  const gone = await asWorker(
    (tx) =>
      tx<{ agent_id: string; task_id: string; workspace_id: string; by_id: string; tries: number }[]>`
      select * from agent_wakes_given_up(${limit})`,
  )
  for (const g of gone) {
    console.error(
      `worker: gave up waking agent ${g.agent_id} on task ${g.task_id} (workspace ${g.workspace_id}), given by ${g.by_id}, after ${g.tries} tries`,
    )
  }
  const due = await asWorker((tx) => tx<Due[]>`select * from agent_wakes_due(${limit})`)
  let woke = 0
  for (const d of due) {
    try {
      if (SETTLE_FAULTS.wake?.(d.task_id)) throw new Error('a fault the tests made')
      const ctx = await contextOf(d.by_id, d.workspace_id)
      if (!ctx) {
        await asWorker((tx) => tx`select agent_wake_drop(${d.workspace_id}, ${d.agent_id}, ${d.task_id})`)
        continue
      }
      const project = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
        /* Still this giver's to let go: gone when the agent was woken at
           once meanwhile, or given again by somebody else, whose it is now. */
        const [held] = await tx<{ ok: boolean }[]>`select agent_wake_let_go(${d.agent_id}, ${d.task_id}) as ok`
        if (!held?.ok) return null
        /* As the giver, under their policies: a task they no longer read
           is one they no longer give anybody. */
        const [t] = await tx<{ project_id: string; assignee_ids: string[]; completed_at: Date | null }[]>`
          select project_id, assignee_ids, completed_at from task where id = ${d.task_id} and deleted_at is null`
        if (!t) return null
        if (t.completed_at === null && (d.reason === 'mentioned' || t.assignee_ids.includes(d.agent_id))) {
          await notify(tx, ctx, {
            objectType: 'task',
            objectId: d.task_id,
            watchers: false,
            ...(d.reason === 'assigned' ? { assignees: [d.agent_id] } : { also: { ids: [d.agent_id], reason: 'mentioned' as const } }),
            ...(d.kind ? { kind: d.kind as Kind } : {}),
            ...(d.what ? { what: d.what, whatFor: { assigned: d.what, mentioned: d.what } } : {}),
          })
          woke++
        }
        return t.project_id
      })
      if (project) await publish(`project:${project}`, 'task.update', { object_type: 'task', object_id: d.task_id, actor_id: d.by_id })
    } catch (e) {
      /* Held a minute by `agent_wakes_due`, and tried again then. */
      console.error('worker: a held wake failed; it is tried again', d.task_id, e)
    }
  }
  return woke
}
