/*
 * An event — the fifth entity.
 *
 * The design said four, and that a new feature becomes a property of one of
 * them; we overruled it on 1 December 2026: a meeting has a time,
 * people and a place to join, and none of the four holds that without
 * bending. So it is its own row, in a project, as a task is.
 *
 * - `event`: a name, a start and an end (two moments and their zone, or two
 *   dates for an all-day one), the people it is for, a link, a repeat (the
 *   task's rule, its occurrences worked out when it is read), and notes.
 *   Numbered off the project's counter that posts and files share. Soft
 *   deleted, as everything is; the clear-out takes it with the rest.
 * - `first_day` and `last_day`, its days in its own zone, kept by a trigger
 *   for the read by days, which is the calendar's.
 * - Read by whoever can see its project, in this session's workspace; made
 *   by its author; changed under the same policy, a trigger keeping it in
 *   its project and its name on its author. Who may make, change and delete
 *   one is `can()`'s (`event.create`, `content.edit.*`, `event.delete`); the
 *   rows hold the floor under it.
 * - What reads objects for somebody learns the kind: `may_read` (who a note
 *   may go to), `token_reaches` (what a limited token's socket hears),
 *   `search_events`, and the project's clear-out.
 *
 * Idempotent: every statement can meet what it makes.
 */

create table if not exists event (
  id uuid primary key,
  workspace_id uuid not null references workspace(id) on delete cascade,
  project_id uuid not null references project(id) on delete cascade,
  number int not null,
  author_id uuid not null references actor(id),
  title text not null check (char_length(title) between 1 and 300),
  body jsonb,
  said text generated always as (words_of(body)) stored,
  all_day boolean not null default false,
  starts_at timestamptz,
  ends_at timestamptz,
  starts_on date,
  ends_on date,
  time_zone text not null check (char_length(time_zone) between 1 and 64),
  first_day date not null,
  last_day date not null,
  link text check (
    link is null
    or (char_length(link) <= 2000 and link ~* '^https?://[^[:space:]/?#@]+([/?#][^[:space:]]*)?$')),
  participant_ids uuid[] not null default '{}' check (cardinality(participant_ids) <= 100),
  repeat jsonb check (repeat is null or (jsonb_typeof(repeat) = 'object' and coalesce(repeat->>'from', 'due') <> 'done')),
  origin origin_kind not null default 'web',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references actor(id),
  constraint event_times check (
    (all_day and starts_on is not null and ends_on is not null and starts_at is null and ends_at is null
       and ends_on >= starts_on)
    or (not all_day and starts_at is not null and ends_at is not null and starts_on is null and ends_on is null
       and ends_at >= starts_at)),
  constraint event_length check (last_day >= first_day and last_day - first_day < 366)
);

/* A project's events by the days they are on — the calendar's read. */
create index if not exists event_by_day on event (workspace_id, project_id, first_day, id) where deleted_at is null;
/* The ones that repeat, which are on days long after their first: read
   apart, so the read of a month is not a read of every past event. */
create index if not exists event_repeating on event (workspace_id, project_id, first_day, id)
  where deleted_at is null and repeat is not null;
/* The project's number, once — `/events/12`. */
create unique index if not exists event_number on event (workspace_id, project_id, number);
/* Who it is for — My Tasks' calendar. */
create index if not exists event_by_participant on event using gin (participant_ids) where deleted_at is null;
/* Found by its name and its notes, from three letters. */
create index if not exists event_title_trgm on event using gin (title gin_trgm_ops) where deleted_at is null;
create index if not exists event_said_trgm on event using gin (said gin_trgm_ops) where deleted_at is null;

drop trigger if exists event_number_in_project on event;
create trigger event_number_in_project before insert on event
  for each row execute function number_in_project();

drop trigger if exists touch on event;
create trigger touch before update on event
  for each row execute function touch_updated_at();

/*
 * Its days in its own zone, and the zone a real one. The server asks the
 * platform's `Intl` first; this is the floor under it, for whatever writes a
 * row next. An unknown zone is `22023`, which the server answers as `400`.
 * And its project is its workspace's: the policies say the session's, and
 * this says the row's two agree for whoever writes it.
 */
create or replace function event_days() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  begin
    perform now() at time zone new.time_zone;
  exception when others then
    raise exception 'Not a time zone: %', new.time_zone using errcode = '22023';
  end;
  if new.all_day then
    new.first_day := new.starts_on;
    new.last_day := new.ends_on;
  else
    new.first_day := (new.starts_at at time zone new.time_zone)::date;
    new.last_day := greatest(new.first_day, (new.ends_at at time zone new.time_zone)::date);
  end if;
  if tg_op = 'INSERT' and not exists (
    select 1 from project p where p.id = new.project_id and p.workspace_id = new.workspace_id) then
    raise exception 'An event is in its own workspace''s project.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists event_days on event;
create trigger event_days before insert or update of all_day, starts_at, ends_at, starts_on, ends_on, time_zone, first_day, last_day
  on event for each row execute function event_days();

