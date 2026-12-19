/*
 * A third way to reach an agent: a runner,
 * and the run history and Stop of.
 *
 * A runner is a webhook pointed the other way. Where an agent reached by
 * webhook is sent `agent.assigned` or `agent.mentioned` (`agent_hears`,
 * migrations 266 and 267), an agent reached by runner gets a run queued
 * instead, with the same fields, and a small program on its connector's
 * machine comes and takes it with the agent's own token. Nothing that
 * decides whether an agent is woken moves: the trigger fires only on a
 * note that was written, and every gate — whom it takes work from (341),
 * the chain at three, the hourly caps, nothing from GitHub, nothing on
 * Duo — stands before the note is written.
 *
 * - `agent.reach` takes `runner`; `agent_connect` and `agent_reach` take it
 *   too. A runner agent has no webhook: moving to one turns the webhook off
 *   as moving to MCP does.
 * - `agent_runner` — what the runner said in its last hello: the machine,
 *   its version, the CLIs it found, when. One row an agent.
 * - `agent_run` — a run: a service record of a wake, the thing it is about
 *   and its project, why, who caused it, its chain, its state and what the
 *   runner said when it finished. Not a fifth entity: nobody makes one by
 *   hand, and it belongs to the task, room, announcement or document.
 * - `agent_run_step` — what the runner said a run did, in order. A run
 *   keeps its last 2 000 (the application trims), and the clear-out takes
 *   steps after thirty days (`agent_run_steps_clear`).
 *
 * Read under row-level security as the object is: whoever can see the task
 * sees its runs, and the agent its own. Written by the agent itself, only
 * its own and only while it is reached by runner; stopped by a person
 * through `agent_run_stop`, a definer that asks again whether they may give
 * the agent work and see the thing.
 */

alter table agent drop constraint agent_reach_check;
alter table agent add constraint agent_reach_check check (reach in ('webhook', 'mcp', 'runner'));

/* ------------------------------------------------------------ the tables */

create table agent_runner (
  agent_id uuid primary key references actor(id) on delete cascade,
  workspace_id uuid not null references workspace(id) on delete cascade,
  machine text not null check (char_length(machine) between 1 and 100),
  version text not null check (char_length(version) between 1 and 40),
  clis jsonb not null default '[]'::jsonb check (jsonb_typeof(clis) = 'array'),
  hello_at timestamptz not null default now()
);
create index agent_runner_in_workspace on agent_runner (workspace_id);

create table agent_run (
  id uuid primary key,
  workspace_id uuid not null references workspace(id) on delete cascade,
  agent_id uuid not null references actor(id) on delete cascade,
  /* Null for a room with no project — a direct conversation. */
  project_id uuid references project(id) on delete cascade,
  object_type object_kind not null check (object_type::text in ('task', 'conversation', 'post', 'file')),
  object_id uuid not null,
  reason text not null check (reason in ('assigned', 'mentioned', 'answered')),
  by_id uuid references actor(id) on delete set null,
  chain int,
  /* What the wake said when it was queued, as a webhook's payload says it. */
  handle text,
  title text,
  path text,
  state text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed', 'stopped')),
  queued_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  machine text check (char_length(machine) <= 100),
  cli text check (cli in ('claude', 'codex')),
  cli_version text check (char_length(cli_version) <= 40),
  session_id text check (char_length(session_id) <= 200),
  model text check (char_length(model) <= 80),
  tokens_input bigint check (tokens_input >= 0),
  tokens_output bigint check (tokens_output >= 0),
  tokens_cache_read bigint check (tokens_cache_read >= 0),
  tokens_cache_write bigint check (tokens_cache_write >= 0),
  cost_usd numeric(14, 6) check (cost_usd >= 0),
  error_code text check (char_length(error_code) <= 60),
  /* Who pressed Stop, and when — a running run ends when its runner hears. */
  stopped_by uuid references actor(id) on delete set null,
  stop_asked_at timestamptz
);
/* A thing's runs, newest first — the task's own read. */
create index agent_run_on on agent_run (object_id, queued_at desc, id desc);
/* An agent's runs, newest first — its page, the claim and the stop list. */
create index agent_run_by_agent on agent_run (agent_id, queued_at desc, id desc);
create index agent_run_live on agent_run (agent_id, state) where state in ('queued', 'running');
/* One queued run an agent a thing: a second wake folds into it. */
create unique index agent_run_one_queued on agent_run (agent_id, object_id) where state = 'queued';

