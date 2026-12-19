/**
 * Edits sent again under the same `edit_id`.
 *
 * A retry after an answer that never came is answered as the first time
 * and not made twice. Remembered by the feed line the first one wrote —
 * its `meta.edit_id`, `meta.edit_hash` and `meta.replaced` — for ten
 * minutes, the caller's own, read inside the write's lock, so it holds
 * across servers without a table of its own. The same name for different
 * edits is refused rather than answered: it is a mistake, and answering
 * it as done would say a change was made that never was.
 */
import { createHash } from 'node:crypto'
import type { AuthContext } from './auth/context.js'
import type { Tx } from './db.js'
import type { Edit } from './mcp/edits.js'

/** What the edits say, as the line remembers them. */
export const editHash = (edits: readonly Edit[]): string =>
  createHash('sha256')
    .update(JSON.stringify(edits.map((e) => [e.old, e.new, e.all === true])))
    .digest('hex')
    .slice(0, 32)

/** One `edit_id` used again for other edits. */
export class EditIdReused extends Error {
  constructor() {
    super('This edit_id was used for different edits in the last ten minutes. Give these edits a new edit_id.')
  }
}

/** The first answer to these edits, when they were made already; throws `EditIdReused` for other edits under the name. */
export async function doneBefore(
  tx: Tx,
  ctx: AuthContext,
  about: { objectId: string; action: string },
  editId: string,
  edits: readonly Edit[],
): Promise<{ replaced: number } | null> {
  const [done] = await tx<{ replaced: number | null; hash: string | null }[]>`
    select (meta->>'replaced')::int as replaced, meta->>'edit_hash' as hash from activity_event
    where workspace_id = ${ctx.workspaceId} and actor_id = ${ctx.actorId} and object_id = ${about.objectId}
      and action = ${about.action} and meta->>'edit_id' = ${editId} and at > now() - interval '10 minutes'
    order by at desc limit 1`
  if (!done) return null
  if (done.hash !== editHash(edits)) throw new EditIdReused()
  return { replaced: done.replaced ?? 0 }
}
