/*
 * A pass is measured in the notes it writes,
 * after the independent review of 8d0b318a.
 *
 * - **What was sent already, asked once a page** (`event_reminders_done`).
 *   A pass sent each due reminder in a transaction of its own, which
 *   answered "not" when the occurrence was claimed or the person reminded
 *   within fifteen minutes: a thousand events of a hundred people, worked
 *   out again by an archive flipped inside the grace, were a hundred
 *   thousand such transactions in one page, one after the other, and every
 *   other workspace's reminders waited past their ten minutes. The worker
 *   now asks for the whole page at once which of its reminders are done,
 *   and writes only the rest — each still in its own transaction, which
 *   asks again, so a pass running beside another still writes once.
 * - **`event_reminders_next` answers the rows it wrote.** It counted as
 *   moved every row it was sent, those it could not lock and those whose
 *   generation had moved included, and a pass restarted its round on the
 *   same rows until its five seconds were gone.
 * - **The many-at-once queues run once a statement, in the order of the
 *   ids, one transaction at a time.** A workspace restored clears
 *   `deleted_at` on its memberships in one statement, and a row trigger
 *   queued each person's events in a call of its own — each in id order,
 *   their union not — while an archive's queue took the same rows in
 *   order: two transactions, two orders, a deadlock. The project, account
 *   zone and membership triggers are statement triggers now, which read
 *   the rows that changed from their transition tables and queue them all
 *   in one call; and `event_next_queue` takes a transaction's advisory
 *   lock first, so a transaction that queues twice — two statements —
 *   holds no queued row another queue is waiting for. Skipping a locked
 *   row (`skip locked`, `nowait`) was the other way, and is not harmless
 *   here: the row's holder may commit first, a pass may then work the
 *   event out without this transaction's change — a person not yet back,
 *   a project still archived — and write "never" under a generation this
 *   transaction would not have moved. The lock is held only by a request
 *   that works many events out again, until it commits; the worker never
 *   takes it, and a single event's change (`event_next_again`) does not.
 *
 * Idempotent: every statement can meet what it makes.
 */

/* What of a page is done already: the ordinals of the reminders whose
   occurrence was claimed for that person, or who were reminded of that
   event within `p_apart_ms` of the pass — what `remindOfEvent` answers
   "not" for, asked of the whole page at once. */
create or replace function event_reminders_done(
  p_events uuid[], p_actors uuid[], p_occurs timestamptz[], p_at timestamptz, p_apart_ms bigint
) returns setof int
language sql stable security definer set search_path = public, pg_temp as $$
  select x.i::int
  from unnest(p_events, p_actors, p_occurs) with ordinality as x(event_id, actor_id, occurs_at, i)
  where exists (
    select 1 from event_reminder r
    where r.event_id = x.event_id and r.actor_id = x.actor_id
      and (r.occurs_at = x.occurs_at
           or (r.reminded_at > p_at - p_apart_ms * interval '1 millisecond'
               and r.reminded_at < p_at + p_apart_ms * interval '1 millisecond')))
$$;
revoke all on function event_reminders_done(uuid[], uuid[], timestamptz[], timestamptz, bigint) from public, tracker_app;
grant execute on function event_reminders_done(uuid[], uuid[], timestamptz[], timestamptz, bigint) to tracker_worker;

/* The rows it wrote, so a pass counts only those. A worker from before
   selects it and reads nothing back, as it did. */
drop function if exists event_reminders_next(uuid[], bigint[], timestamptz[]);
create function event_reminders_next(p_ids uuid[], p_generations bigint[], p_next timestamptz[]) returns setof uuid
language sql volatile security definer set search_path = public, pg_temp as $$
  with free as (
    select q.event_id from event_next q where q.event_id = any(p_ids)
    for update skip locked
  )
  update event_next n set remind_at = x.next
  from unnest(p_ids, p_generations, p_next) as x(id, generation, next), free f
  where n.event_id = x.id and f.event_id = x.id
    and n.generation = x.generation and n.remind_at is distinct from x.next
  returning n.event_id
