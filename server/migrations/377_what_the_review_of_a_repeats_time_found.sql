/*
 * What the independent review of a repeat's time found.
 * Migration 376 is applied; this
 * mends it.
 *
 * 1. A run lost after a full wait. A scheduled run its runner never took
 *    stood queued until the worker ended it, and the next time's wake met it
 *    on `agent_run_one_queued` and queued nothing — with the runner off,
 *    every second time was lost. `agent_hears` now ends such a run first.
 *    And a wake that is not the clock's, folding into a scheduled run, takes
 *    its deadline off: a person's assignment is never dropped on a deadline
 *    nobody set for it.
 * 2. A schedule widened after the press. Changing the days, or putting an
 *    agent on the task, kept the setter as who the work was from, with only
 *    editing asked — so an agent could make a monthly schedule hourly, or
 *    add another agent, and every wake still ran as the person at chain 0.
 *    Now either is a new setting of the time: the writer's, never an
 *    agent's or a tool's (`task_schedule_by`).
 * 3. No cap. At most 20 tasks with a time an agent and 200 a workspace,
 *    counted at set time under a lock per workspace (`task_schedule_room`);
 *    and the worker takes due tasks round the workspaces, at most ten of one
 *    a pass, so one workspace cannot hold the rest back.
 * 5. A wake twice in the gap. The worker's wake and the mark of it
 *    (`repeat_ran_at`) are written in one transaction, as the setter,
 *    through `task_schedule_take`, which refuses a lease that is no longer
 *    the task's or a wake inside the fifteen minutes.
 *
 * Rows: none changed. Locks: the trigger on `task` replaced (ACCESS
 * EXCLUSIVE until this commits).
 */

set local lock_timeout = '3s';

/* ---------------------------------------------- 2. who set it, and when */

/*
 * 376's, and widened: on a task with a time, the time itself, the days it
 * runs on, or an agent put on it, written by anybody is a new setting of
 * the time — theirs, and refused to an agent and to a tool (a token,
 * GitHub, an import: `via_tool()`). Putting a person on it, or anything
 * else, leaves who set it as it was.
 */
create or replace function task_schedule_by() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  widened boolean;
begin
  if new.repeat is null or new.parent_id is not null then
    new.repeat_at := null;
  end if;
  if new.repeat_at is null then
    new.repeat_by := null;
    new.repeat_run_at := null;
    return new;
  end if;
  widened := tg_op = 'INSERT'
    or new.repeat_at is distinct from old.repeat_at
    or new.repeat is distinct from old.repeat
    or exists (
      select 1 from unnest(new.assignee_ids) x
      where not (x = any(old.assignee_ids))
        and exists (select 1 from agent g where g.actor_id = x));
  if widened then
    if current_actor() is null or via_tool()
       or exists (select 1 from agent g where g.actor_id = current_actor()) then
      raise exception 'task: a time on a repeat is a person''s to set' using errcode = 'insufficient_privilege';
    end if;
    new.repeat_by := current_actor();
  elsif new.repeat_by is not null then
    /* Not the writer's to say: who set it stays who set it — unless that
       actor is gone, and the key itself lets go of them. */
    new.repeat_by := old.repeat_by;
  end if;
  return new;
end $$;
revoke all on function task_schedule_by() from public;
drop trigger task_schedule_by on task;
create trigger task_schedule_by
  before insert or update of repeat, repeat_at, repeat_by, parent_id, assignee_ids on task
  for each row execute function task_schedule_by();

/* ------------------------------------------------------------- 3. the cap */

/*
 * Whether one more task with a time fits: under 200 in the workspace and
 * under 20 for each of these agents, the task itself not counted. Counted
 * across the workspace, not only what the asker can read, and one count at
 * a time per workspace, so two settings at once cannot both find 199.
 * Answers `ok`, `workspace` or `agent`.
 */
