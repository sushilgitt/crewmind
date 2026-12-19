import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { withActor, type Tx } from '../db.js'
import { allowIn, type AuthContext } from '../auth/context.js'
import { forbidden, missing } from './objects.js'

type Vars = { ctx: AuthContext }
export const reminders = new Hono<{ Variables: Vars }>()

/**
 * A reminder for yourself on a task, a message or an announcement.
 *
 * Yours alone, as a subscription is: the policy on each table is the
 * person and the workspace, so nothing here can set, read or clear anybody
 * else's, and nothing about it reaches the activity feed or a webhook.
 *
 * `at` is an instant; written with no offset it is a time on the clock of
 * the zone the account keeps, the one the due-date reminder uses. The three
 * presets are worked out there too, for an agent that does not know where
 * its person is. The web works them out itself, in the same zone, so its
 * chip can move before the answer.
 */
const PRESETS = ['later_today', 'tomorrow', 'next_week'] as const
/* Far more than anybody keeps in mind; few enough that the worker's
   twenty-second pass cannot be held by one account for long. Counted
   across the three kinds: it is the worker's pass it protects. */
const REMINDERS_WAITING = 500
const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/
const ReminderBody = z.union([z.object({ at: z.string().max(40) }).strict(), z.object({ preset: z.enum(PRESETS) }).strict()])

/**
 * What a reminder can be on, and how each is found — as the person, so a
 * row their policies do not show is not there. A message is in a room they
 * are in, its room not gone; an announcement is published, not a draft.
 */
const KINDS = {
  task: {
    action: 'task.remind',
    table: 'task_reminder',
    key: 'task_id',
    find: (tx: Tx, id: string) => tx<{ project_id: string | null }[]>`
      select project_id from task where id = ${id} and deleted_at is null`,
  },
  message: {
    action: 'message.remind',
    table: 'message_reminder',
    key: 'message_id',
    find: (tx: Tx, id: string) => tx<{ project_id: string | null }[]>`
      select c.project_id from message m join conversation c on c.id = m.conversation_id and c.deleted_at is null
      where m.id = ${id} and m.deleted_at is null`,
  },
  post: {
    action: 'post.remind',
    table: 'post_reminder',
    key: 'post_id',
    find: (tx: Tx, id: string) => tx<{ project_id: string | null }[]>`
      select project_id from post where id = ${id} and deleted_at is null and audience = 'project'`,
  },
} as const
type Kind = keyof typeof KINDS

/** Your reminder on one thing, or null — for the read that carries `my_reminder`. */
export async function myReminder(tx: Tx, kind: Kind, id: string, actorId: string): Promise<{ at: string } | null> {
  const k = KINDS[kind]
  const [r] = await tx<{ at: Date }[]>`
    select at from ${tx(k.table)} where ${tx(k.key)} = ${id} and actor_id = ${actorId}`
  return r ? { at: r.at.toISOString() } : null
}

/** The moment asked for, read, or what is wrong with it. */
export function readAsked(raw: unknown): { wall: string | null; instant: string | null; preset: string | null } | 'invalid' | 'unreadable' {
  const body = ReminderBody.safeParse(raw)
  if (!body.success) return 'invalid'
  const wall = 'at' in body.data && WALL.test(body.data.at) ? body.data.at : null
  const given = 'at' in body.data && !wall ? body.data.at : null
  /* A year the database cannot read — `+100000-…`, or one before the
     epoch — is refused here, where it costs a 400 and not the transaction. */
  if (
    given !== null &&
    (!/^\d{4}-/.test(given) ||
      !/([zZ]|[+-]\d{2}:?\d{2})$/.test(given) ||
      Number.isNaN(Date.parse(given)) ||
      new Date(given).getUTCFullYear() < 1970 ||
      new Date(given).getUTCFullYear() > 9999)
  ) {
    return 'unreadable'
  }
  /* A day that does not exist — the thirtieth of February — is refused
     here rather than by the database, which would end the transaction. */
  if (wall !== null) {
    const [y, m, d, h, mi, s] = wall.split(/[-T:]/).map(Number) as [number, number, number, number, number, number | undefined]
    const back = new Date(Date.UTC(y, m - 1, d, h, mi))
    if (
      back.getUTCMonth() !== m - 1 ||
      back.getUTCDate() !== d ||
      back.getUTCHours() !== h ||
      back.getUTCMinutes() !== mi ||
      (s !== undefined && !(s >= 0 && s < 60))
    ) {
      return 'unreadable'
    }
  }
  return { wall, instant: given === null ? null : new Date(given).toISOString(), preset: 'preset' in body.data ? body.data.preset : null }
}

/**
 * The moment asked for, as an instant: a preset or a wall time read on the
 * clock of the zone the account keeps, an instant as it is. `past` for one
 * that has gone, `invalid` for one past the furthest allowed — five years
 * for a reminder, less for a scheduled message.
 */
