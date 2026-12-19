/*
 * What an independent review of the shared base and Trello's import found.
 *
 * - A file import whose browser went away held its project and the
 *   workspace for a week, and only its starter could end it. Now it is
 *   paused after ten minutes without a page — its doors refuse until its
 *   owner presses Go on with the same file — it holds its project only
 *   while pages come, it is ended half an hour after its last page, and
 *   any owner of the workspace may stop it.
 * - A number somebody took in a project taken up again was passed over in
 *   silence: the numbers are kept (`taken`) and counted.
 * - The person's imports of every source come from a door of their own,
 *   `imports_here()`, so the old list keeps the three sources the apps in
 *   people's hands decode.
 */

/* Ten minutes without a page: a file import waits for its owner. */
create function import_paused(p_source text, p_last timestamptz, p_created timestamptz) returns boolean
language sql stable set search_path = public as $$
  select import_from_file(p_source) and coalesce(p_last, p_created) < now() - interval '10 minutes'
$$;
grant execute on function import_paused(text, timestamptz, timestamptz) to tracker_app, tracker_worker;

/* A project is held — no task numbered by hand — while its import runs;
   a file import's only while its pages come. A paused one holds nothing:
   the numbers its pages need are reserved above the counter already. */
create or replace function project_importing(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from project p join linear_import i on i.id = p.import_id
    where p.id = p_project and i.state = 'running'
      and not import_paused(i.source, i.last_turn_at, i.created_at)
  )
$$;

/* Stopped by whoever started it, or by any owner of the workspace: a
   starter who left or was stepped down leaves nobody else able to. */
create or replace function linear_import_stop(p_id uuid) returns boolean
language plpgsql volatile security definer set search_path = public as $$
begin
  update linear_import
  set state = 'failed', error = 'Stopped.', key_enc = null, finished_at = now()
  where id = p_id and state = 'running' and workspace_id = current_workspace()
    and (actor_id = current_actor() or role_in(current_workspace()) = 'owner');
  if not found then
    return false;
  end if;
  perform import_logged(p_id, 'import.stop');
  return true;
end $$;

/* A file import half an hour without a page has ended: what came stays,
   and the same file chosen again goes on from there in a new import. */
create function import_lapsed_where(p_workspace uuid) returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  n int := 0;
  r record;
begin
  for r in
    update linear_import
    set state = 'failed', finished_at = now(),
        error = 'Paused for half an hour, so it ended. Choose the same file to go on.'
    where state = 'running' and import_from_file(source)
      and (p_workspace is null or workspace_id = p_workspace)
      and coalesce(last_turn_at, created_at) < now() - interval '30 minutes'
    returning id
  loop
    perform import_logged(r.id, 'import.end');
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function import_lapsed_where(uuid) from public;

/* Asked by the doors of the session's workspace before they look. */
create function import_files_lapse() returns integer
language sql volatile security definer set search_path = public as $$
  select import_lapsed_where(current_workspace())
$$;
revoke execute on function import_files_lapse() from public;
grant execute on function import_files_lapse() to tracker_app;

create or replace function linear_imports_clear() returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  n int := 0;
  r record;
begin
  n := import_lapsed_where(null);
  for r in
    update linear_import
    set state = 'failed', key_enc = null, finished_at = now(), error = coalesce(error, 'stopped')
    where state = 'running' and not import_from_file(source) and created_at < now() - interval '1 day'
    returning id
  loop
    perform import_logged(r.id, 'import.end');
    n := n + 1;
  end loop;
  return n;
end $$;

/* The numbers a page could not keep, because a task here had them. */
alter table linear_import add column taken jsonb not null default '[]';
grant select (taken) on linear_import to tracker_app;

create function import_taken_add(p_id uuid, p_numbers int[]) returns void
language sql volatile security definer set search_path = public as $$
  update linear_import i
  set taken = (select coalesce(jsonb_agg(n order by n), '[]'::jsonb)
               from (select distinct n from (
                       select (jsonb_array_elements_text(i.taken))::int as n
                       union all select unnest(p_numbers)) a
                     order by n limit 200) b)
  where i.id = p_id and i.state = 'running'
    and i.workspace_id = current_workspace() and i.actor_id = current_actor()
$$;
revoke execute on function import_taken_add(uuid, int[]) from public;
grant execute on function import_taken_add(uuid, int[]) to tracker_app;

/* The person's imports, from any source, and — for an owner — one running
   in the workspace that somebody else started, so it can be stopped. */
create function imports_here() returns table (
  id uuid, source text, teams jsonb, progress jsonb, state text, error text,
  created_at timestamptz, finished_at timestamptz, report jsonb, options jsonb,
  paused boolean, taken jsonb, people jsonb, mine boolean
)
language sql stable security definer set search_path = public as $$
  select i.id, i.source, i.teams, i.progress, i.state, i.error, i.created_at, i.finished_at,
         i.report, i.options,
         i.state = 'running' and import_paused(i.source, i.last_turn_at, i.created_at),
         i.taken,
         case when i.actor_id = current_actor() then i.people else '{}'::jsonb end,
         i.actor_id = current_actor()
  from linear_import i
  where i.workspace_id = current_workspace()
    and (i.actor_id = current_actor() or (i.state = 'running' and role_in(current_workspace()) = 'owner'))
  order by i.created_at desc
  limit 5
$$;
revoke execute on function imports_here() from public;
grant execute on function imports_here() to tracker_app;
