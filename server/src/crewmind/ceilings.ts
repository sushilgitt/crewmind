import type { Tx } from '../db.js'
import type { Ceilings, Refusal } from '../editionShape.js'

/*
 * What a CrewMind workspace is held to by its plan.
 *
 * The numbers are the database's (`plan_people`, `plan_bytes`, migrations
 * 067, 122 and 506): Free holds two people and 250 MB and has no agents,
 * Team twenty-five and 25 GB, Company a hundred and 100 GB, Unlimited no
 * ceiling on people. Nothing here repeats a number; it only asks.
 */

/** The plan a workspace starts on and returns to when nothing is paid for. */
export const FREE = 'solo'

const limit = (message: string): Refusal => ({ error: { code: 'limit', message } })

async function fitsNow(tx: Tx, workspaceId: string, size: number): Promise<boolean> {
  const [r] = await tx<{ ok: boolean | null }[]>`
    select workspace_storage_bytes(w.id) + ${size}::bigint <= plan_bytes(w.plan) as ok
    from workspace w where w.id = ${workspaceId}`
  /* A workspace this request cannot see is not one to refuse for storage. */
  return r?.ok !== false
}

export const ceilings: Ceilings = {
  fits: fitsNow,
  async roomFor(tx, workspaceId, size) {
    /* One upload at a time counts a workspace's bytes, so two arriving
       together cannot both fit into the last of the room. */
    await tx`select pg_advisory_xact_lock(hashtext('storage:' || ${workspaceId}::text))`
    return fitsNow(tx, workspaceId, size)
  },
  async full(tx, workspaceId) {
    const [r] = await tx<{ full: boolean | null }[]>`
      select plan_people(w.plan) is not null and workspace_held(w.id) >= plan_people(w.plan) as full
      from workspace w where w.id = ${workspaceId}`
    return r?.full === true
  },
  free: (plan) => plan === FREE,
  says: {
    full: limit('This workspace has as many people as its plan holds. Upgrade the plan in Settings to invite more.'),
    fullAsk: limit('This workspace is full. Ask its owner to upgrade the plan.'),
    storage: limit('This workspace is out of storage on its plan. Upgrade the plan in Settings, or delete some files.'),
    agents: {
      error: { code: 'plan', message: 'AI agents, tokens and connections need a paid plan. Upgrade the plan in Settings.' },
    },
    feedback: { error: { code: 'plan', message: 'A feedback page needs a paid plan. Upgrade the plan in Settings.' } },
  },
}