create table agent_run_step (
  run_id uuid not null references agent_run(id) on delete cascade,
  workspace_id uuid not null references workspace(id) on delete cascade,
  seq int not null check (seq >= 0),
  kind text not null check (kind in ('thought', 'tool', 'text', 'error')),
  title text not null check (char_length(title) <= 200),
  detail text check (char_length(detail) <= 4096),
  at timestamptz not null default now(),
  primary key (run_id, seq)
);
create index agent_run_step_at on agent_run_step (at);

/* ----------------------------------------------------- who reads, who writes */

alter table agent_runner enable row level security;
alter table agent_run enable row level security;
alter table agent_run_step enable row level security;

/* Whether the agent asking is reached by runner, now. */
create function agent_is_runner(p_agent uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from agent g
    where g.actor_id = p_agent and g.workspace_id = current_workspace()
      and g.deleted_at is null and g.reach = 'runner')
$$;
revoke all on function agent_is_runner(uuid) from public;
grant execute on function agent_is_runner(uuid) to tracker_app;

/* Its presence: read by the workspace, said by the agent about itself. */
create policy arn_read on agent_runner for select to tracker_app using (
  workspace_id = current_workspace() and is_member(workspace_id));
create policy arn_say on agent_runner for insert to tracker_app with check (
  workspace_id = current_workspace() and agent_id = current_actor() and agent_is_runner(agent_id));
create policy arn_say_again on agent_runner for update to tracker_app
  using (workspace_id = current_workspace() and agent_id = current_actor())
  with check (workspace_id = current_workspace() and agent_id = current_actor() and agent_is_runner(agent_id));
grant select, insert, update on agent_runner to tracker_app;

/*
 * A run is seen as its thing is: the task, the announcement, the document
 * under their own policies, a room by `can_see_conversation`. And by the
 * agent, its own.
 */
create policy ar_read on agent_run for select to tracker_app using (
  workspace_id = current_workspace() and is_member(workspace_id)
  and (agent_id = current_actor()
       or case object_type::text
            when 'task' then exists (select 1 from task t where t.id = agent_run.object_id)
            when 'post' then exists (select 1 from post p where p.id = agent_run.object_id)
            when 'file' then exists (select 1 from file f where f.id = agent_run.object_id)
            when 'conversation' then can_see_conversation(agent_run.object_id)
            else false
          end));
/* Taken and finished by the agent, its own, while it is reached by runner. */
create policy ar_run on agent_run for update to tracker_app
  using (workspace_id = current_workspace() and agent_id = current_actor() and agent_is_runner(agent_id))
  with check (workspace_id = current_workspace() and agent_id = current_actor());
grant select, update on agent_run to tracker_app;

create policy ars_read on agent_run_step for select to tracker_app using (
  workspace_id = current_workspace() and exists (select 1 from agent_run r where r.id = agent_run_step.run_id));
create policy ars_say on agent_run_step for insert to tracker_app with check (
  workspace_id = current_workspace() and exists (
    select 1 from agent_run r
    where r.id = agent_run_step.run_id and r.workspace_id = agent_run_step.workspace_id
      and r.agent_id = current_actor() and r.state = 'running')
  and agent_is_runner(current_actor()));
/* The runner's own trim to the last 2 000. */
create policy ars_trim on agent_run_step for delete to tracker_app using (
  workspace_id = current_workspace() and exists (
    select 1 from agent_run r where r.id = agent_run_step.run_id and r.agent_id = current_actor()));
grant select, insert, delete on agent_run_step to tracker_app;

/* ------------------------------------------------------- connecting one */

