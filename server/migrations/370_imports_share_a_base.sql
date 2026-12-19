/*
 * What every import shares, before Plane, ClickUp, Trello, Notion and
 * Confluence come.
 *
 * - The eight sources, at once, so no two builders edit the check.
 * - Who's who: `people`, the source's key for a person → an actor here,
 *   paired by the owner by hand. Checked again by the doors as they write.
 * - `options` — Bring attachments, Bring archived cards — as chosen on the
 *   start.
 * - `report`, what came and what did not, counted as it is written.
 * - An import read from a file (Trello's, Notion's) holds no key: the
 *   browser sends its pages, and the worker never claims it (the claim asks
 *   for a key). `fingerprint` says which file it was, so a paused one goes
 *   on only from the same file; `last_turn_at` is when its last page came.
 * - Logged: `import.stop` and `import.end` written beside the change that
 *   makes them, `import.start` by the door that starts one; read in the
 *   audit log beside the integrations.
 */
alter table linear_import drop constraint if exists linear_import_source_check;
alter table linear_import add constraint linear_import_source_check
  check (source in ('linear', 'jira', 'asana', 'plane', 'clickup', 'trello', 'notion', 'confluence'));

alter table linear_import
  add column people jsonb not null default '{}',
  add column options jsonb not null default '{}',
  add column report jsonb not null default '{}',
  add column fingerprint text check (fingerprint is null or fingerprint ~ '^[0-9a-f]{64}$');
grant select (people, options, report, fingerprint, last_turn_at) on linear_import to tracker_app;

/* The sources read in the browser. One place, so a new one is a line. */
create function import_from_file(p_source text) returns boolean
language sql immutable set search_path = public as $$
  select p_source in ('trello', 'notion')
$$;
grant execute on function import_from_file(text) to tracker_app, tracker_worker;

/* The worker's claim says what was chosen too — Bring attachments off is
   nothing fetched. Never a file import: it holds no key, and its pages
   are its starter's browser's to send. */
drop function linear_import_claim();
create function linear_import_claim() returns table (
  id uuid, workspace_id uuid, actor_id uuid, key_enc text, teams jsonb, progress jsonb, source text, options jsonb
)
language sql volatile security definer set search_path = public as $$
  update linear_import i set claimed_at = now()
  where i.id = (
    select w.id from linear_import w
    where w.state = 'running' and w.key_enc is not null and not import_from_file(w.source)
      and (w.claimed_at is null or w.claimed_at < now() - interval '10 minutes')
    order by coalesce(w.last_turn_at, w.created_at)
    limit 1
    for update skip locked
  )
  returning i.id, i.workspace_id, i.actor_id, i.key_enc, i.teams, i.progress, i.source, i.options
$$;
revoke execute on function linear_import_claim() from public, tracker_app;
grant execute on function linear_import_claim() to tracker_worker;

/* A line of the audit log about an import, as whoever started it: the
   source, what came and why it ended. Never a key, never a file's words. */
create function import_logged(p_id uuid, p_action text) returns void
language sql volatile security definer set search_path = public as $$
  insert into activity_event (id, workspace_id, project_id, actor_id, action, origin, meta)
  select gen_random_uuid(), i.workspace_id, null, i.actor_id, p_action, 'web',
         jsonb_strip_nulls(jsonb_build_object('import_id', i.id, 'source', i.source, 'report', i.report, 'error', i.error))
  from linear_import i where i.id = p_id
$$;
revoke execute on function import_logged(uuid, text) from public;