$$;
revoke all on function event_reminders_next(uuid[], bigint[], timestamptz[]) from public, tracker_app;
grant execute on function event_reminders_next(uuid[], bigint[], timestamptz[]) to tracker_worker;

/* One transaction queueing many at a time, their rows in the order of
   their ids; nothing to queue takes no lock. */
create or replace function event_next_queue(p_ids uuid[]) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tracker:event_next_queue', 0));
  perform 1 from event_next q where q.event_id = any(p_ids) order by q.event_id for update;
  update event_next n set remind_at = now(), generation = n.generation + 1
  where n.event_id = any(p_ids);
end $$;
revoke all on function event_next_queue(uuid[]) from public, tracker_app;

/* A person's zone: the all-day events of everybody whose zone the
   statement changed. */
create or replace function event_next_zone() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  who uuid[];
begin
  select array_agg(b.actor_id) into who
  from became b join was w on w.actor_id = b.actor_id
  where w.timezone is distinct from b.timezone;
  if who is null then
    return null;
  end if;
  perform event_next_queue(array(
    select e.id from event e
    where e.deleted_at is null and e.all_day and e.participant_ids && who));
  return null;
end $$;
revoke all on function event_next_zone() from public;

drop trigger if exists event_next_zone on app_user;
create trigger event_next_zone after update on app_user
  referencing old table as was new table as became
  for each statement execute function event_next_zone();

/* Projects out of use and back: the events of every one the statement moved. */
create or replace function event_next_project() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  which uuid[];
begin
  select array_agg(b.id) into which
  from became b join was w on w.id = b.id
  where w.archived_at is distinct from b.archived_at
     or w.deleted_at is distinct from b.deleted_at
     or w.calendar is distinct from b.calendar;
  if which is null then
    return null;
  end if;
  perform event_next_queue(array(
    select e.id from event e where e.project_id = any(which) and e.deleted_at is null));
  return null;
end $$;
revoke all on function event_next_project() from public;

drop trigger if exists event_next_project on project;
create trigger event_next_project after update on project
  referencing old table as was new table as became
  for each statement execute function event_next_project();

/* People who join, or come back — a workspace restored brings them all in
   one statement: the events each is on in their workspace. */
create or replace function event_next_member() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  back uuid[];
begin
  select array_agg(b.id) into back
  from became b join was w on w.id = b.id
  where b.deleted_at is null and b.joined_at is not null
    and (w.deleted_at is not null or w.joined_at is null);
  if back is null then
    return null;
  end if;
  perform event_next_queue(array(
    select distinct e.id
    from membership m
    join event e on e.workspace_id = m.workspace_id and e.participant_ids @> array[m.actor_id]::uuid[]
    where m.id = any(back) and e.deleted_at is null));
  return null;
end $$;
revoke all on function event_next_member() from public;

/* Somebody let in anew — invited again after leaving: a row of their own. */
create or replace function event_next_member_made() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  made uuid[];
begin
  select array_agg(b.id) into made from became b where b.deleted_at is null and b.joined_at is not null;
  if made is null then
    return null;
  end if;
  perform event_next_queue(array(
    select distinct e.id
    from membership m
    join event e on e.workspace_id = m.workspace_id and e.participant_ids @> array[m.actor_id]::uuid[]
    where m.id = any(made) and e.deleted_at is null));
  return null;
end $$;
revoke all on function event_next_member_made() from public;

drop trigger if exists event_next_member on membership;
create trigger event_next_member after update on membership
  referencing old table as was new table as became
  for each statement execute function event_next_member();
drop trigger if exists event_next_member_made on membership;
create trigger event_next_member_made after insert on membership
  referencing new table as became
  for each statement execute function event_next_member_made();
