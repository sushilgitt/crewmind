/*
 * An event keeps the moment of its next reminder,
 * after the second security review of 2
 * December 2026.
 *
 * The worker read every event that could have a reminder around now, a
 * thousand a pass, and every daily or weekly event with a reminder could
 * always have one: past thirty thousand of them, in any workspaces, a cycle
 * of passes took longer than the ten minutes a reminder may be late, and
 * reminders went unsent for everybody. Now each event keeps when its next
 * reminder may first be due, and a pass reads only those whose moment has
 * come, by an index, oldest first.
 *
 * - `event_next`: the event and `remind_at`, the earliest moment its next
 *   reminder may be due — for an all-day one, nine in the morning in the
 *   zone furthest ahead. Not the event's row: the worker moves it on after
 *   every pass, and a change to `event` would touch its `updated_at`, which
 *   is how a reminder knows the event was not changed under it. Read and
 *   written by the worker's definers only; nobody else has a grant.
 * - `event_next_again`: any change to an event's times, zone, repeat,
 *   reminder or deletion — and its making — sets `remind_at` to
 *   `-infinity`, so the next pass works it out again from the event as it
 *   is. The server needs no copy of the rule's arithmetic to keep it.
 * - `events_due_reminding`: the events whose moment has come, in order of
 *   it and then id, a page after a cursor, with their people and their
 *   zones; one gone or with no reminder, or in a project archived,
 *   deleted or without its Calendar, said so, so the worker moves it on.
 * - `event_reminders_next`: the worker's answer, each event moved to its
 *   next moment — `infinity` for none — only where it is still what the
 *   pass read, so a change made meanwhile is worked out again.
 * - `events_to_remind` (364) goes.
 *
 * Idempotent: every statement can meet what it makes.
 */

create table if not exists event_next (
  event_id uuid primary key references event(id) on delete cascade,
  workspace_id uuid not null references workspace(id) on delete cascade,
  remind_at timestamptz not null default '-infinity'
);
create index if not exists event_next_due on event_next (remind_at, event_id);
alter table event_next enable row level security;
revoke all on event_next from public;

create or replace function event_next_again() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into event_next (event_id, workspace_id, remind_at)
  values (new.id, new.workspace_id, '-infinity')
  on conflict (event_id) do update set remind_at = '-infinity';
  return null;
end $$;
revoke all on function event_next_again() from public;

drop trigger if exists event_next_again on event;
create trigger event_next_again after insert on event
  for each row execute function event_next_again();
/* Only when one of them is different: a save that writes them back as they
   were — every change of a name does — leaves the moment where it was. */
drop trigger if exists event_next_changed on event;
create trigger event_next_changed after update on event
  for each row when (
    old.all_day is distinct from new.all_day
    or old.starts_at is distinct from new.starts_at
    or old.ends_at is distinct from new.ends_at
    or old.starts_on is distinct from new.starts_on
    or old.ends_on is distinct from new.ends_on
    or old.time_zone is distinct from new.time_zone
    or old.repeat is distinct from new.repeat
    or old.reminder_minutes is distinct from new.reminder_minutes
    or old.deleted_at is distinct from new.deleted_at)
  execute function event_next_again();

insert into event_next (event_id, workspace_id, remind_at)
select id, workspace_id, '-infinity' from event
on conflict (event_id) do nothing;

drop function if exists events_to_remind(date, date, uuid, int);
drop function if exists events_to_remind(date, date);

create or replace function events_due_reminding(p_now timestamptz, p_after_at timestamptz, p_after_id uuid, p_limit int)
returns table (
  id uuid, workspace_id uuid, all_day boolean, starts_at timestamptz, ends_at timestamptz,
  starts_on date, ends_on date, time_zone text, repeat jsonb, reminder_minutes int,
  updated_at timestamptz, remind_at timestamptz, gone boolean, live boolean,
  actor_ids uuid[], actor_zones text[]
)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  /* What no pass can ask for again: an occurrence three days gone, by the
     database's clock — a pass asks only for those ten minutes gone at most. */
  if p_after_at is null then
    delete from event_reminder r where r.occurs_at < now() - interval '3 days';
  end if;
  return query
  select e.id, e.workspace_id, e.all_day, e.starts_at, e.ends_at, e.starts_on, e.ends_on, e.time_zone,
         e.repeat, e.reminder_minutes, e.updated_at, n.remind_at,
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
    and (p_after_at is null or (n.remind_at, n.event_id) > (p_after_at, p_after_id))
  order by n.remind_at, n.event_id
  limit greatest(p_limit, 1);
end $$;
revoke all on function events_due_reminding(timestamptz, timestamptz, uuid, int) from public, tracker_app;
grant execute on function events_due_reminding(timestamptz, timestamptz, uuid, int) to tracker_worker;

create or replace function event_reminders_next(p_ids uuid[], p_was timestamptz[], p_next timestamptz[]) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  update event_next n set remind_at = x.next
  from unnest(p_ids, p_was, p_next) as x(id, was, next)
  where n.event_id = x.id and n.remind_at = x.was
$$;
revoke all on function event_reminders_next(uuid[], timestamptz[], timestamptz[]) from public, tracker_app;
grant execute on function event_reminders_next(uuid[], timestamptz[], timestamptz[]) to tracker_worker;