export async function momentFor(
  tx: Tx,
  actorId: string,
  asked: { wall: string | null; instant: string | null; preset: string | null },
  furthest = '5 years',
): Promise<{ at: Date } | 'past' | 'invalid'> {
  const { wall, instant, preset } = asked
  /* The account's zone, or UTC for one the database does not know. */
  const [zone] = await tx<{ tz: string }[]>`
    select coalesce(
      (select u.timezone from app_user u
       where u.actor_id = ${actorId}
         and exists (select 1 from pg_timezone_names z where z.name = u.timezone)),
      'UTC') as tz`
  const tz = zone?.tz ?? 'UTC'
  const [when] = await tx<{ at: Date; past: boolean; far: boolean }[]>`
    with l as (select now() at time zone ${tz} as here)
    select x.at, x.at <= now() as past, x.at > now() + ${furthest}::interval as far
    from l, lateral (select case ${preset}::text
      /* Three hours on, to the nearest hour. */
      when 'later_today' then date_trunc('hour', l.here + interval '3 hours 30 minutes') at time zone ${tz}
      when 'tomorrow' then ((l.here::date + 1) + time '09:00') at time zone ${tz}
      /* Monday of next week — a week on, from a Monday — and never
         tomorrow: from a Sunday, the Monday after, or it is Tomorrow twice. */
      when 'next_week' then ((l.here::date + (case when extract(isodow from l.here)::int = 7 then 8 else 8 - extract(isodow from l.here)::int end)) + time '09:00') at time zone ${tz}
      /* A room muted for a while — chat-notify.md, "For a while": an
         hour from now, and the coming Monday at nine, which from a Sunday
         is tomorrow (the menu offers only Until tomorrow then), and from
         a Monday before nine is nine that morning, not a week on. */
      when 'hour' then now() + interval '1 hour'
      when 'monday' then ((l.here::date + (case when extract(isodow from l.here)::int = 1 and l.here::time < time '09:00' then 0 else 8 - extract(isodow from l.here)::int end)) + time '09:00') at time zone ${tz}
      /* Through text: a parameter typed as a timestamp is turned into a
         Date by the driver, in this process's zone, before it leaves. */
      else coalesce(${wall}::text::timestamp at time zone ${tz}, ${instant}::text::timestamptz)
    end as at) x`
  if (!when || !when.at) return 'invalid'
  if (when.past) return 'past'
  if (when.far) return 'invalid'
  return { at: when.at }
}

async function setReminder(c: Context<{ Variables: Vars }>, kind: Kind) {
  const ctx = c.get('ctx')
  const id = c.req.param('id') ?? ''
  const k = KINDS[kind]
  const asked = readAsked(await c.req.json().catch(() => ({})))
  if (asked === 'invalid') return c.json({ error: { code: 'invalid', message: 'Choose a time for the reminder.' } }, 400)
  if (asked === 'unreadable') return c.json({ error: { code: 'invalid', message: 'That isn’t a valid time.' } }, 400)

  const done = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [t] = await k.find(tx, id)
    if (!t) return 'missing' as const
    if (!allowIn(ctx, k.action, t.project_id)) return 'forbidden' as const
    const when = await momentFor(tx, ctx.actorId, asked)
    if (typeof when === 'string') return when
    /* A ceiling on what one person has waiting, so one account cannot set
       everything it sees for the same minute and hold the shared worker
       for everybody else. Moving one already set is never refused. */
    const [count] = await tx<{ n: number; mine: boolean }[]>`
      select
        (select count(*) from task_reminder where actor_id = ${ctx.actorId})::int
        + (select count(*) from message_reminder where actor_id = ${ctx.actorId})::int
        + (select count(*) from post_reminder where actor_id = ${ctx.actorId})::int as n,
        exists (select 1 from ${tx(k.table)} where ${tx(k.key)} = ${id} and actor_id = ${ctx.actorId}) as mine`
    if (count && count.n >= REMINDERS_WAITING && !count.mine) return 'full' as const
    await tx`
      insert into ${tx(k.table)} (workspace_id, ${tx(k.key)}, actor_id, at)
      values (${ctx.workspaceId}, ${id}, ${ctx.actorId}, ${when.at})
      on conflict (${tx(k.key)}, actor_id) do update set at = excluded.at`
    return { at: when.at }
  })
  if (done === 'missing') return c.json(missing, 404)
  if (done === 'forbidden') return c.json(forbidden, 403)
  if (done === 'full') return c.json({ error: { code: 'invalid', message: 'You have too many reminders set. Remove some first.' } }, 400)
  if (done === 'past') return c.json({ error: { code: 'invalid', message: 'That time has passed.' } }, 400)
  if (done === 'invalid') return c.json({ error: { code: 'invalid', message: 'That isn’t a valid time.' } }, 400)
  return c.json({ reminder: { at: done.at.toISOString() } })
}

/* Clearing one there is not is `ok`, as unsubscribing is: the caller asks
   for a state. A thing they cannot see is 404, as everywhere. */
async function clearReminder(c: Context<{ Variables: Vars }>, kind: Kind) {
  const ctx = c.get('ctx')
  const id = c.req.param('id') ?? ''
  const k = KINDS[kind]
  const done = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [t] = await k.find(tx, id)
    if (!t) return 'missing' as const
    if (!allowIn(ctx, k.action, t.project_id)) return 'forbidden' as const
    await tx`delete from ${tx(k.table)} where ${tx(k.key)} = ${id} and actor_id = ${ctx.actorId}`
    return 'ok' as const
  })
  if (done === 'missing') return c.json(missing, 404)
  if (done === 'forbidden') return c.json(forbidden, 403)
  return c.json({ ok: true })
}

/* An id that is not one is not there: 404 rather than the database's 500. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const set =
  (kind: Kind) =>
  async (c: Context<{ Variables: Vars }>): Promise<Response> =>
    UUID.test(c.req.param('id') ?? '') ? setReminder(c, kind) : c.json(missing, 404)
const clear =
  (kind: Kind) =>
  async (c: Context<{ Variables: Vars }>): Promise<Response> =>
    UUID.test(c.req.param('id') ?? '') ? clearReminder(c, kind) : c.json(missing, 404)

reminders.put('/tasks/:id/reminder', set('task'))
reminders.delete('/tasks/:id/reminder', clear('task'))
reminders.put('/messages/:id/reminder', set('message'))
reminders.delete('/messages/:id/reminder', clear('message'))
reminders.put('/posts/:id/reminder', set('post'))
reminders.delete('/posts/:id/reminder', clear('post'))
