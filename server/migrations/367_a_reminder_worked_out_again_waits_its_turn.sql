/*
 * A reminder worked out again waits its turn,
 * after the fourth review of 2 December 2026.
 *
 * - **Queued at the moment of the change, not at `-infinity`.** "Work it
 *   out again" set `remind_at` to `-infinity`, which sorts ahead of every
 *   reminder truly due. A project archived and back, a person's zone, an
 *   event's people — each reaches every event of a project or a person at
 *   once, and somebody with a hundred thousand events flipping an archive
 *   every twenty seconds filled every five-second pass with their own rows
 *   while other workspaces' reminders passed the ten minutes they may be
 *   late. Now it is `now()`: a recomputation is due from when it was asked
 *   for, behind everything already due before it, and a second flip moves
 *   the rows not yet read behind what came due meanwhile. The generation is
 *   counted up as before, so the pass's write is still compared on it.
 * - **A pass takes a share of each workspace in turn** — the worker's side
 *   (`EVENT_REMIND_SHARE` in `eventReminders.ts`): `events_due_reminding`
 *   takes `p_full`, the workspaces that have had their share this round,
 *   and passes over their rows, so one workspace's backlog, however it was
 *   made, is read a share at a time between everybody else's.
 * - **Locked in one order, and the worker never waits.** The triggers
 *   queue their events through `event_next_queue`, which locks the rows in
 *   the order of their ids; `event_reminders_next` writes only the rows it
 *   can lock at once (`skip locked`) — one being worked out again by a
 *   request is that request's, and its new generation would refuse the
 *   write anyway. A zone changed while a pass wrote a thousand rows could
 *   deadlock with it, rows taken in two orders.
 * - **A person's zone reaches only their all-day events.** A timed event's
 *   moment is its own zone's; only nine in the morning is the person's.
 * - **Joining, or coming back, works their events out again.** With
 *   everybody on an event gone from the workspace it waits for never; a
 *   membership brought back (`deleted_at` cleared, as a workspace restored
 *   does), joined (`joined_at` set), or made anew for somebody who left
 *   and was invited again (`membership_unique` holds only the live row)
 *   fired nothing, and the event was never reminded until edited.
 * - **A change between a pass's read and its note** of a name, notes or
 *   link moves no generation, and needs none: the worker leaves such an
 *   event where it was, to be read again (`remindOfEvent`), rather than
 *   moving it past an occurrence nobody after the change was reminded of.
 *
 * Idempotent: every statement can meet what it makes.
 */

alter table event_next alter column remind_at set default now();
/* What was waiting at `-infinity` waits from now, in turn with the rest. */
update event_next set remind_at = now() where remind_at = '-infinity';

/* Every "work it out again" of many events at once: locked in the order of
   their ids, so two of them — or one and the worker — never take the same
   rows in two orders; due from now, behind what is due already. */
create or replace function event_next_queue(p_ids uuid[]) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  with locked as (
    select q.event_id from event_next q where q.event_id = any(p_ids)
    order by q.event_id
    for update
  )
  update event_next n set remind_at = now(), generation = n.generation + 1
  from locked l where n.event_id = l.event_id
$$;
revoke all on function event_next_queue(uuid[]) from public, tracker_app;

create or replace function event_next_again() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into event_next (event_id, workspace_id, remind_at)
  values (new.id, new.workspace_id, now())
  on conflict (event_id) do update
    set remind_at = now(), generation = event_next.generation + 1;
  return null;
end $$;
revoke all on function event_next_again() from public;

/* A person's zone: the all-day events they are on — nine in the morning is
   theirs; a timed event's moment is its own zone's. */
create or replace function event_next_zone() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform event_next_queue(array(
    select e.id from event e
    where e.deleted_at is null and e.all_day
      and e.participant_ids @> array[new.actor_id]::uuid[]));
  return null;
end $$;
revoke all on function event_next_zone() from public;

/* A project out of use and back: its events. */
create or replace function event_next_project() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform event_next_queue(array(
    select e.id from event e where e.project_id = new.id and e.deleted_at is null));
  return null;
end $$;
revoke all on function event_next_project() from public;

/* A person who joins, or comes back: the events they are on in that
   workspace, which may have had nobody to remind and waited for never. */
