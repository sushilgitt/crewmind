/*
 * An event's next reminder is always ahead of the pass that wrote it,
 * after the third
 * review of 2 December 2026.
 *
 * - `event_next.generation`: counted up whenever the moment is to be worked
 *   out again, and what a pass's write is compared on. Comparing on the
 *   moment itself let a change made between a pass's read and its write
 *   slip through: made (`-infinity`), read, moved, `-infinity` again — the
 *   same value — and the moment of the old times was kept.
 * - Worked out again also when the people on it change (an all-day
 *   event's moment is nine in the morning in its people's zones), when a
 *   person's own zone changes, for each event they are on, and when its
 *   project is archived or brought back, deleted, or has its Calendar
 *   turned off or on: an event in a project out of use waits for never,
 *   and is worked out again the moment the project is back.
 * - `events_due_reminding` pages by the moment and the id alone, from
 *   (`-infinity`, the nil id) on the first page, so every page is read by
 *   the index; and answers each row's generation.
 * - `event_reminders_next` writes only where the generation is still the
 *   one read, and only where the moment changes.
 *
 * Idempotent: every statement can meet what it makes.
 */

alter table event_next add column if not exists generation bigint not null default 0;

create or replace function event_next_again() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into event_next (event_id, workspace_id, remind_at)
  values (new.id, new.workspace_id, '-infinity')
  on conflict (event_id) do update
    set remind_at = '-infinity', generation = event_next.generation + 1;
  return null;
end $$;
revoke all on function event_next_again() from public;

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
    or old.participant_ids is distinct from new.participant_ids
    or old.deleted_at is distinct from new.deleted_at)
  execute function event_next_again();

/* A person's zone: every event they are on, worked out again. */
create or replace function event_next_zone() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update event_next n set remind_at = '-infinity', generation = n.generation + 1
  from event e
  where e.id = n.event_id and e.deleted_at is null
    and e.participant_ids @> array[new.actor_id]::uuid[];
  return null;
end $$;
revoke all on function event_next_zone() from public;

drop trigger if exists event_next_zone on app_user;
create trigger event_next_zone after update on app_user
  for each row when (old.timezone is distinct from new.timezone)
  execute function event_next_zone();

/* A project out of use and back: its events, worked out again. */
create or replace function event_next_project() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update event_next n set remind_at = '-infinity', generation = n.generation + 1
  from event e
  where e.id = n.event_id and e.project_id = new.id and e.deleted_at is null;
  return null;
end $$;
revoke all on function event_next_project() from public;

drop trigger if exists event_next_project on project;
create trigger event_next_project after update on project
  for each row when (
    old.archived_at is distinct from new.archived_at
    or old.deleted_at is distinct from new.deleted_at
    or old.calendar is distinct from new.calendar)
  execute function event_next_project();

drop function if exists events_due_reminding(timestamptz, timestamptz, uuid, int);
create or replace function events_due_reminding(p_now timestamptz, p_after_at timestamptz, p_after_id uuid, p_limit int)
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
  order by n.remind_at, n.event_id
  limit greatest(p_limit, 1);
end $$;
revoke all on function events_due_reminding(timestamptz, timestamptz, uuid, int) from public, tracker_app;
grant execute on function events_due_reminding(timestamptz, timestamptz, uuid, int) to tracker_worker;

drop function if exists event_reminders_next(uuid[], timestamptz[], timestamptz[]);
create or replace function event_reminders_next(p_ids uuid[], p_generations bigint[], p_next timestamptz[]) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  update event_next n set remind_at = x.next
  from unnest(p_ids, p_generations, p_next) as x(id, generation, next)
  where n.event_id = x.id and n.generation = x.generation and n.remind_at is distinct from x.next
$$;
revoke all on function event_reminders_next(uuid[], bigint[], timestamptz[]) from public, tracker_app;
grant execute on function event_reminders_next(uuid[], bigint[], timestamptz[]) to tracker_worker;