create or replace function agent_connect(p_id uuid, p_name text, p_projects uuid[], p_reach text, p_rights text[],
                                         p_url text, p_secret text)
returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  ws uuid := current_workspace();
  me record;
  p uuid;
begin
  select m.role, m.may_connect_agents into me from membership m
  where m.workspace_id = ws and m.actor_id = current_actor()
    and m.deleted_at is null and m.joined_at is not null;
  if ws is null or me is null or not (me.role = 'owner' or me.may_connect_agents)
     or cardinality(p_projects) = 0 or p_reach not in ('webhook', 'mcp', 'runner')
     or (p_reach = 'webhook') <> (p_url is not null) then
    return false;
  end if;
  -- The ceiling is written here, not taken on the caller's word.
  p_rights := array['task.create', 'edit.any'];
  -- Twenty a person: each is a membership and a token.
  if (select count(*) from agent g where g.workspace_id = ws and g.created_by = current_actor()
      and g.deleted_at is null) >= 20 then
    return false;
  end if;
  foreach p in array p_projects loop
    if not exists (select 1 from project pr where pr.id = p and pr.workspace_id = ws
                   and pr.deleted_at is null and pr.archived_at is null)
       or (me.role <> 'owner' and not exists (
         select 1 from project_member pm
         where pm.project_id = p and pm.actor_id = current_actor() and pm.deleted_at is null)) then
      return false;
    end if;
  end loop;

  insert into actor (id, name) values (p_id, p_name);
  insert into membership (id, workspace_id, actor_id, role, invited_by, joined_at,
                          may_create_projects, may_create_channels, may_see_members, may_invite_people)
  values (gen_random_uuid(), ws, p_id, 'member', current_actor(), now(), false, false, false, false);
  insert into project_member (id, workspace_id, project_id, actor_id, added_by, rights)
  select gen_random_uuid(), ws, x, p_id, current_actor(),
         case when me.role = 'owner' then p_rights
              else array(select unnest(pm.rights) intersect select unnest(p_rights))::text[] end
  from unnest(p_projects) x
  left join project_member pm
    on pm.project_id = x and pm.actor_id = current_actor() and pm.deleted_at is null;
  insert into agent (actor_id, workspace_id, created_by, reach) values (p_id, ws, current_actor(), p_reach);
  if p_reach = 'webhook' then
    insert into webhook (id, workspace_id, url, events, secret_enc, created_by, agent_id)
    values (gen_random_uuid(), ws, p_url, '{}', p_secret, current_actor(), p_id);
  end if;
  return true;
end $$;

/*
 * `runner` turns a webhook off as `mcp` does — turned off and deleted, its
 * address, secret and key dropped, what was queued for it cancelled. The
 * rest is migration 317's.
 */
create or replace function agent_reach(p_agent uuid, p_reach text, p_url text, p_shape text, p_secret text)
returns table (
  was_reach text, was_url text, was_shape text, had_key boolean, cleared boolean, hook_id uuid, new_secret boolean
)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  ws uuid := current_workspace();
  g record;
  h record;
  has_hook boolean;
  moved boolean;
  fresh uuid;
