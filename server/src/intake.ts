import type { Tx } from './db.js'
import { allow, allowIn, type AuthContext } from './auth/context.js'
import type { WorkFrom } from '@tracker/shared-schema'

/**
 * Whom an agent takes work from, and
 * Chosen people in the agent settings spec.
 *
 * Every way of giving an agent something to do asks here before it writes:
 * an assignment, a list it takes, a copy, the next of a repeating task, a
 * mention or a reply that would wake it. The answer is `can('agent.give')`,
 * fed the agent's setting and what is true of the one giving: whether they
 * are its connector's own side, and whether they are on its list. The
 * database asks the same on the rows (`agent_takes_from`, migrations 341,
 * 342 and 348), so a path that forgets this is refused there.
 */

export type { WorkFrom }

/** An agent as the question needs it. */
export type Taker = { actor_id: string; takes_work_from: WorkFrom; created_by: string }

/**
 * What is true of the one asking, read once a request: who connected them,
 * when they are an agent that itself takes work only from them; which
 * agents have them on their list of chosen people; and, for such an agent,
 * which have its connector on theirs.
 */
export type Side = {
  /** Their connector, for an agent that takes work only from its connector. */
  connector: string | null
  /** The agents whose list holds the one asking, still in the workspace and on one of their projects. */
  picked: ReadonlySet<string>
  /** The agents whose list holds the asking agent's connector. */
  connectorPicked: ReadonlySet<string>
}

/** Nobody's side: a person on no list. */
export const NO_SIDE: Side = { connector: null, picked: new Set(), connectorPicked: new Set() }

/**
 * What is true of the one asking, for `mayGive`. An agent of the same
 * person that takes work from everyone on its projects is no part of their
 * side: anybody can give it a task saying "give Helper this", and through
 * it reach the agent that said Only me (the review of). Its being
 * on a list counts only under the same rule.
 */
export async function connectorOf(tx: Tx, ctx: AuthContext): Promise<Side> {
  let connector: string | null = null
  if (ctx.agent) {
    const [me] = await tx<{ created_by: string; takes_work_from: WorkFrom }[]>`
      select created_by, takes_work_from from agent where actor_id = ${ctx.actorId} and deleted_at is null`
    connector = me && me.takes_work_from === 'connector' ? me.created_by : null
  }
  const askers = connector ? [ctx.actorId, connector] : [ctx.actorId]
  const rows = await tx<{ agent_id: string; actor_id: string }[]>`
    select w.agent_id, w.actor_id from agent_work_giver w
    where w.workspace_id = ${ctx.workspaceId} and w.actor_id = any(${askers}::uuid[])
      and agent_picked(w.agent_id, w.workspace_id, w.actor_id)`
  const picked = new Set<string>()
  const connectorPicked = new Set<string>()
  for (const r of rows) (r.actor_id === ctx.actorId ? picked : connectorPicked).add(r.agent_id)
  return { connector, picked, connectorPicked }
}

/** Whether the one asking may give this agent work. `side` is `connectorOf`. */
export function mayGive(ctx: AuthContext, a: Taker, side: Side): boolean {
  const mine = side.connector
  return allow(ctx, 'agent.give', {
    takesWorkFrom: a.takes_work_from,
    itsConnectorsOwn: ctx.actorId === a.actor_id || ctx.actorId === a.created_by || (mine !== null && mine === a.created_by),
    onItsList: side.picked.has(a.actor_id),
    itsConnectorOnItsList: side.connectorPicked.has(a.actor_id),
  })
}

/**
 * Whether the one asking may stop this agent's work — `agent.stop`: asked as
 * `agent.give` is, and only of a person in a session of their own, never an
 * agent or a token. Whether they may write on the
 * thing is the caller's other question.
 */
export function mayStopAgent(
  ctx: AuthContext,
  a: Taker,
  side: Side,
  action: 'agent.stop' | 'agent.restart' | 'agent.pause' = 'agent.stop',
): boolean {
  const mine = side.connector
  return allow(ctx, action, {
    takesWorkFrom: a.takes_work_from,
    itsConnectorsOwn: ctx.actorId === a.actor_id || ctx.actorId === a.created_by || (mine !== null && mine === a.created_by),
    onItsList: side.picked.has(a.actor_id),
    itsConnectorOnItsList: side.connectorPicked.has(a.actor_id),
  })
}

