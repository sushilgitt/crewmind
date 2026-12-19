/*
 * What the independent review of the runner found on the server.
 * Migration 343 is applied; this mends it.
 *
 * 1. No cap on runs. An agent that takes work from everyone on its projects
 *    could be given or named on hundreds of things by any member, and every
 *    one became a run spending its connector's subscription and machine. A
 *    Claude routine has thirty an hour for the same reason (migration 266).
 *    Now a runner agent gets at most thirty runs queued an hour and at most
 *    twenty waiting at once, counted one at a time per agent under an
 *    advisory lock, so two notes at once cannot both find twenty-nine. Past
 *    either, nothing is queued, as past the routine's — and, like the
 *    routine's, nobody is sent a note: the one note kind for a cap,
 *    `handoff_cap`, says agents handed work to each other, which this is not.
 *
 * 2. A run queued before its agent was stopped (`agent.stopped_at`,
 *    migration 317 — its connector's account changed hands) still ran when
 *    a new token came. Stopping now ends what was queued or running, as a
 *    reach changed does, as `disconnected`: its tokens are revoked, which is
 *    what disconnecting is to anybody reading the run. And a stopped agent
 *    is no runner (`agent_is_runner`), so none of the runner's endpoints or
 *    policies answer it.
 *
 * 3. The agent's update of its runs was wider than the API: any column of
 *    any run of its own, so it could move a run to another thing
 *    (`object_id`, which the finish's spend line follows), back to queued,
 *    or say who stopped it. Now it may write only the columns the API
 *    writes, only on a run queued or running, and a run's state moves only
 *    forward — queued → running or stopped, running → done, failed or
 *    stopped — with its times the database's own (`agent_run_moves_on`).
 *    The definers that end runs (a reach changed, a runner lost, Stop) are
 *    held to forward too, and may also end a queued run as failed.
 *
 * 4. The agent's trim of its steps (`ars_trim`) only while the run runs.
 *
 * Rows: none changed. Locks: ACCESS EXCLUSIVE on `agent` and `agent_run`
 * for the triggers, and on `agent_run_step` for its policy, each until
 * this file commits.
 */

set local lock_timeout = '3s';

/* ------------------------------------------------------- 2. a stopped agent */

create or replace function agent_is_runner(p_agent uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from agent g
    where g.actor_id = p_agent and g.workspace_id = current_workspace()
      and g.deleted_at is null and g.stopped_at is null and g.reach = 'runner')
$$;

/* 343's, and stopped said as disconnected: its tokens went with it. */
create or replace function agent_runs_end_with_reach() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
begin
  for r in
    update agent_run set state = 'failed', finished_at = now(),
                         error_code = case when new.reach <> 'runner' and new.deleted_at is null then 'reach_changed'
                                           else 'disconnected' end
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

drop trigger agent_runs_end_with_reach on agent;
create trigger agent_runs_end_with_reach
  after update of reach, deleted_at, stopped_at on agent
  for each row
  when (old.reach = 'runner' and (new.reach <> 'runner'
        or (new.deleted_at is not null and old.deleted_at is null)
        or (new.stopped_at is not null and old.stopped_at is null)))
  execute function agent_runs_end_with_reach();

/* ------------------------------------------------------------- 1. the cap */

/*
 * 343's, and the runner's branch counted: at most thirty runs queued an
 * hour an agent, and twenty waiting at once, one count at a time per agent.
 * A wake past either queues nothing; one that would fold into a run
 * already waiting loses nothing by it.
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
    /* One count at a time per agent, as the routine's is per webhook; the
       key says whose count, so it never meets a webhook's. */
    perform pg_advisory_xact_lock(hashtext('agent_run:' || new.actor_id::text));
    if (select count(*) from agent_run r
        where r.agent_id = new.actor_id and r.queued_at > now() - interval '1 hour') >= 30
       or (select count(*) from agent_run r
           where r.agent_id = new.actor_id and r.state = 'queued') >= 20 then
      return new;
    end if;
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

/* ------------------------------------------------- 3. what the agent writes */

/* The columns the claim and the finish write, and no others. */
revoke update on agent_run from tracker_app;
grant update (state, started_at, finished_at, machine, cli, cli_version, session_id, model,
              tokens_input, tokens_output, tokens_cache_read, tokens_cache_write, cost_usd, error_code)
  on agent_run to tracker_app;

/*
 * A run's state moves forward only. Asked as whoever is writing — not a
 * definer — so the agent's own request (`tracker_app`) is told apart from
 * the definers that end runs, which run as their owner: those may also
 * end a queued run as failed (a reach changed). For the agent, a finished
 * run is not changed at all, and the times are the database's: taken is
 * now, finished is now, and otherwise they stay as they were — the steps'
 * dates are held to `started_at`.
 *
 * Here rather than in `ar_run`'s `using`: the runner's endpoints read their
 * run `for update`, which a policy's `using` would hide once it finished,
 * and a finish sent twice would be `404` where the contract says `409`.
 * Refused as a privilege, not a check: no request of the API's reaches
 * either refusal, so neither is a message anybody is shown.
 */
create function agent_run_moves_on() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  agent_writes boolean := current_user in ('tracker_app', 'tracker_worker');
begin
  if agent_writes and old.state in ('done', 'failed', 'stopped') then
    raise exception 'agent_run: a finished run is not changed' using errcode = 'insufficient_privilege';
  end if;
  if new.state is distinct from old.state
     and not ((old.state = 'queued' and new.state in ('running', 'stopped'))
              or (old.state = 'running' and new.state in ('done', 'failed', 'stopped'))
              or (old.state = 'queued' and new.state = 'failed' and not agent_writes)) then
    raise exception 'agent_run: % cannot become %', old.state, new.state using errcode = 'insufficient_privilege';
  end if;
  if agent_writes then
    new.started_at := case when old.state = 'queued' and new.state = 'running' then now() else old.started_at end;
    new.finished_at := case when new.state in ('done', 'failed', 'stopped') and old.state <> new.state then now()
                            else old.finished_at end;
  end if;
  return new;
end $$;
revoke all on function agent_run_moves_on() from public;
create trigger agent_run_moves_on
  before update on agent_run
  for each row
  execute function agent_run_moves_on();

/* -------------------------------------------------------------- 4. the trim */

drop policy ars_trim on agent_run_step;
create policy ars_trim on agent_run_step for delete to tracker_app using (
  workspace_id = current_workspace() and exists (
    select 1 from agent_run r
    where r.id = agent_run_step.run_id and r.agent_id = current_actor() and r.state = 'running'));