begin
  if not agent_may_be_managed(p_agent) or p_reach not in ('mcp', 'webhook', 'runner')
     or (p_reach = 'webhook') <> (p_url is not null)
     or (p_reach = 'webhook' and (p_shape is null or p_shape not in ('tuff', 'claude_routine'))) then
    return;
  end if;
  select a.reach into g from agent a
  where a.actor_id = p_agent and a.workspace_id = ws and a.deleted_at is null
  for update;
  if not found then
    return;
  end if;
  select w.id, w.url, w.shape, w.authorization_enc is not null as had, w.stopped_at is not null as stopped into h
  from webhook w
  where w.agent_id = p_agent and w.workspace_id = ws and w.deleted_at is null
  for update;
  has_hook := found;

  if p_reach in ('mcp', 'runner') then
    update agent set reach = p_reach where actor_id = p_agent and workspace_id = ws;
    if has_hook then
      /* The columns are not null: emptied rather than nulled. */
      update webhook set enabled = false, deleted_at = now(), authorization_enc = null,
                         url = '', secret_enc = '', updated_at = now()
      where webhook.id = h.id;
      delete from webhook_delivery where webhook_id = h.id and delivered_at is null;
      return query select g.reach, h.url, h.shape, h.had, h.had, h.id, false;
    else
      return query select g.reach, null::text, null::text, false, false, null::uuid, false;
    end if;
    return;
  end if;

  if p_secret is null then
    raise exception 'agent_reach: a webhook needs its secret';
  end if;
  update agent set reach = 'webhook' where actor_id = p_agent and workspace_id = ws;
  if not has_hook then
    fresh := gen_random_uuid();
    insert into webhook (id, workspace_id, url, events, secret_enc, created_by, agent_id, shape)
    values (fresh, ws, p_url, '{}', p_secret, current_actor(), p_agent, p_shape);
    return query select g.reach, null::text, null::text, false, false, fresh, true;
    return;
  end if;
  moved := h.stopped or h.url is distinct from p_url or h.shape is distinct from p_shape;
  if not moved then
    return query select g.reach, h.url, h.shape, h.had, false, h.id, false;
    return;
  end if;
  update webhook set
    url = p_url,
    shape = p_shape,
    authorization_enc = null,
    secret_enc = p_secret,
    enabled = case when h.stopped then true else enabled end,
    stopped_at = null,
    updated_at = now()
  where webhook.id = h.id;
  delete from webhook_delivery where webhook_id = h.id and delivered_at is null;
  return query select g.reach, h.url, h.shape, h.had, h.had, h.id, true;
end $$;

/*
 * An agent that stops being reached by runner — another way chosen, or
 * disconnected — ends what was waiting for its runner and what it was
 * running: nothing would come for them. Said on the task's socket.
 */
create function agent_runs_end_with_reach() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
begin
  for r in
    update agent_run set state = 'failed', finished_at = now(),
                         error_code = case when new.deleted_at is not null then 'disconnected' else 'reach_changed' end
    where agent_id = new.actor_id and state in ('queued', 'running')
    returning id, project_id, object_type, object_id
  loop
    if r.object_type::text = 'task' and r.project_id is not null then
      perform pg_notify('realtime', json_build_object(
        'topic', 'project:' || r.project_id, 'kind', 'agent.run',
        'payload', json_build_object('run_id', r.id, 'task_id', r.object_id, 'agent_id', new.actor_id))::text);
    end if;
  end loop;
  return new;
end $$;
revoke all on function agent_runs_end_with_reach() from public;
create trigger agent_runs_end_with_reach
  after update of reach, deleted_at on agent
  for each row
  when (old.reach = 'runner' and (new.reach <> 'runner' or (new.deleted_at is not null and old.deleted_at is null)))
  execute function agent_runs_end_with_reach();

/* --------------------------------------------------------- the wake */

/*
 * What an agent hears — migration 267's, and for an agent reached by
 * runner a run queued where its webhook would have been sent. Every gate
 * before it is the same: the note was written, it is about a thing on one
 * of its projects (or a room it is in), a room of chosen people is named
 * only to an agent in it, not on Duo.
 *
 * A second wake on the same thing while a run is queued is folded into it:
 * the runner reads the thread when it starts. One while a run is running
 * is queued behind it (`agent_run_one_queued` allows one queued beside one
 * running), and the claim takes it only when that one ends.
 */
create or replace function agent_hears() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  project uuid;
  handle text;
  title text;
  path text;
  ws text;
  queued uuid;
