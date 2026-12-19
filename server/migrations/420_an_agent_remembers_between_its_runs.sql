/*
 * An agent remembers between its runs.
 *
 * 1. `agent_memory`: which document is an agent's memory on a project, one
 *    row per workspace, agent and project. The document is an ordinary
 *    written File of the project; this only names it. Read by whoever is
 *    on the project (the file's own policy still decides whether they read
 *    the file); written by nobody but `agent_memory_keep`.
 *
 * 2. `agent_memory_file(agent, project)`: the document's id, while it is
 *    still one — written, not in the bin, in that project, for the whole
 *    project. A memory trashed, moved or narrowed is forgotten rather than
 *    followed. Not anybody's to call: `agent_memory_here` asks it for a
 *    request, in the asker's own workspace, and answers an id only.
 *
 * 3. `agent_memory_keep(project, file)`: the agent asking, about itself —
 *    an agent of this workspace, connected, not read-only, on the project
 *    — records a document it wrote there as its memory. Only where it has
 *    none, or the one it had stopped being one: a memory is never moved
 *    onto another document while the first still stands.
 *
 * 4. `agent_brief` carries the memory, `{ id, number, name, path }` or
 *    null, and `may_remember` — so a webhook's wake (`agent_delivery_brief`)
 *    and a runner's claim (`my_agent_brief`) say it beside the
 *    instructions, without a change of their own.
 *
 * Rows: none rewritten. Locks: a new table; `agent_brief` replaced in
 * place (its callers keep their grants).
 */

set local lock_timeout = '3s';

/* --------------------------------------------------------- 1. the table */

create table agent_memory (
  workspace_id uuid not null references workspace(id) on delete cascade,
  agent_id uuid not null references actor(id) on delete cascade,
  project_id uuid not null references project(id) on delete cascade,
  /* Deleted for good, the row goes with it, and the next write makes another. */
  file_id uuid not null references file(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (workspace_id, agent_id, project_id)
);
create index agent_memory_file on agent_memory (workspace_id, file_id);

alter table agent_memory enable row level security;

/* Whoever is on the project, in this workspace. The file's own policy says
   whether they read the document it names. */
create policy agent_memory_read on agent_memory for select to tracker_app using (
  workspace_id = current_workspace() and is_member(workspace_id) and in_project(project_id)
);
grant select on agent_memory to tracker_app;

/* ------------------------------------------------- 2. while it is one */

create function agent_memory_file(p_agent uuid, p_project uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select f.id
  from agent_memory m
  join file f on f.id = m.file_id
  where m.agent_id = p_agent and m.project_id = p_project
    and m.workspace_id = (select p.workspace_id from project p where p.id = p_project)
    and f.workspace_id = m.workspace_id and f.project_id = m.project_id
    and f.deleted_at is null and f.audience = 'project' and f.conversation_id is null
    and f.body is not null and f.storage_key is null and f.url is null
$$;
revoke all on function agent_memory_file(uuid, uuid) from public;

/* The same, asked from a request: only in the asker's own workspace. An id,
   never what it says — whoever asks then reads the file under its own
   policy, so a memory they cannot read is one they are not shown. */
create function agent_memory_here(p_agent uuid, p_project uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select agent_memory_file(p_agent, p_project)
  where is_member(current_workspace())
    and exists (select 1 from project p where p.id = p_project and p.workspace_id = current_workspace())
$$;
revoke all on function agent_memory_here(uuid, uuid) from public;
grant execute on function agent_memory_here(uuid, uuid) to tracker_app;

/* ------------------------------------------------------- 3. recording */

create function agent_memory_keep(p_project uuid, p_file uuid) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  me uuid := current_actor();
  ws uuid := current_workspace();
  had uuid;
begin
  if me is null or ws is null or not is_member(ws) then
    return false;
  end if;
  /* An agent of this workspace, connected, that may write. */
  if not exists (
    select 1 from agent g
    where g.actor_id = me and g.workspace_id = ws and g.deleted_at is null
      and g.stopped_at is null and not g.read_only) then
    return false;
  end if;
  /* On the project, which is this workspace's and standing. */
  if not exists (
    select 1 from project_member pm join project p on p.id = pm.project_id
    where pm.project_id = p_project and pm.actor_id = me and pm.deleted_at is null
      and p.workspace_id = ws and p.deleted_at is null) then
    return false;
  end if;
  /* A written document of that project, its own, for the whole project. */
  if not exists (
    select 1 from file f
    where f.id = p_file and f.workspace_id = ws and f.project_id = p_project and f.author_id = me
      and f.deleted_at is null and f.audience = 'project' and f.conversation_id is null
      and f.body is not null and f.storage_key is null and f.url is null) then
    return false;
  end if;
  /* Never moved off a memory that still stands. */
  had := agent_memory_file(me, p_project);
  if had is not null then
    return had = p_file;
  end if;
  insert into agent_memory (workspace_id, agent_id, project_id, file_id)
  values (ws, me, p_project, p_file)
  on conflict (workspace_id, agent_id, project_id)
    do update set file_id = excluded.file_id, created_at = now();
  return true;
end $$;
revoke all on function agent_memory_keep(uuid, uuid) from public;
grant execute on function agent_memory_keep(uuid, uuid) to tracker_app;

/* ------------------------------------------------------------ 4. brief */

/* As migration 391 wrote it, with the memory: the document while it is one,
   on a project the agent is on, and whether it may write one there. */
create or replace function agent_brief(p_agent uuid, p_kind text, p_object uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  project uuid;
  ws text;
  slug text;
  words text;
  reads boolean;
  docs jsonb := '[]'::jsonb;
  mem jsonb;
  on_it boolean := false;
begin
  select g.instructions, g.read_only into words, reads from agent g where g.actor_id = p_agent and g.deleted_at is null;
  project := case p_kind
    when 'task' then (select t.project_id from task t where t.id = p_object)
    when 'post' then (select p.project_id from post p where p.id = p_object)
    when 'file' then (select f.project_id from file f where f.id = p_object)
    when 'conversation' then (select c.project_id from conversation c where c.id = p_object)
  end;
  if project is not null and exists (
    select 1 from project_member pm
    where pm.project_id = project and pm.actor_id = p_agent and pm.deleted_at is null) then
    on_it := true;
    select w.slug::text, pr.slug::text into ws, slug
    from project pr join workspace w on w.id = pr.workspace_id where pr.id = project;
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', d.id, 'number', d.number, 'name', d.name, 'about', d.about, 'main', d.main,
             'path', '/' || ws || '/' || slug || '/files/' || d.number)), '[]'::jsonb)
      into docs
    from agent_docs(project) d;
    select jsonb_build_object('id', f.id, 'number', f.number, 'name', f.name,
                              'path', '/' || ws || '/' || slug || '/files/' || f.number)
      into mem
    from file f where f.id = agent_memory_file(p_agent, project);
  end if;
  return jsonb_build_object(
    'instructions', words,
    'for_agents', (select e - 'about' - 'main' from jsonb_array_elements(docs) e where (e->>'main')::boolean limit 1),
    'agent_skills', coalesce((select jsonb_agg(e - 'main') from jsonb_array_elements(docs) e where not (e->>'main')::boolean), '[]'::jsonb),
    'memory', mem,
    'may_remember', on_it and reads is not true);
end $$;
revoke all on function agent_brief(uuid, text, uuid) from public;
