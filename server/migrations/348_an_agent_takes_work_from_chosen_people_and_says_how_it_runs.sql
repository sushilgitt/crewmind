/*
 * An agent's settings.
 *
 * 1. Chosen people. A third answer to whom an agent takes work from,
 *    beside Only me (`connector`) and Everyone on its projects (`project`):
 *    `people`, its connector's side and the people its manager picked, as
 *    rows of `agent_work_giver`. Somebody picked counts while they are in the workspace and
 *    on one of the agent's projects, read live each time; leaving the
 *    workspace takes them off the list (the trigger below), and leaving its
 *    projects drops them at the next save. The connector is always its side
 *    and never a row. An agent on the
 *    list counts only while it takes work from its own connector alone and
 *    that connector is on the list too — anybody who could reach a wider
 *    agent would reach this one through it, the rule Only me already has
 *    (migration 342). `agent_takes_from` asks it on the rows, for every
 *    trigger of migration 341.
 *
 * 2. How it runs, for an agent reached by a runner: the CLI (`claude`
 *    unless said), the model and thinking (none: the CLI's own), how many
 *    runs at once (8), and a description of what it is for. Values the
 *    server picks among, never a flag or a path: the CLI a word, the model
 *    an id that starts with a letter or a digit, thinking one of four.
 *    Written by `agent_runtime`, which asks `agent_may_be_managed`, as
 *    every other change to an agent does. The claim answers them (`run.agent`)
 *    and holds the agent to its concurrency: a run is not taken while as
 *    many run as it allows.
 *
 * 3. What a runner's CLIs have on the machine: the names of their skills
 *    and MCP servers, said in the hello and kept with its presence. Names,
 *    kinds and where they come from; the application caps their count and
 *    length.
 *
 * 4. A run's CLI is a word of the server's list rather than one of two: a
 *    runner may run more than Claude Code and Codex.
 *
 * Rows: none rewritten. New columns have constant defaults, so no table is
 * rewritten either. Locks: ACCESS EXCLUSIVE on `agent`, `agent_runner` and
 * `agent_run` for their new columns and checks, and SHARE ROW EXCLUSIVE on
 * `membership` for its trigger, each until this file commits.
 */

set local lock_timeout = '3s';

/* ------------------------------------------------------- 1. chosen people */

alter table agent drop constraint agent_takes_work_from_check;
alter table agent add constraint agent_takes_work_from_check check (takes_work_from in ('connector', 'project', 'people'));