create function task_schedule_room(p_task uuid, p_agents uuid[]) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  ws uuid := current_workspace();
begin
  if ws is null or not is_member(ws) then
    return 'workspace';
  end if;
  perform pg_advisory_xact_lock(hashtext('task_schedule:' || ws::text));
  if (select count(*) from task t
      where t.workspace_id = ws and t.repeat_at is not null and t.deleted_at is null
        and t.id is distinct from p_task) >= 200 then
    return 'workspace';
  end if;
  if exists (
    select 1 from unnest(coalesce(p_agents, '{}')) a
    where (select count(*) from task t
           where t.workspace_id = ws and t.repeat_at is not null and t.deleted_at is null
             and t.id is distinct from p_task and a = any(t.assignee_ids)) >= 20) then
    return 'agent';
  end if;
  return 'ok';
end $$;
revoke all on function task_schedule_room(uuid, uuid[]) from public;
grant execute on function task_schedule_room(uuid, uuid[]) to tracker_app;

/*
 * 376's, taken round the workspaces: at most ten due tasks of one
 * workspace a pass, the first of each workspace before the second of any,
 * so a workspace with hundreds due at nine does not hold the others back.
 */
create or replace function task_schedules_due(p_limit int)
returns table (id uuid, workspace_id uuid, project_id uuid, repeat jsonb, repeat_at jsonb, repeat_by uuid,
               run_at timestamptz, ran_at timestamptz, lease timestamptz)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  leased timestamptz := date_trunc('second', now()) + interval '10 minutes';
begin
  perform set_config('app.schedule_tick', '1', true);
  return query
  with ranked as (
    select t.id as tid, t.repeat_run_at as at,
           row_number() over (partition by t.workspace_id order by t.repeat_run_at, t.id) as nth
    from task t
    join project p on p.id = t.project_id
    where t.repeat_run_at <= now() and t.repeat_at is not null and t.deleted_at is null and t.parent_id is null
      and p.deleted_at is null and p.archived_at is null
  ), picked as (
    select r.tid from ranked r where r.nth <= 10
    order by r.nth, r.at
    limit least(greatest(p_limit, 1), 200)
  ), due as (
    select t.id, t.workspace_id, t.project_id, t.repeat, t.repeat_at, t.repeat_by, t.repeat_run_at, t.repeat_ran_at
    from task t
    where t.id in (select tid from picked) and t.repeat_run_at <= now() and t.repeat_at is not null
      and t.deleted_at is null
    for update of t skip locked
  ), moved as (
    update task t set repeat_run_at = leased from due where t.id = due.id returning t.id
  )
  select due.id, due.workspace_id, due.project_id, due.repeat, due.repeat_at, due.repeat_by,
         due.repeat_run_at, due.repeat_ran_at, leased
  from due join moved on moved.id = due.id;
  perform set_config('app.schedule_tick', '', true);
end $$;

/* ---------------------------------------------------- 5. one wake, marked */

/*
 * The worker's wake, taken in the setter's own transaction before it wakes
 * anybody: only while the task still holds this pass's lease, only by whoever
 * set the time, and not within fifteen minutes of its last wake. The mark
 * is written here, so it commits with the wake or not at all — a worker
 * that dies after the wake, or a pass that outlives its lease, cannot wake
 * the task twice inside the gap. Answers whether to wake.
 */
create function task_schedule_take(p_task uuid, p_lease timestamptz) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  hit boolean;
begin
  perform set_config('app.schedule_tick', '1', true);
  update task set repeat_ran_at = now()
  where id = p_task and workspace_id = current_workspace() and repeat_by = current_actor()
    and repeat_at is not null and deleted_at is null and repeat_run_at = p_lease
    and (repeat_ran_at is null or repeat_ran_at <= now() - interval '15 minutes');
  hit := found;
  perform set_config('app.schedule_tick', '', true);
  return hit;
end $$;
revoke all on function task_schedule_take(uuid, timestamptz) from public;
grant execute on function task_schedule_take(uuid, timestamptz) to tracker_app;

/* ------------------------------------------------------------- 1. the wake */

