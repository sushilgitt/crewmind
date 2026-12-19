/*
 * What the second review of a repeat's time found.
 * Migration 377 is applied; this mends it.
 *
 * 1. A retry storm. A wake that failed put the time back as it was, so a
 *    failing task was tried every thirty seconds for up to a whole interval,
 *    and, being its workspace's oldest, always first there. Now a failed
 *    wake is tried again after 1, 2, 4 … minutes, at most 30, at most eight
 *    times and only inside its wait; the time it was for is kept beside it
 *    (`repeat_retry_for`, `repeat_tries`), so what it runs is still that
 *    time. `task_schedule_retry` writes it; `task_schedule_next` and any new
 *    setting of the time clear it.
 * 4. A person's wake folded into a scheduled run kept the scheduled prompt
 *    and a fresh session. Now it takes the run's schedule off altogether —
 *    `scheduled_for`, `run_now` and the deadline — and it runs as a mention.
 *
 * Rows: none changed. Locks: ACCESS EXCLUSIVE on `task` for the columns
 * (a constant default — no rewrite) and the trigger, until this commits.
 */

set local lock_timeout = '3s';

alter table task
  add column repeat_retry_for timestamptz,
  add column repeat_tries smallint not null default 0;

/* ------------------------------------------------- who set it, and when */

/* 377's, and a new setting of the time, or none, forgets a retry. */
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
    new.repeat_retry_for := null;
    new.repeat_tries := 0;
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
    new.repeat_retry_for := null;
    new.repeat_tries := 0;
  elsif new.repeat_by is not null then
    /* Not the writer's to say: who set it stays who set it — unless that
       actor is gone, and the key itself lets go of them. */
    new.repeat_by := old.repeat_by;
  end if;
  return new;
end $$;

/* ------------------------------------------------------------ the worker */

/* 377's, with the time a retry is for and how many it has had. */
drop function task_schedules_due(int);
create function task_schedules_due(p_limit int)
returns table (id uuid, workspace_id uuid, project_id uuid, repeat jsonb, repeat_at jsonb, repeat_by uuid,
               run_at timestamptz, ran_at timestamptz, lease timestamptz, retry_for timestamptz, tries int)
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
    select t.id, t.workspace_id, t.project_id, t.repeat, t.repeat_at, t.repeat_by, t.repeat_run_at, t.repeat_ran_at,
           t.repeat_retry_for, t.repeat_tries
    from task t
    where t.id in (select tid from picked) and t.repeat_run_at <= now() and t.repeat_at is not null
      and t.deleted_at is null
    for update of t skip locked
  ), moved as (
    update task t set repeat_run_at = leased from due where t.id = due.id returning t.id
  )
  select due.id, due.workspace_id, due.project_id, due.repeat, due.repeat_at, due.repeat_by,
         due.repeat_run_at, due.repeat_ran_at, leased, due.repeat_retry_for, due.repeat_tries::int
  from due join moved on moved.id = due.id;
  perform set_config('app.schedule_tick', '', true);
end $$;
revoke all on function task_schedules_due(int) from public;
grant execute on function task_schedules_due(int) to tracker_worker;

/* 376's, and a time moved on forgets a retry. */
create or replace function task_schedule_next(p_task uuid, p_lease timestamptz, p_next timestamptz, p_ran boolean)
returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  hit boolean;
begin
  perform set_config('app.schedule_tick', '1', true);
  update task set repeat_run_at = p_next,
                  repeat_ran_at = case when p_ran then now() else repeat_ran_at end,
                  repeat_retry_for = null, repeat_tries = 0
  where id = p_task and repeat_run_at = p_lease and repeat_at is not null;
  hit := found;
  perform set_config('app.schedule_tick', '', true);
  return hit;
end $$;

/*
 * A wake that failed, tried again at `p_at`: the time it was for and the
 * tries so far kept beside it. Only while the task still holds the
 * worker's lease.
 */
create function task_schedule_retry(p_task uuid, p_lease timestamptz, p_at timestamptz, p_for timestamptz, p_tries int)
returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  hit boolean;
begin
  perform set_config('app.schedule_tick', '1', true);
  update task set repeat_run_at = p_at, repeat_retry_for = p_for, repeat_tries = least(greatest(p_tries, 0), 100)
  where id = p_task and repeat_run_at = p_lease and repeat_at is not null;
  hit := found;
  perform set_config('app.schedule_tick', '', true);
  return hit;
end $$;
revoke all on function task_schedule_retry(uuid, timestamptz, timestamptz, timestamptz, int) from public;
grant execute on function task_schedule_retry(uuid, timestamptz, timestamptz, timestamptz, int) to tracker_worker;

/* ------------------------------------------------------------- the wake */

/* 377's, and a person's wake folding into a scheduled run takes all of its schedule off. */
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
      do update set expires_at = null, scheduled_for = null, run_now = false
      where s_for is null and agent_run.scheduled_for is not null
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