/*
 * An event stays where it was made, under the name of who made it, with
 * its number: a change that moved it to another project would be a way
 * into a project through one the writer can see. Asked of every writer —
 * a definer or the table's owner acting for somebody included.
 */
create or replace function event_stays() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.project_id is distinct from old.project_id
     or new.author_id is distinct from old.author_id
     or new.number is distinct from old.number
     or new.created_at is distinct from old.created_at then
    raise exception 'An event stays in its project, under its author.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists event_stays on event;
create trigger event_stays before update on event
  for each row execute function event_stays();

/*
 * Whoever is newly named on it is somebody on its project, or the
 * workspace's owner, who is on all of them — and not a feedback page's
 * actor. The server asks first (`assigneesBelong`); this is the floor. Only
 * the names added: somebody taken off the project since keeps their place
 * on an event until somebody takes them off it, as an assignee does.
 * A definer, bounded by the row's own workspace, since a member's policies
 * do not show every membership.
 */
create or replace function event_people_belong(p_workspace uuid, p_project uuid, p_ids uuid[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select (current_workspace() is null or p_workspace = current_workspace())
    and exists (select 1 from project pr where pr.id = p_project and pr.workspace_id = p_workspace)
    and coalesce((
      select bool_and(exists (
        select 1 from membership m
        where m.workspace_id = p_workspace and m.actor_id = x
          and m.deleted_at is null and m.joined_at is not null
          and not exists (select 1 from feedback_page f where f.actor_id = m.actor_id)
          and (m.role = 'owner' or exists (
            select 1 from project_member pm
            where pm.project_id = p_project and pm.actor_id = m.actor_id and pm.deleted_at is null))))
      from unnest(p_ids) x), true)
$$;
revoke all on function event_people_belong(uuid, uuid, uuid[]) from public;
grant execute on function event_people_belong(uuid, uuid, uuid[]) to tracker_app;

create or replace function event_people() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  added uuid[];
begin
  select coalesce(array_agg(x), '{}') into added
  from unnest(new.participant_ids) x
  where tg_op = 'INSERT' or not (x = any(old.participant_ids));
  if cardinality(added) > 0 and not event_people_belong(new.workspace_id, new.project_id, added) then
    raise exception 'Somebody named on the event is not on its project.' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists event_people on event;
create trigger event_people before insert or update of participant_ids on event
  for each row execute function event_people();

/* ------------------------------------------------------ who reads, who writes */

alter table event enable row level security;

/* Whoever can see its project, in this session's workspace. */
drop policy if exists ev_read on event;
create policy ev_read on event for select to tracker_app using (
  workspace_id = current_workspace()
  and project_id in (select visible_projects()));

/* Made by its author, in a project they can see, in this workspace. Who
   may make one at all is `event.create`, asked by the endpoint. */
drop policy if exists ev_write on event;
create policy ev_write on event for insert to tracker_app with check (
  workspace_id = current_workspace()
  and project_id in (select visible_projects())
  and author_id = current_actor());

/* Changed — and deleted, which is a change — under the same bound, before
   and after; `event_stays` keeps it in its project. Whose it is to change
   is `can()`'s, asked by the endpoint. */
drop policy if exists ev_update on event;
create policy ev_update on event for update to tracker_app
  using (workspace_id = current_workspace() and project_id in (select visible_projects()))
  with check (workspace_id = current_workspace() and project_id in (select visible_projects()));

/* No delete: nothing is deleted but by the clear-out. */
grant select, insert, update on event to tracker_app;

/* ------------------------------------------------------- what reads objects */

/*
 * Whether this person may read the thing — who a note may go to. As 320 had
 * it, and an event: its project's, in its workspace, while it stands.
 */
create or replace function may_read(p_actor uuid, p_kind object_kind, p_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  asker text := current_setting('app.actor_id', true);
  ws uuid;
  ok boolean := false;
begin
  select coalesce(
    (select workspace_id from task where p_kind = 'task' and id = p_id),
    (select workspace_id from post where p_kind = 'post' and id = p_id),
    (select workspace_id from file where p_kind = 'file' and id = p_id),
    (select workspace_id from event where p_kind = 'event' and id = p_id)
  ) into ws;
  if ws is null or not is_member(ws) or (current_workspace() is not null and ws <> current_workspace()) then
    return false;
  end if;
  perform set_config('app.actor_id', p_actor::text, true);
  begin
    if p_kind = 'task' then
      select exists (
        select 1 from task t
        where t.id = p_id and t.deleted_at is null
          and t.project_id in (select visible_projects())
      ) into ok;
    elsif p_kind = 'post' then
      select exists (
        select 1 from post x
        where x.id = p_id and x.deleted_at is null
          and x.project_id in (select visible_projects())
          and (x.audience = 'project' or x.author_id = p_actor)
      ) into ok;
    elsif p_kind = 'file' then
      select exists (
        select 1 from file f
        where f.id = p_id and f.deleted_at is null
          and (f.project_id is null or f.project_id in (select visible_projects()))
          and (f.conversation_id is null or f.conversation_id in (select visible_conversations()))
          and (f.audience = 'project' or f.author_id = p_actor
               or (f.audience = 'chosen' and chosen_for(f.id, f.workspace_id)))
          and (f.held_by is null or f.author_id = p_actor or file_held_open(f.held_by))
      ) into ok;
    elsif p_kind = 'event' then
      /* As `ev_read` has it. Asked before a cancellation is written, so a
         note that it is cancelled goes to who could see it. */
      select exists (
        select 1 from event e
        where e.id = p_id and e.deleted_at is null
          and e.workspace_id = ws
          and e.project_id in (select visible_projects())
      ) into ok;
    end if;
    ok := ok and exists (select 1 from membership m where m.workspace_id = ws
                           and m.actor_id = p_actor and m.deleted_at is null and m.joined_at is not null);
  exception when others then
    perform set_config('app.actor_id', coalesce(asker, ''), true);
    raise;
  end;
  perform set_config('app.actor_id', coalesce(asker, ''), true);
  return ok;
end
$$;

/* What a limited token's socket hears of: an event's project, as the rest. */
create or replace function token_reaches(p_type object_kind, p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select (select token_projects()) is null or coalesce((
    case p_type
      when 'task' then (select x.project_id from task x where x.id = p_id)
      when 'post' then (select x.project_id from post x where x.id = p_id)
      when 'file' then (select x.project_id from file x where x.id = p_id)
      when 'event' then (select x.project_id from event x where x.id = p_id)
      when 'conversation' then (select x.project_id from conversation x where x.id = p_id)
      when 'message' then (select cv.project_id from message m join conversation cv on cv.id = m.conversation_id where m.id = p_id)
      when 'project' then p_id
    end
  ) = any ((select token_projects())::uuid[]), false)
$$;

/*
 * Events found by name, or by their notes from three letters — the palette.
 * As `search_tasks`: this workspace, what the asker can see, in the query,
 * so the trigram indexes are used under row-level security.
 */
create or replace function search_events(p_q text, p_project uuid)
returns table (id uuid, number integer, project_id uuid, title text, created_at timestamptz, snippet text)
language sql stable security definer set search_path = public, pg_temp as $$
  with q as (select '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%' as l)
  select e.id, e.number, e.project_id, e.title, e.created_at,
         case when e.title ilike q.l then null
              else substr(e.said, greatest(1, strpos(lower(e.said), lower(p_q)) - 32), 96) end
  from event e, q
  where e.workspace_id = current_workspace()
    and e.project_id in (select visible_projects())
    and e.deleted_at is null
    and (e.title ilike q.l or (length(p_q) >= 3 and e.said ilike q.l))
    and (p_project is null or e.project_id = p_project)
  order by e.title ilike q.l desc, e.created_at desc
  limit 20
$$;
revoke all on function search_events(text, uuid) from public;
grant execute on function search_events(text, uuid) to tracker_app;

/*
 * A project gone for good takes its events, and what hangs off them — as
 * 318 had it, with the events among its things.
 */
create or replace function purge_project_rows(p uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  rooms uuid[];
  tasks uuid[];
  things uuid[];
  links uuid[];
begin
  select coalesce(array_agg(id), '{}') into rooms from conversation where project_id = p;
  select coalesce(array_agg(id), '{}') into tasks from task where project_id = p;
  select coalesce(array_agg(id), '{}') into links from github_link where project_id = p;
  things := tasks || rooms
    || coalesce((select array_agg(id) from post where project_id = p), '{}')
    || coalesce((select array_agg(id) from file where project_id = p or conversation_id = any(rooms)), '{}')
    || coalesce((select array_agg(id) from event where project_id = p), '{}');

  delete from github_pull_task where project_id = p or task_id = any(tasks);
  delete from github_comment
  where project_id = p
     or comment_id in (select id from comment where project_id = p or object_id = any(things));
  delete from github_issue where project_id = p or task_id = any(tasks) or link_id = any(links);
  delete from github_pull where project_id = p or link_id = any(links);
  delete from github_out where project_id = p;
  delete from github_link where id = any(links);

  delete from message where conversation_id = any(rooms);
  delete from conversation_member where conversation_id = any(rooms);
  delete from task_label where task_id = any(tasks) or label_id in (select id from label where project_id = p);
  delete from time_entry where project_id = p;
  delete from comment where project_id = p or object_id = any(things);
  delete from subscription where object_id = any(things);
  delete from notification where object_id = any(things);
  delete from object_link where from_id = any(things) or to_id = any(things);
  delete from sidebar_place where object_id = p or object_id = any(rooms);
  delete from activity_event where project_id = p or object_id = any(things);
  delete from event where project_id = p;
  delete from task where project_id = p;
  delete from file where project_id = p or conversation_id = any(rooms);
  delete from conversation where id = any(rooms);
  delete from task_list where project_id = p;
  delete from cycle where project_id = p;
  delete from label where project_id = p;
  delete from post where project_id = p;
  delete from project_member where project_id = p;
  update invite set project_ids = array_remove(project_ids, p) where p = any(project_ids);
  delete from project where id = p;
end $$;
