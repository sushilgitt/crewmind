/*
 * An event reminds its people before it starts,
 * by decision of 2 December
 * 2026.
 *
 * - `event.reminder_minutes`: how long before the start, one choice per
 *   event — 0, 5, 10, 30, 60 or 1440, null for none. An all-day event's
 *   1440 is the morning before its day, anything under a day its morning.
 *   Ten by default: a column added with a constant default is the table's
 *   default and not a rewrite of its rows, so the events made before this
 *   are read as ten — and an all-day one's ten as its morning.
 * - `event_reminder`: what was sent, a row per event, occurrence and person,
 *   written as that person in the transaction that writes their note. The
 *   key is the *exactly once*: a second worker on the same pass waits on it
 *   and writes nothing, and a note is never written without its row. The
 *   occurrence is its start — an all-day one's first day at midnight UTC —
 *   so an event moved is a new occurrence and is reminded again.
 * - `events_to_remind`: the worker's read of the events that may be due
 *   around these days, a row per participant who is a person and has joined
 *   the workspace, with that person's zone. It decides nothing about who
 *   may see what: each note is written as its person, under the read policy
 *   (`ev_read`), and an event they cannot see is not found there. It also
 *   forgets the rows of occurrences long past, which no pass asks for again.
 *
 * Idempotent: every statement can meet what it makes.
 */

alter table event add column if not exists reminder_minutes int default 10;
alter table event drop constraint if exists event_reminder_minutes;
alter table event add constraint event_reminder_minutes
  check (reminder_minutes is null or reminder_minutes in (0, 5, 10, 30, 60, 1440));

create table if not exists event_reminder (
  /* In every key, as everywhere: a workspace cleared out clears these too. */
  workspace_id uuid not null references workspace(id) on delete cascade,
  event_id uuid not null references event(id) on delete cascade,
  actor_id uuid not null references actor(id) on delete cascade,
  occurs_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (event_id, actor_id, occurs_at)
);
/* The forgetting, by when the occurrence was. */
create index if not exists event_reminder_by_occurrence on event_reminder (occurs_at);

alter table event_reminder enable row level security;

/* Your own, in this workspace — nobody reads anybody else's. */
drop policy if exists er_read on event_reminder;
create policy er_read on event_reminder for select to tracker_app using (
  actor_id = current_actor() and workspace_id = current_workspace());

/* Written only as the person reminded, about an event of this workspace
   they are on and can see — the `exists` is read under `ev_read`. */
drop policy if exists er_write on event_reminder;
create policy er_write on event_reminder for insert to tracker_app with check (
  actor_id = current_actor()
  and workspace_id = current_workspace()
  and exists (
    select 1 from event e
    where e.id = event_reminder.event_id and e.workspace_id = event_reminder.workspace_id
      and e.deleted_at is null and current_actor() = any(e.participant_ids)));

grant select, insert on event_reminder to tracker_app;

/*
 * The events that may be due around these days, one row per person on each:
 * not deleted, with a reminder, in a project that stands, is not archived
 * and has its Calendar on; a person who is a member and has joined, never an
 * agent. A repeating one whatever its first day before `p_to`, since its
 * occurrences are worked out by the worker (`occurrencesIn`); one that does
 * not repeat only when it starts on these days.
 */
create or replace function events_to_remind(p_from date, p_to date)
returns table (
  id uuid, workspace_id uuid, all_day boolean, starts_at timestamptz, ends_at timestamptz,
  starts_on date, ends_on date, time_zone text, repeat jsonb, reminder_minutes int,
  updated_at timestamptz, actor_id uuid, actor_zone text
)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  /* What no pass can ask for again: an occurrence three days gone, by the
     database's clock — a pass asks only for those ten minutes gone at most. */
  delete from event_reminder r where r.occurs_at < now() - interval '3 days';
  return query
  select e.id, e.workspace_id, e.all_day, e.starts_at, e.ends_at, e.starts_on, e.ends_on, e.time_zone,
         e.repeat, e.reminder_minutes, e.updated_at, x.actor_id, coalesce(u.timezone, 'UTC')
  from event e
  join project p on p.id = e.project_id and p.deleted_at is null and p.archived_at is null and p.calendar
  cross join lateral unnest(e.participant_ids) as x(actor_id)
  join membership m on m.workspace_id = e.workspace_id and m.actor_id = x.actor_id
    and m.deleted_at is null and m.joined_at is not null
  left join app_user u on u.actor_id = x.actor_id
  where e.deleted_at is null and e.reminder_minutes is not null
    and e.first_day <= p_to
    and (e.repeat is not null or e.first_day >= p_from)
    and not exists (select 1 from agent g where g.actor_id = x.actor_id);
end $$;
revoke all on function events_to_remind(date, date) from public, tracker_app;
grant execute on function events_to_remind(date, date) to tracker_worker;