create or replace function event_next_member() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform event_next_queue(array(
    select e.id from event e
    where e.workspace_id = new.workspace_id and e.deleted_at is null
      and e.participant_ids @> array[new.actor_id]::uuid[]));
  return null;
end $$;
revoke all on function event_next_member() from public;

drop trigger if exists event_next_member on membership;
create trigger event_next_member after update on membership
  for each row when (
    new.deleted_at is null and new.joined_at is not null
    and (old.deleted_at is not null or old.joined_at is null))
  execute function event_next_member();
drop trigger if exists event_next_member_made on membership;
create trigger event_next_member_made after insert on membership
  for each row when (new.deleted_at is null and new.joined_at is not null)
  execute function event_next_member();

drop function if exists events_due_reminding(timestamptz, timestamptz, uuid, int);
create or replace function events_due_reminding(
  p_now timestamptz, p_after_at timestamptz, p_after_id uuid, p_limit int, p_full uuid[] default '{}'
)
returns table (
  id uuid, workspace_id uuid, all_day boolean, starts_at timestamptz, ends_at timestamptz,
  starts_on date, ends_on date, time_zone text, repeat jsonb, reminder_minutes int,
  updated_at timestamptz, remind_at timestamptz, generation bigint, gone boolean, live boolean,
  actor_ids uuid[], actor_zones text[]
)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  /* What no pass can ask for again: an occurrence three days gone, by the
     database's clock — a pass asks only for those ten minutes gone at most. */
  if p_after_at = '-infinity' and p_after_id = '00000000-0000-0000-0000-000000000000' then
    delete from event_reminder r where r.occurs_at < now() - interval '3 days';
  end if;
  return query
  select e.id, e.workspace_id, e.all_day, e.starts_at, e.ends_at, e.starts_on, e.ends_on, e.time_zone,
         e.repeat, e.reminder_minutes, e.updated_at, n.remind_at, n.generation,
         (e.deleted_at is not null or e.reminder_minutes is null),
         (p.id is not null),
         coalesce(people.ids, '{}'::uuid[]), coalesce(people.zones, '{}'::text[])
  from event_next n
  join event e on e.id = n.event_id
  left join project p on p.id = e.project_id and p.deleted_at is null and p.archived_at is null and p.calendar
  left join lateral (
    select array_agg(x.actor_id order by x.actor_id) as ids,
           array_agg(coalesce(u.timezone, 'UTC') order by x.actor_id) as zones
    from unnest(e.participant_ids) as x(actor_id)
    join membership m on m.workspace_id = e.workspace_id and m.actor_id = x.actor_id
      and m.deleted_at is null and m.joined_at is not null
    left join app_user u on u.actor_id = x.actor_id
    where e.deleted_at is null and p.id is not null
      and not exists (select 1 from agent g where g.actor_id = x.actor_id)
  ) people on true
  where n.remind_at <= p_now
    and (n.remind_at, n.event_id) > (p_after_at, p_after_id)
    /* The workspaces that have had their share of this round: passed over. */
    and n.workspace_id <> all(coalesce(p_full, '{}'::uuid[]))
  order by n.remind_at, n.event_id
  limit greatest(p_limit, 1);
end $$;
revoke all on function events_due_reminding(timestamptz, timestamptz, uuid, int, uuid[]) from public, tracker_app;
grant execute on function events_due_reminding(timestamptz, timestamptz, uuid, int, uuid[]) to tracker_worker;

/* Only the rows it can lock at once: one a request is working out again is
   left to it — its generation is moving, and would refuse the write. */
create or replace function event_reminders_next(p_ids uuid[], p_generations bigint[], p_next timestamptz[]) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  with free as (
    select q.event_id from event_next q where q.event_id = any(p_ids)
    for update skip locked
  )
  update event_next n set remind_at = x.next
  from unnest(p_ids, p_generations, p_next) as x(id, generation, next), free f
  where n.event_id = x.id and f.event_id = x.id
    and n.generation = x.generation and n.remind_at is distinct from x.next
$$;
revoke all on function event_reminders_next(uuid[], bigint[], timestamptz[]) from public, tracker_app;
grant execute on function event_reminders_next(uuid[], bigint[], timestamptz[]) to tracker_worker;