/* Ended, either way, and the key with it — and said in the log. */
create or replace function linear_import_finish(p_id uuid, p_error text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  update linear_import
  set state = case when p_error is null then 'done' else 'failed' end,
      error = p_error, key_enc = null, finished_at = now()
  where id = p_id and state = 'running';
  if found then
    perform import_logged(p_id, 'import.end');
  end if;
end $$;

create or replace function linear_import_stop(p_id uuid) returns boolean
language plpgsql volatile security definer set search_path = public as $$
begin
  update linear_import
  set state = 'failed', error = 'Stopped.', key_enc = null, finished_at = now()
  where id = p_id and state = 'running'
    and actor_id = current_actor() and workspace_id = current_workspace();
  if not found then
    return false;
  end if;
  perform import_logged(p_id, 'import.stop');
  return true;
end $$;

/* An API import left running past a day is ended, key and all. A file
   import waits for its file: paused a week, it ends and says so. */
create or replace function linear_imports_clear() returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  n int := 0;
  r record;
begin
  for r in
    update linear_import
    set state = 'failed', key_enc = null, finished_at = now(),
        error = case when import_from_file(source) then 'Paused for seven days, so it ended.'
                     else coalesce(error, 'stopped') end
    where state = 'running' and (
      (not import_from_file(source) and created_at < now() - interval '1 day')
      or (import_from_file(source) and coalesce(last_turn_at, created_at) < now() - interval '7 days'))
    returning id
  loop
    perform import_logged(r.id, 'import.end');
    n := n + 1;
  end loop;
  return n;
end $$;

/*
 * What came, added to as it comes: each key a count. Asked by the doors
 * the import writes through — as the import's token or its starter's
 * session — so only a running import of the person's own, here.
 */
create function import_report_add(p_id uuid, p_add jsonb) returns void
language sql volatile security definer set search_path = public as $$
  update linear_import i set report = (
    select coalesce(jsonb_object_agg(k, coalesce((i.report->>k)::bigint, 0) + coalesce((p_add->>k)::bigint, 0)), '{}'::jsonb)
    from (select jsonb_object_keys(i.report) as k union select jsonb_object_keys(p_add)) ks)
  where i.id = p_id and i.state = 'running'
    and i.workspace_id = current_workspace() and i.actor_id = current_actor()
    and jsonb_typeof(p_add) = 'object'
$$;
revoke execute on function import_report_add(uuid, jsonb) from public;
grant execute on function import_report_add(uuid, jsonb) to tracker_app;

/* A file import's page came: when, and how far, from the starter's own
   browser. Only their own, running, read from a file. */
create function import_file_touch(p_id uuid, p_progress jsonb) returns boolean
language plpgsql volatile security definer set search_path = public as $$
begin
  update linear_import
  set last_turn_at = now(), progress = coalesce(p_progress, progress)
  where id = p_id and state = 'running' and import_from_file(source)
    and workspace_id = current_workspace() and actor_id = current_actor();
  return found;
end $$;
revoke execute on function import_file_touch(uuid, jsonb) from public;
grant execute on function import_file_touch(uuid, jsonb) to tracker_app;

/* And its last page: done, said in the log. */
create function import_file_end(p_id uuid) returns boolean
language plpgsql volatile security definer set search_path = public as $$
begin
  update linear_import set state = 'done', finished_at = now()
  where id = p_id and state = 'running' and import_from_file(source)
    and workspace_id = current_workspace() and actor_id = current_actor();
  if not found then
    return false;
  end if;
  perform import_logged(p_id, 'import.end');
  return true;
end $$;
revoke execute on function import_file_end(uuid) from public;
grant execute on function import_file_end(uuid) to tracker_app;

/* ------------------------------------------------------------- the audit log

   `import.start`, `import.stop` and `import.end` beside the integrations —
   otherwise the index and the page as migration 273 wrote them. */
drop index if exists activity_audit;
create index activity_audit on activity_event (workspace_id, at desc, id desc)
  where action in (
    'people.remove', 'people.leave', 'people.rights',
    'project.member.add', 'project.member.remove', 'project.member.rights', 'project.leave',
    'workspace.settings',
    'project.delete', 'project.restore',
    'slack.connect', 'slack.disconnect', 'github.install', 'github.remove',
    'agent.connect', 'agent.disconnect', 'webhook.create', 'webhook.remove',
    'webhook.update', 'agent.reach',
    'import.start', 'import.stop', 'import.end'
  );

create or replace function audit_page(p_kinds text[], p_who uuid, p_at timestamptz, p_id uuid, p_limit int)
returns table (
  id uuid, kind text, at timestamptz, ip text, user_agent text, meta jsonb, origin text,
  actor_id uuid, actor_name text, subject_id uuid, subject_name text,
  project_id uuid, project_name text
)
language sql stable security definer set search_path = public, pg_temp as $$
  with here as (
    select current_workspace() as ws where role_in(current_workspace()) = 'owner'
  ),
  lines as (
    (select s.id, s.kind, s.at, s.ip, s.user_agent, s.meta, null::text as origin, s.actor_id,
            null::uuid as project_id
     from security_event s, here
     where s.workspace_id = here.ws
       and (p_kinds is null or s.kind = any(p_kinds))
       and (p_who is null or s.actor_id = p_who
            or s.meta->>'actor_id' = p_who::text or s.meta->>'to' = p_who::text)
       and (p_at is null or s.at <= p_at)
       and (p_at is null or (s.at, s.id) < (p_at, p_id))
     order by s.at desc, s.id desc
     limit p_limit)
    union all
    (select a.id, a.action, a.at, null, null, a.meta, a.origin::text, a.actor_id, a.project_id
     from activity_event a, here
     where a.workspace_id = here.ws
       and a.action in (
         'people.remove', 'people.leave', 'people.rights',
         'project.member.add', 'project.member.remove', 'project.member.rights', 'project.leave',
         'workspace.settings',
         'project.delete', 'project.restore',
         'slack.connect', 'slack.disconnect', 'github.install', 'github.remove',
         'agent.connect', 'agent.disconnect', 'webhook.create', 'webhook.remove',
         'webhook.update', 'agent.reach',
         'import.start', 'import.stop', 'import.end'
       )
       and (p_kinds is null or a.action = any(p_kinds))
       and (p_who is null or a.actor_id = p_who or a.meta->>'actor_id' = p_who::text)
       and (p_at is null or a.at <= p_at)
       and (p_at is null or (a.at, a.id) < (p_at, p_id))
     order by a.at desc, a.id desc
     limit p_limit)
  )
  select l.id, l.kind, l.at, l.ip, l.user_agent, l.meta, l.origin,
         l.actor_id, who.name,
         them.id, them.name,
         l.project_id, pr.name
  from (select * from lines order by at desc, id desc limit p_limit) l
  left join actor who on who.id = l.actor_id
  left join actor them on them.id = case
      when coalesce(l.meta->>'actor_id', l.meta->>'to') ~ '^[0-9a-f-]{36}$'
      then coalesce(l.meta->>'actor_id', l.meta->>'to')::uuid end
  left join project pr on pr.id = l.project_id
  order by l.at desc, l.id desc
$$;
revoke all on function audit_page(text[], uuid, timestamptz, uuid, int) from public;
grant execute on function audit_page(text[], uuid, timestamptz, uuid, int) to tracker_app;