/**
 * Which of these agents the reader may stop on a thing in this project (or
 * in no project, for a room outside every one): `agent.stop`, and who may
 * write there, as a mention would. An agent reached by runner is never
 * one — its runs carry their own `can_stop`. One read for all of them.
 */
export async function stoppableHere(tx: Tx, ctx: AuthContext, agentIds: string[], projectId: string | null): Promise<Set<string>> {
  const out = new Set<string>()
  if (agentIds.length === 0 || ctx.agent || ctx.viaMcp) return out
  if (projectId !== null && !allowIn(ctx, 'content.create', projectId)) return out
  const rows = await tx<(Taker & { reach: string })[]>`
    select actor_id, takes_work_from, created_by, reach from agent
    where actor_id = any(${agentIds}::uuid[]) and workspace_id = ${ctx.workspaceId} and deleted_at is null`
  if (rows.length === 0) return out
  const side = await connectorOf(tx, ctx)
  for (const a of rows) if (a.reach !== 'runner' && mayStopAgent(ctx, a, side)) out.add(a.actor_id)
  return out
}

/**
 * `takes_work_from` as the answers say it: Chosen people is said as Only me,
 * the narrower of the two values the apps' decoders know, and
 * `may_give_work` beside it is the reader's answer. Only `GET /api/agents`
 * says `chosen_people` with it.
 */
export const workFromSaid = (w: WorkFrom): 'connector' | 'project' => (w === 'project' ? 'project' : 'connector')

/**
 * For a Chosen-people agent in a list of people, `chosen_others`: how many
 * it takes work from besides its connector, counted as its refusal counts
 * them (`notTaking`), so a picker says *Takes work only from Yuri and 2
 * others* as the server would. A count, never who; absent for the other two.
 */
export const othersSaid = (w: WorkFrom, n: unknown): { chosen_others?: number } => (w === 'people' ? { chosen_others: Number(n ?? 0) } : {})

/** An agent that does not take work from the one asking, and whose it is. */
export type NotTaken = { agent_id: string; connector_name: string; others: number }

/**
 * The agents among these ids that will not take work from the one asking —
 * none for a person, or an agent that takes work from everyone on its
 * projects.
 */
export async function notTaking(tx: Tx, ctx: AuthContext, ids: readonly string[]): Promise<NotTaken[]> {
  const asked = [...new Set(ids)]
  if (!asked.length) return []
  const rows = await tx<(Taker & { connector_name: string; others: number })[]>`
    select g.actor_id, g.takes_work_from, g.created_by, coalesce(b.name, 'its connector') as connector_name,
           /* The others it takes work from, for its refusal: the people
              picked who still count — in the workspace and on one of its
              projects — less its connector. */
           case when g.takes_work_from = 'people' then (
             select count(*) from agent_work_giver w
             where w.workspace_id = g.workspace_id and w.agent_id = g.actor_id and w.actor_id <> g.created_by
               and agent_picked(w.agent_id, w.workspace_id, w.actor_id))
           else 0 end::int as others
    from agent g left join actor b on b.id = g.created_by
    where g.actor_id = any(${asked}::uuid[]) and g.workspace_id = ${ctx.workspaceId} and g.deleted_at is null`
  if (!rows.some((r) => r.takes_work_from !== 'project')) return []
  const side = await connectorOf(tx, ctx)
  return rows
    .filter((r) => !mayGive(ctx, r, side))
    .map((r) => ({ agent_id: r.actor_id, connector_name: r.connector_name, others: r.others }))
}

/** Whom it takes work from, in the refusal's words: *Yuri*, or *Yuri and 2 others*. */
export const fromWhom = (n: Pick<NotTaken, 'connector_name' | 'others'>) =>
  n.others > 0 ? `${n.connector_name} and ${n.others} ${n.others === 1 ? 'other' : 'others'}` : n.connector_name

/** What a refused hand-over answers — `403`, said in words a screen shows. */
export const notTakenAnswer = (n: NotTaken) => ({
  error: {
    code: 'agent_takes_work_from_connector',
    message: `This agent takes work only from ${fromWhom(n)}.`,
    agent_id: n.agent_id,
  },
})