begin
  if new.reason not in ('assigned', 'mentioned') or new.chain is null then
    return new;
  end if;
  if exists (select 1 from workspace w where w.id = new.workspace_id and w.plan = 'solo') then
    return new;
  end if;
  project := case new.object_type::text
    when 'task' then (select t.project_id from task t where t.id = new.object_id)
    when 'post' then (select p.project_id from post p where p.id = new.object_id)
    when 'file' then (select f.project_id from file f where f.id = new.object_id)
    when 'conversation' then (select c.project_id from conversation c where c.id = new.object_id)
  end;
  if project is null and new.object_type::text = 'conversation' then
    if not exists (
      select 1 from conversation c
      join conversation_member cm on cm.conversation_id = c.id
      where c.id = new.object_id and c.workspace_id = new.workspace_id and c.deleted_at is null
        and cm.actor_id = new.actor_id and cm.deleted_at is null and cm.joined_at is not null) then
      return new;
    end if;
  elsif project is null or not exists (
    select 1 from project_member pm
    where pm.project_id = project and pm.actor_id = new.actor_id and pm.deleted_at is null) then
    return new;
  end if;
  handle := case when new.object_type::text = 'task' then (
    select pr.key || '-' || t.number from task t join project pr on pr.id = t.project_id where t.id = new.object_id) end;
  select w.slug::text into ws from workspace w where w.id = new.workspace_id;
  if new.object_type::text = 'task' then
    select t.title, '/' || ws || '/' || pr.slug || '/tasks/' || t.number into title, path
    from task t join project pr on pr.id = t.project_id where t.id = new.object_id;
  elsif new.object_type::text = 'post' then
    select p.title, '/' || ws || '/' || pr.slug || '/posts/' || p.number into title, path
    from post p join project pr on pr.id = p.project_id where p.id = new.object_id;
  elsif new.object_type::text = 'file' then
    select f.name, '/' || ws || '/' || pr.slug || '/files/' || f.number into title, path
    from file f join project pr on pr.id = f.project_id where f.id = new.object_id;
  else
    /* A room of chosen people says its name only to an agent in it,
       the third audit. */
    select c.name, '/' || ws || '/chat/' || c.id into title, path
    from conversation c where c.id = new.object_id
      and (not c.chosen or exists (
        select 1 from conversation_member cm
        where cm.conversation_id = c.id and cm.actor_id = new.actor_id
          and cm.deleted_at is null and cm.joined_at is not null));
    if not found then
      return new;
    end if;
  end if;

  /* Reached by runner: a run, not a delivery. */
  if exists (
    select 1 from agent g
    where g.actor_id = new.actor_id and g.workspace_id = new.workspace_id and g.deleted_at is null
      and g.stopped_at is null and g.reach = 'runner') then
    insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason,
                           by_id, chain, handle, title, path)
    values (gen_random_uuid(), new.workspace_id, new.actor_id, project, new.object_type, new.object_id,
            case when new.kind = 'answered' then 'answered' else new.reason::text end,
            new.by_id, new.chain, handle, title, path)
    on conflict (agent_id, object_id) where state = 'queued' do nothing
    returning id into queued;
    if queued is not null then
      /* The runner's long poll hears it at once; the task's screen too. */
      perform pg_notify('realtime', json_build_object(
        'topic', 'runner:' || new.actor_id, 'kind', 'run.queued', 'payload', json_build_object('run_id', queued))::text);
      if new.object_type::text = 'task' and project is not null then
        perform pg_notify('realtime', json_build_object(
          'topic', 'project:' || project, 'kind', 'agent.run',
          'payload', json_build_object('run_id', queued, 'task_id', new.object_id, 'agent_id', new.actor_id))::text);
      end if;
    end if;
    return new;
  end if;

  /* One count at a time per routine, so two notes at once cannot both
     find twenty-nine and make thirty-one. */
  perform pg_advisory_xact_lock(hashtext(w.id::text))
  from webhook w
  where w.agent_id = new.actor_id and w.workspace_id = new.workspace_id
    and w.shape = 'claude_routine' and w.enabled and w.deleted_at is null;

  insert into webhook_delivery (id, workspace_id, webhook_id, event, payload)
  select gen_random_uuid(), new.workspace_id, w.id,
         case new.reason when 'assigned' then 'agent.assigned' else 'agent.mentioned' end,
         jsonb_build_object('agent_id', g.actor_id, 'reason', new.reason::text,
                            'object_type', new.object_type::text, 'object_id', new.object_id,
                            'handle', handle, 'what', new.what, 'chain', new.chain,
                            'by_name', (select a.name from actor a where a.id = new.by_id),
                            'title', title, 'path', path)
  from agent g
  join webhook w on w.agent_id = g.actor_id and w.workspace_id = g.workspace_id
    and w.enabled and w.deleted_at is null
  where g.actor_id = new.actor_id and g.workspace_id = new.workspace_id and g.deleted_at is null
    and g.reach = 'webhook'
    and (w.shape <> 'claude_routine' or (
      select count(*) from webhook_delivery d
      where d.webhook_id = w.id and d.created_at > now() - interval '1 hour') < 30);
  return new;
