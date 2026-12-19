import { withActor } from './db.js'
import { contextOf } from './auth/context.js'
import { CHAIN_MOST, LINES, notify, tellDeployFailed } from './notify.js'
import { agentsAmong } from './schedule.js'

/**
 * A deploy of a task's merged pull request failed.
 *
 * The people on the task — its assignees and its author — each told as
 * themselves (`tellDeployFailed`), and the agents it is given to woken, as
 * an assignment is, through `notify`: as the person who let the code in,
 * so whom the agent takes work from, its plan and every cap are asked as
 * for any wake. Never as GitHub: what GitHub causes wakes no agent by
 * itself (migration 259).
 *
 * And never at 0. The agent may have merged the pull request itself, and a
 * person's 0 would let it merge a fix, fail again and be woken again for
 * ever. The wake is a hop, counted from the highest count that reached the
 * agent since a person last handed it something (`agent_deploy_hop`, at
 * least 1): the third in a row is not made, and the people, told of the
 * failure already, are where it stops. And at most `DEPLOY_WAKES_PER_DAY`
 * of them an agent and a task in a day, however often a person restarts
 * the chain between.
 */
export const DEPLOY_WAKES_PER_DAY = 3

/** GitHub's name for where it went, only in plain characters; `production` otherwise. */
export function environmentOf(said: unknown): string {
  const s = typeof said === 'string' ? said.trim() : ''
  return s.length >= 1 && s.length <= 100 && /^[A-Za-z0-9 _./-]+$/.test(s) ? s : 'production'
}

export async function deployFailed(
  r: { workspace_id: string; linked_by: string },
  task: { id: string; author_id: string; assignee_ids: string[] },
  environment: string,
  mergedBy: string | null,
): Promise<{ told: string[]; woken: string[] }> {
  const on = [...new Set([...task.assignee_ids, task.author_id])]
  const agents = new Set(await withActor(r.linked_by, r.workspace_id, (tx) => agentsAmong(tx, on)))
  const told: string[] = []
  for (const person of on.filter((x) => !agents.has(x))) {
    const ok = await tellDeployFailed(r.workspace_id, person, task.id, environment).catch((e) => {
      console.error('github: a failed deploy could not be told', task.id, person, e instanceof Error ? e.message : e)
      return false
    })
    if (ok) told.push(person)
  }
  /* Only the agents the task is given to — its author being an agent is
     not a reason to wake it. */
  const given = task.assignee_ids.filter((x) => agents.has(x))
  const woken: string[] = []
  for (const agent of given) {
    const by = mergedBy ?? (await lastWokenBy(r, task.id, agent))
    if (!by) continue
    const ctx = await contextOf(by, r.workspace_id)
    if (!ctx) continue
    const ok = await withActor(by, r.workspace_id, async (tx) => {
      const [reads] = await tx<{ ok: boolean }[]>`select may_read(${by}, 'task'::object_kind, ${task.id}) as ok`
      if (!reads?.ok) return false
      const [stopped] = await tx`select 1 from agent_stop where object_id = ${task.id} and agent_id = ${agent}`
      if (stopped) return false
      const [hop] = await tx<{ chain: number; wakes: number }[]>`select * from agent_deploy_hop(${agent}, ${task.id})`
      if (!hop || hop.chain >= CHAIN_MOST || hop.wakes >= DEPLOY_WAKES_PER_DAY) return false
      await notify(tx, ctx, {
        objectType: 'task',
        objectId: task.id,
        assignees: [agent],
        watchers: false,
        kind: 'deploy_failed',
        hop: hop.chain,
        whatFor: { assigned: (l) => LINES(l).deployFailedAgent },
      })
      return true
    }).catch((e) => {
      console.error('github: an agent could not be woken for a failed deploy', task.id, agent, e instanceof Error ? e.message : e)
      return false
    })
    if (ok) woken.push(agent)
  }
  return { told, woken }
}

/*
 * The last person who woke this agent on this task — whose work the agent
 * was doing when it opened the pull request. A person, never an agent:
 * an agent's hand-off is counted by the chain, and a deploy is no hand-off
 * of its. Read as whoever linked the repository, under the runs' policy.
 */
async function lastWokenBy(r: { workspace_id: string; linked_by: string }, taskId: string, agentId: string): Promise<string | null> {
  const [row] = await withActor(
    r.linked_by,
    r.workspace_id,
    (tx) => tx<{ by_id: string }[]>`
      select ar.by_id from agent_run ar
      where ar.object_type = 'task' and ar.object_id = ${taskId} and ar.agent_id = ${agentId} and ar.by_id is not null
        and not exists (select 1 from agent g where g.actor_id = ar.by_id)
      order by ar.queued_at desc
      limit 1`,
  )
  return row?.by_id ?? null
}
