/*
 * A time on a task's repeat, which wakes the agents on it by itself.
 *
 * - `task.repeat_at` — the time: `{ time, zone, hours?, wait? }`, checked by
 *   the application against `RepeatAt`. Only beside a rule that is not
 *   counted from done, and only on a task, not a part.
 * - `task.repeat_by` — who set the time, and so whom the work is from.
 *   Written here, from the session that wrote the time, never from the
 *   request; and never an agent.
 * - `task.repeat_run_at` — the next moment it runs, written by the
 *   application when the time is set and by the worker each time it runs.
 *   Null beside a time while the schedule waits for somebody to set it
 *   again (its setter can no longer read the task).
 * - `task.repeat_ran_at` — the last time it woke anybody, by the clock or
 *   by Run now: fifteen minutes between two.
 * - `agent_run.scheduled_for`, `run_now`, `expires_at` — a run woken by the
 *   time (or by Run now), the moment it was for, and the moment it stops
 *   waiting for its runner.
 * - `agent_hears` — migration 355's, and a scheduled wake's three said on
 *   the run it queues and on the webhook's data. Read from
 *   `app.wake_scheduled`, which the application sets for the one task it is
 *   waking and clears after.
 * - `task_schedules_due`, `task_schedule_next`, `agent_runs_missed` — the
 *   worker's: what is due (leased for ten minutes, so a second pass does
 *   not take it again), the next moment written back, and the runs past
 *   their wait ended as `missed`.
 *
 * Rows: none changed. Locks: ACCESS EXCLUSIVE on `task` for the columns
 * (nullable, no default — no rewrite), the trigger and the constraint's
 * add, which is `not valid` and validated after under a lighter lock; on
 * `agent_run` for its columns (a constant default — no rewrite).
 */

set local lock_timeout = '3s';

/* ------------------------------------------------------------ the columns */

alter table task
  add column repeat_at jsonb,
  add column repeat_by uuid references actor(id) on delete set null,
  add column repeat_run_at timestamptz,
  add column repeat_ran_at timestamptz;

alter table task add constraint task_repeat_at_beside_its_rule check (
  repeat_at is null
  or (jsonb_typeof(repeat_at) = 'object' and repeat is not null and parent_id is null
      and repeat->>'from' is distinct from 'done')) not valid;
alter table task validate constraint task_repeat_at_beside_its_rule;

/* What the worker asks for: the next moments, of tasks still standing. */
create index task_schedule_due on task (repeat_run_at)
  where repeat_run_at is not null and deleted_at is null;

alter table agent_run
  add column scheduled_for timestamptz,
  add column run_now boolean not null default false,
  add column expires_at timestamptz;

/* ------------------------------------------------- who set it, and when */

/*
 * The time follows its rule: a rule taken off takes the time with it. A
 * time written — set, or changed in any part — is the writer's, and an
 * agent never writes one (`can('task.schedule')` asks first; this is the
 * row saying it again). A time taken off forgets who set it and when it
 * runs next.
 */
create function task_schedule_by() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.repeat is null or new.parent_id is not null then
    new.repeat_at := null;
  end if;
  if new.repeat_at is null then
    new.repeat_by := null;
    new.repeat_run_at := null;
    return new;
  end if;
  if tg_op = 'INSERT' or new.repeat_at is distinct from old.repeat_at then
    if current_actor() is null or exists (select 1 from agent g where g.actor_id = current_actor()) then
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
create trigger task_schedule_by
  before insert or update of repeat, repeat_at, repeat_by, parent_id on task
  for each row execute function task_schedule_by();

/*
 * The worker moving a task's next run on is not a change to the task: its
 * `updated_at` — "Last updated", and what says an agent at it is still
 * there (`agents.md`, "Working") — stays. Named to fire after `touch`.
 */
create function wake_keeps_the_clock() returns trigger
language plpgsql as $$
begin
  if current_setting('app.schedule_tick', true) = '1' then
    new.updated_at := old.updated_at;
  end if;
  return new;
