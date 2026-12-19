/*
 * An event, bounded, after the security review of
 * 2 December 2026.
 *
 * - `event_years`: its days between 1970 and 2199. A repeat's occurrences
 *   are worked out on every read, and one begun in the year 100 — a date
 *   `date` takes — was twenty thousand steps a read. The server refuses it
 *   first; this is the floor under it.
 * - `link_origin`: where its link was last set from — `mcp` for a token, or
 *   where a person set it. A link set through a token is not offered as
 *   *Join* on a reminder's push: an agent's token, or text an agent read,
 *   would otherwise put an address of its choosing on everybody's lock
 *   screen behind a button. Null when there is no link. The rows from
 *   before take the event's own origin.
 * - `notify_replacing`: a note in place of the person's unread one of the
 *   same kind about the same thing — an event moved, or its link changed,
 *   over and over is one note, not a pile; and pushed again only when the
 *   one it replaces went out more than ten minutes before.
 * - `event_reminder.reminded_at`: the moment of the pass that wrote it, so
 *   no person is reminded of one event twice within fifteen minutes — an
 *   occurrence moved into the next quarter of an hour, over and over, is
 *   not a reminder each time.
 * - `events_to_remind`: one row per event, with its people, read a page at
 *   a time after an id, and only an event that can have an occurrence in
 *   the days asked for where its rule says so — its first day in them, a
 *   daily or weekly rule, a monthly rule whose day is among them, a yearly
 *   one whose month is.
 *
 * Idempotent: every statement can meet what it makes.
 */

alter table event drop constraint if exists event_years;
alter table event add constraint event_years
  check (first_day >= date '1970-01-01' and last_day <= date '2199-12-31');

alter table event add column if not exists link_origin origin_kind;
update event set link_origin = origin where link is not null and link_origin is null;

/* ---------------------------------------------------- a note that replaces */

create or replace function notify_replacing(
  p_workspace uuid, p_ids uuid[], p_actors uuid[], p_reasons notify_reason[],
  p_type object_kind, p_object uuid, p_whats text[], p_ats timestamptz[], p_kind text
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  x record;
  waiting uuid;
  went timestamptz;
begin
  if not is_member(p_workspace) then
    raise exception 'not a member' using errcode = '42501';
  end if;
  if p_kind is null then
    raise exception 'A note that replaces says its kind.' using errcode = '22023';
  end if;
  for x in
    select u.id, u.actor, u.reason, u.what, u.at
    from unnest(p_ids, p_actors, p_reasons, p_whats, p_ats) as u(id, actor, reason, what, at)
    join membership m on m.workspace_id = p_workspace and m.actor_id = u.actor
      and m.deleted_at is null and m.joined_at is not null
  loop
    waiting := null;
    went := null;
    select n.id, n.delivered_at into waiting, went
    from notification n
    where n.actor_id = x.actor and n.workspace_id = p_workspace
      and n.object_type = p_type and n.object_id = p_object and n.kind = p_kind
      and n.read_at is null and n.deleted_at is null
    order by n.created_at desc
    limit 1
    for update;
    if waiting is null then
      insert into notification (id, workspace_id, actor_id, reason, object_type, object_id, what, deliver_after, kind, by_id)
      values (x.id, p_workspace, x.actor, x.reason, p_type, p_object, x.what, x.at, p_kind, current_actor());
    elsif went is not null and went <= now() - interval '10 minutes' then
      /* Gone out a while ago: said again, and pushed again. */
      update notification
      set what = x.what, by_id = current_actor(), created_at = now(), updated_at = now(),
          delivered_at = null, deliver_after = x.at
      where id = waiting;
    else
      /* Not gone out yet, or only just: the words change and nothing more
         is pushed. */
      update notification
      set what = x.what, by_id = current_actor(), created_at = now(), updated_at = now()
      where id = waiting;
    end if;
  end loop;
end $$;
revoke all on function notify_replacing(uuid, uuid[], uuid[], notify_reason[], object_kind, uuid, text[], timestamptz[], text) from public;
grant execute on function notify_replacing(uuid, uuid[], uuid[], notify_reason[], object_kind, uuid, text[], timestamptz[], text) to tracker_app;

/* -------------------------------------------------------------- reminders */

alter table event_reminder add column if not exists reminded_at timestamptz not null default now();
create index if not exists event_reminder_by_person on event_reminder (event_id, actor_id, reminded_at);

/* A day of the month or a month, as a rule keeps it, or null for anything else. */
create or replace function rule_number(p_rule jsonb, p_key text) returns int
language sql immutable set search_path = public, pg_temp as $$
  select case when p_rule->>p_key ~ '^-?[0-9]{1,2}$' then (p_rule->>p_key)::int end
$$;

drop function if exists events_to_remind(date, date);
create or replace function events_to_remind(p_from date, p_to date, p_after uuid, p_limit int)
returns table (
  id uuid, workspace_id uuid, all_day boolean, starts_at timestamptz, ends_at timestamptz,
  starts_on date, ends_on date, time_zone text, repeat jsonb, reminder_minutes int,
  updated_at timestamptz, actor_ids uuid[], actor_zones text[]
)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  /* What no pass can ask for again: an occurrence three days gone, by the
     database's clock — a pass asks only for those ten minutes gone at most. */
  delete from event_reminder r where r.occurs_at < now() - interval '3 days';
  return query
  select e.id, e.workspace_id, e.all_day, e.starts_at, e.ends_at, e.starts_on, e.ends_on, e.time_zone,
         e.repeat, e.reminder_minutes, e.updated_at, people.ids, people.zones
  from event e
  join project p on p.id = e.project_id and p.deleted_at is null and p.archived_at is null and p.calendar
  cross join lateral (
    select array_agg(x.actor_id order by x.actor_id) as ids,
           array_agg(coalesce(u.timezone, 'UTC') order by x.actor_id) as zones
    from unnest(e.participant_ids) as x(actor_id)
    join membership m on m.workspace_id = e.workspace_id and m.actor_id = x.actor_id
      and m.deleted_at is null and m.joined_at is not null
    left join app_user u on u.actor_id = x.actor_id
    where not exists (select 1 from agent g where g.actor_id = x.actor_id)
  ) people
  where e.deleted_at is null and e.reminder_minutes is not null
    and people.ids is not null
    and (p_after is null or e.id > p_after)
    and e.first_day <= p_to
    and (
      e.first_day >= p_from
      or (e.repeat is not null and (
        e.repeat->>'every' in ('day', 'week')
        /* A monthly rule's day among these days — or past the 28th, or the
           last, which a short month moves. */
        or (e.repeat->>'every' = 'month' and (
          rule_number(e.repeat, 'day') is null or rule_number(e.repeat, 'day') = -1
          or rule_number(e.repeat, 'day') >= 28
          or exists (select 1 from generate_series(p_from, p_to, interval '1 day') g
                     where extract(day from g)::int = rule_number(e.repeat, 'day'))))
        /* A yearly rule's month among these days'. */
        or (e.repeat->>'every' = 'year' and (
          rule_number(e.repeat, 'month') is null
          or exists (select 1 from generate_series(p_from, p_to, interval '1 day') g
                     where extract(month from g)::int = rule_number(e.repeat, 'month'))))
        or coalesce(e.repeat->>'every', '') not in ('day', 'week', 'month', 'year'))))
  order by e.id
  limit greatest(p_limit, 1);
end $$;
revoke all on function events_to_remind(date, date, uuid, int) from public, tracker_app;
grant execute on function events_to_remind(date, date, uuid, int) to tracker_worker;
