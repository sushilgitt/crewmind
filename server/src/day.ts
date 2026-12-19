import type { Tx } from './db.js'

/*
 * The day it is for whoever is asking, not in Greenwich.
 *
 * `current_date` is the database's day, and the database runs in UTC: a task
 * due today turned late at one in the morning in Paris and at five in the
 * afternoon in California, while the person it was due for was still at
 * work. Late is "the day it was due has ended where you are", and the zone is
 * the one the account holds — which the browser sets the first time it opens
 * the app (`docs/specs/person-card.md`).
 *
 * Fragments, to be written into a query: the zone is read in the same
 * statement, not in a round trip of its own.
 */
export const zoneOf = (tx: Tx, actorId: string) => tx`coalesce((select u.timezone from app_user u where u.actor_id = ${actorId}), 'UTC')`

export const todayFor = (tx: Tx, actorId: string) => tx`(now() at time zone ${zoneOf(tx, actorId)})::date`

/*
 * For an agent reading a task: the zone its work on it is given in.
 * Whoever its newest wake there came from,
 * read as a colleague's card reads it (between joined members); the
 * schedule's own zone when that wake was the task's time, or when nothing
 * woke it and the task has a time. Null for not known, which is UTC.
 * `task` is the task's id as the query names it: a column of the row it is
 * written beside (`t.id`), or the id itself.
 */
export const workZoneOf = (tx: Tx, agentId: string, task: ReturnType<Tx['unsafe']> | string) => tx`coalesce(
  (select case when n.kind = 'scheduled' then (select k.repeat_at->>'zone' from task k where k.id = n.object_id)
               else (select cc.timezone from colleague_card(n.by_id) cc) end
   from notification n
   where n.actor_id = ${agentId} and n.object_type = 'task' and n.object_id = ${task}
     and n.reason in ('assigned', 'mentioned')
   order by n.created_at desc, n.id desc
   limit 1),
  (select k.repeat_at->>'zone' from task k where k.id = ${task}))`