/*
 * 376's, and two things before the queue: a scheduled run on the same
 * thing past its wait is ended as missed, and a wake that is not the
 * clock's takes the deadline off a scheduled run it folds into.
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
  said_id text;
  going uuid;
  said_sched text;
  sched jsonb;
  s_for timestamptz;
  s_until timestamptz;
  s_now boolean := false;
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

  /* A wake by the task's time. Only for
     the task it names, and only an assignment. */
  said_sched := nullif(current_setting('app.wake_scheduled', true), '');
  if said_sched is not null and new.object_type::text = 'task' and new.reason = 'assigned' then
    begin
      sched := said_sched::jsonb;
    exception when others then
      sched := null;
    end;
    if sched is not null and jsonb_typeof(sched) = 'object' and sched->>'task' = new.object_id::text then
      begin
        s_for := (sched->>'for')::timestamptz;
        s_until := (sched->>'until')::timestamptz;
        s_now := coalesce((sched->>'now')::boolean, false);
      exception when others then
        s_for := null;
        s_until := null;
        s_now := false;
      end;
    end if;
  end if;

  /* Reached by runner: a run, not a delivery. */
  if exists (
    select 1 from agent g
    where g.actor_id = new.actor_id and g.workspace_id = new.workspace_id and g.deleted_at is null
      and g.stopped_at is null and g.reach = 'runner') then

    /* A message in a room where the agent is at work, listening: handed to
       that run rather than queued behind it — "A message while it works". */
    said_id := nullif(current_setting('app.said_message', true), '');
    if new.object_type::text = 'conversation' and new.reason = 'mentioned'
       and said_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and exists (
         select 1 from message m
         where m.id = said_id::uuid and m.conversation_id = new.object_id and m.workspace_id = new.workspace_id
           and m.author_id is not distinct from new.by_id and m.deleted_at is null) then
      select r.id into going from agent_run r
      where r.agent_id = new.actor_id and r.workspace_id = new.workspace_id and r.object_id = new.object_id
        and r.state = 'running' and r.listening and r.stop_asked_at is null
      order by r.started_at
      limit 1
      for update of r;
      if going is not null and (
           (select count(*) from agent_run_message h where h.run_id = going) >= 20
           or exists (
             select 1 from agent_run q
             where q.agent_id = new.actor_id and q.object_id = new.object_id and q.state = 'queued')) then
        going := null;
      end if;
      if going is not null then
        insert into agent_run_message (id, workspace_id, run_id, message_id, by_id, chain)
        values (gen_random_uuid(), new.workspace_id, going, said_id::uuid, new.by_id, new.chain)
        on conflict (run_id, message_id) do nothing;
        perform pg_notify('realtime', json_build_object(
          'topic', 'conversation:' || new.object_id, 'kind', 'agent.working',
          'payload', json_build_object('conversation_id', new.object_id, 'agent_id', new.actor_id, 'run_id', going))::text);
        return new;
      end if;
    end if;

    perform pg_advisory_xact_lock(hashtext('agent_run:' || new.actor_id::text));
    /* A scheduled run on this thing past its wait is ended now, as the
       worker would end it, rather than standing in the way of this wake on
       `agent_run_one_queued` — the review of: with the runner off,
       every second time was lost. */
    update agent_run set state = 'failed', finished_at = now(), error_code = 'missed'
    where agent_id = new.actor_id and object_id = new.object_id and state = 'queued'
      and expires_at is not null and expires_at <= now();
    if (select count(*) from agent_run r
        where r.agent_id = new.actor_id and r.queued_at > now() - interval '1 hour') >= 30
       or (select count(*) from agent_run r
           where r.agent_id = new.actor_id and r.state = 'queued') >= 20 then
      return new;
    end if;
    insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason,
                           by_id, chain, handle, title, path, scheduled_for, run_now, expires_at)
    values (gen_random_uuid(), new.workspace_id, new.actor_id, project, new.object_type, new.object_id,
            case when new.kind = 'answered' then 'answered' else new.reason::text end,
            new.by_id, new.chain, handle, title, path, s_for, s_for is not null and s_now,
            case when s_for is not null then s_until end)
    /* Folded into a run already waiting, as any second wake is — and a
       wake that is not the clock's takes the deadline off a scheduled run
       it folds into: a person's assignment or mention is never dropped on a
       deadline nobody set for it. */
    on conflict (agent_id, object_id) where state = 'queued'
      do update set expires_at = null
      where s_for is null and agent_run.expires_at is not null
    returning id into queued;
    if queued is not null then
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
         || case when s_for is not null
                 then jsonb_build_object('scheduled_for', s_for, 'run_now', s_now)
                 else '{}'::jsonb end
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