end $$;
revoke all on function wake_keeps_the_clock() from public;
create trigger wake_keeps_the_clock
  before update of repeat_run_at, repeat_ran_at on task
  for each row execute function wake_keeps_the_clock();

/* ------------------------------------------------------------ the worker */

/*
 * The tasks whose next run has come: a task (not a part) with a time,
 * still standing, in a project neither deleted nor archived. Each is
 * leased — its next run put ten minutes on — so a second pass does not
 * take it while this one works; the worker writes the real next one back
 * with `task_schedule_next`, which asks for that lease.
 */
create function task_schedules_due(p_limit int)
returns table (id uuid, workspace_id uuid, project_id uuid, repeat jsonb, repeat_at jsonb, repeat_by uuid,
               run_at timestamptz, ran_at timestamptz, lease timestamptz)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  leased timestamptz := date_trunc('second', now()) + interval '10 minutes';
begin
  perform set_config('app.schedule_tick', '1', true);
  return query
  with due as (
    select t.id, t.workspace_id, t.project_id, t.repeat, t.repeat_at, t.repeat_by, t.repeat_run_at, t.repeat_ran_at
    from task t
    join project p on p.id = t.project_id
    where t.repeat_run_at <= now() and t.repeat_at is not null and t.deleted_at is null and t.parent_id is null
      and p.deleted_at is null and p.archived_at is null
    order by t.repeat_run_at
    limit least(greatest(p_limit, 1), 200)
    for update of t skip locked
  ), moved as (
    update task t set repeat_run_at = leased from due where t.id = due.id returning t.id
  )
  select due.id, due.workspace_id, due.project_id, due.repeat, due.repeat_at, due.repeat_by,
         due.repeat_run_at, due.repeat_ran_at, leased
  from due join moved on moved.id = due.id;
  perform set_config('app.schedule_tick', '', true);
end $$;
revoke all on function task_schedules_due(int) from public;
grant execute on function task_schedules_due(int) to tracker_worker;

/*
 * The next run written back, and whether this one woke anybody — only
 * while the task still holds the worker's lease: a time changed meanwhile
 * has its own next run, which this does not write over. Null waits for
 * somebody to set the time again.
 */
create function task_schedule_next(p_task uuid, p_lease timestamptz, p_next timestamptz, p_ran boolean)
returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  hit boolean;
begin
  perform set_config('app.schedule_tick', '1', true);
  update task set repeat_run_at = p_next,
                  repeat_ran_at = case when p_ran then now() else repeat_ran_at end
  where id = p_task and repeat_run_at = p_lease and repeat_at is not null;
  hit := found;
  perform set_config('app.schedule_tick', '', true);
  return hit;
end $$;
revoke all on function task_schedule_next(uuid, timestamptz, timestamptz, boolean) from public;
grant execute on function task_schedule_next(uuid, timestamptz, timestamptz, boolean) to tracker_worker;

/*
 * A scheduled run its runner never took in time — the Mac asleep, the
 * runner not running — ended as failed, `missed`. Answers what it ended,
 * for the screens.
 */
create function agent_runs_missed()
returns table (id uuid, agent_id uuid, project_id uuid, object_type text, object_id uuid)
language sql volatile security definer set search_path = public, pg_temp as $$
  update agent_run r set state = 'failed', finished_at = now(), error_code = 'missed'
  where r.state = 'queued' and r.expires_at is not null and r.expires_at <= now()
  returning r.id, r.agent_id, r.project_id, r.object_type::text, r.object_id
$$;
revoke all on function agent_runs_missed() from public;
grant execute on function agent_runs_missed() to tracker_worker;

/* ------------------------------------------------------------- the wake */

/*
 * 355's, and a scheduled wake said: when the application is waking the
 * agents on one task by its time (`app.wake_scheduled`, `{ task, for,
 * until, now }`), the run it queues carries the moment it was for, whether
 * it was Run now, and when it stops waiting; and the webhook's data the
 * same two. Everything else is as it was.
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
    on conflict (agent_id, object_id) where state = 'queued' do nothing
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