create table agent_work_giver (
  workspace_id uuid not null references workspace(id) on delete cascade,
  agent_id uuid not null references actor(id) on delete cascade,
  actor_id uuid not null references actor(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (workspace_id, agent_id, actor_id),
  check (agent_id <> actor_id)
);
/* Asked by the giver: which agents have me on their list. */
create index agent_work_giver_by_giver on agent_work_giver (workspace_id, actor_id);

alter table agent_work_giver enable row level security;
/* Read by the workspace, as the agent row is; written only by
   `agent_work_givers`, below. */
create policy awg_read on agent_work_giver for select to tracker_app using (
  workspace_id = current_workspace() and is_member(workspace_id));
grant select on agent_work_giver to tracker_app;

/* Whether this giver is on this agent's list, still in its workspace and
   still on one of its projects — asked of the rows each time, never of a
   list copied when it was saved. */
create function agent_picked(p_agent uuid, p_workspace uuid, p_giver uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from agent_work_giver w
    join membership m on m.workspace_id = w.workspace_id and m.actor_id = w.actor_id and m.deleted_at is null
    where w.workspace_id = p_workspace and w.agent_id = p_agent and w.actor_id = p_giver
      and exists (
        select 1 from project_member a
        join project_member b on b.project_id = a.project_id and b.actor_id = w.actor_id and b.deleted_at is null
        where a.actor_id = p_agent and a.deleted_at is null))
$$;
revoke all on function agent_picked(uuid, uuid, uuid) from public;
/* The application asks the same question of the same rows, so that what
   counts is said once. */
grant execute on function agent_picked(uuid, uuid, uuid) to tracker_app;

/*
 * 342's, and Chosen people: its connector's side as Only me has it, or
 * somebody picked — a person, or an agent that takes work from its own
 * connector alone and whose connector is picked too.
 */
create or replace function agent_takes_from(p_agent uuid, p_giver uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (
    select 1 from agent g
    where g.actor_id = p_agent and g.deleted_at is null and g.takes_work_from in ('connector', 'people')
      and p_giver is distinct from g.actor_id
      and p_giver is distinct from g.created_by
      and not exists (
        select 1 from agent o
        where o.actor_id = p_giver and o.deleted_at is null
          and o.workspace_id = g.workspace_id and o.created_by = g.created_by
          and o.takes_work_from = 'connector')
      and not (
        g.takes_work_from = 'people'
        and agent_picked(g.actor_id, g.workspace_id, p_giver)
        and (
          not exists (select 1 from agent x where x.actor_id = p_giver)
          or exists (
            select 1 from agent x
            where x.actor_id = p_giver and x.deleted_at is null and x.workspace_id = g.workspace_id
              and x.takes_work_from = 'connector'
              and agent_picked(g.actor_id, g.workspace_id, x.created_by)))))
$$;

/* 341's, and the third answer. */
create or replace function agent_takes_work(p_agent uuid, p_from text) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if p_from not in ('connector', 'project', 'people') or not agent_may_be_managed(p_agent) then
    return false;
  end if;
  update agent set takes_work_from = p_from where actor_id = p_agent;
  return true;
end $$;

/*
 * The list, as its manager says it: whoever among the ids is in the
 * workspace and on one of the agent's projects, less the agent itself and
 * its connector, who is always its side and never a row; everybody else
 * off it — somebody who left a project since is dropped here, on the next
 * save. Answers false for an agent the one asking does not manage.
 */
create function agent_work_givers(p_agent uuid, p_ids uuid[]) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  ws uuid := current_workspace();
begin
  if not agent_may_be_managed(p_agent) then
    return false;
  end if;
  delete from agent_work_giver
  where workspace_id = ws and agent_id = p_agent and not (actor_id = any(p_ids));
  insert into agent_work_giver (workspace_id, agent_id, actor_id)
  select ws, p_agent, m.actor_id
  from membership m
  where m.workspace_id = ws and m.deleted_at is null and m.actor_id = any(p_ids) and m.actor_id <> p_agent
    and m.actor_id <> (select g.created_by from agent g where g.actor_id = p_agent)
    and exists (
      select 1 from project_member a
      join project_member b on b.project_id = a.project_id and b.actor_id = m.actor_id and b.deleted_at is null
      where a.actor_id = p_agent and a.deleted_at is null)
  on conflict do nothing;
  delete from agent_work_giver w
  where w.workspace_id = ws and w.agent_id = p_agent
    and (w.actor_id = (select g.created_by from agent g where g.actor_id = p_agent)
         or not exists (
           select 1 from project_member a
           join project_member b on b.project_id = a.project_id and b.actor_id = w.actor_id and b.deleted_at is null
           where a.actor_id = p_agent and a.deleted_at is null));
  return true;
end $$;
revoke all on function agent_work_givers(uuid, uuid[]) from public;
grant execute on function agent_work_givers(uuid, uuid[]) to tracker_app;

/* Somebody who leaves the workspace leaves every list there. */
create function agent_work_giver_leaves() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_work_giver where workspace_id = new.workspace_id and actor_id = new.actor_id;
  return null;
end $$;
revoke all on function agent_work_giver_leaves() from public;

create trigger membership_leaves_work_givers after update of deleted_at on membership
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function agent_work_giver_leaves();

/* ------------------------------------------------------- 2. how it runs */

alter table agent
  add column cli text not null default 'claude' check (cli ~ '^[a-z][a-z0-9-]{0,19}$'),
  add column model text check (model ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$'),
  add column thinking text check (thinking in ('low', 'medium', 'high', 'max')),
  add column concurrency smallint not null default 8 check (concurrency between 1 and 8),
  add column description text check (char_length(description) between 1 and 255);

/* Its manager's word on all five at once; the application merges what was
   not said with what is there. */
create function agent_runtime(p_agent uuid, p_cli text, p_model text, p_thinking text, p_concurrency int, p_description text)
returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not agent_may_be_managed(p_agent) then
    return false;
  end if;
  update agent set cli = p_cli, model = p_model, thinking = p_thinking, concurrency = p_concurrency, description = p_description
  where actor_id = p_agent;
  return true;
end $$;
revoke all on function agent_runtime(uuid, text, text, text, int, text) from public;
grant execute on function agent_runtime(uuid, text, text, text, int, text) to tracker_app;

/* -------------------------------------------- 3. what its CLIs have there */

alter table agent_runner
  add column skills jsonb not null default '{}'::jsonb check (jsonb_typeof(skills) = 'object'),
  add column mcp jsonb not null default '{}'::jsonb check (jsonb_typeof(mcp) = 'object');
grant update (skills, mcp) on agent_runner to tracker_app;

/* -------------------------------------------------- 4. a run's CLI */

alter table agent_run drop constraint agent_run_cli_check;
alter table agent_run add constraint agent_run_cli_check check (cli ~ '^[a-z][a-z0-9-]{0,19}$');