end $$;

/* --------------------------------------------------------- Stop */

/*
 * Stop, pressed by somebody. The
 * application asks `can('agent.give')` first; this asks again on the rows:
 * the run is in this workspace, its thing is one the caller sees, and the
 * agent takes work from them (`agent_takes_from`, migration 341). A queued
 * run is ended as stopped; a running one is marked, and its runner hears
 * it in the next hello and finishes it as stopped. Answers the run's state
 * after, its agent and where it is; nothing for a run the caller may not
 * stop, and the state unchanged for one already finished.
 */
create function agent_run_stop(p_run uuid)
returns table (state text, agent_id uuid, project_id uuid, object_type text, object_id uuid, changed boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  x record;
begin
  select r.* into x from agent_run r
  where r.id = p_run and r.workspace_id = current_workspace()
  for update;
  if not found or not is_member(x.workspace_id) then
    return;
  end if;
  if x.project_id is not null then
    if x.project_id not in (select visible_projects()) then
      return;
    end if;
  elsif x.object_type::text <> 'conversation' or not can_see_conversation(x.object_id) then
    return;
  end if;
  if not agent_takes_from(x.agent_id, current_actor()) then
    return;
  end if;
  if x.state = 'queued' then
    update agent_run set state = 'stopped', finished_at = now(), stopped_by = current_actor(), stop_asked_at = now()
    where id = p_run;
    return query select 'stopped'::text, x.agent_id, x.project_id, x.object_type::text, x.object_id, true;
  elsif x.state = 'running' and x.stop_asked_at is null then
    update agent_run set stopped_by = current_actor(), stop_asked_at = now() where id = p_run;
    return query select 'running'::text, x.agent_id, x.project_id, x.object_type::text, x.object_id, true;
  else
    return query select x.state, x.agent_id, x.project_id, x.object_type::text, x.object_id, false;
  end if;
end $$;
revoke all on function agent_run_stop(uuid) from public;
grant execute on function agent_run_stop(uuid) to tracker_app;

/* --------------------------------------------------------- the worker */

/*
 * A run taken and never heard of again: no hello from its agent for five
 * minutes, so it is closed as failed, `runner_lost`, and the next wake on
 * its thing starts a new one. Answers what it closed, for the screens.
 */
create function agent_runs_lost()
returns table (id uuid, agent_id uuid, project_id uuid, object_type text, object_id uuid)
language sql volatile security definer set search_path = public, pg_temp as $$
  update agent_run r set state = 'failed', finished_at = now(), error_code = 'runner_lost'
  where r.state = 'running'
    and coalesce(r.started_at, r.queued_at) < now() - interval '5 minutes'
    and not exists (
      select 1 from agent_runner p
      where p.agent_id = r.agent_id and p.hello_at > now() - interval '5 minutes')
  returning r.id, r.agent_id, r.project_id, r.object_type::text, r.object_id
$$;
revoke all on function agent_runs_lost() from public;
grant execute on function agent_runs_lost() to tracker_worker;

/* Steps after thirty days; the run stays, with its outcome, times and spend. */
create function agent_run_steps_clear() returns int
language sql volatile security definer set search_path = public, pg_temp as $$
  with gone as (delete from agent_run_step where at < now() - interval '30 days' returning 1)
  select count(*)::int from gone
$$;
revoke all on function agent_run_steps_clear() from public;
grant execute on function agent_run_steps_clear() to tracker_worker;

