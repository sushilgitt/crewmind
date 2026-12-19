/*
 * Pausing a run.
 *
 * A person holds an agent at work on a task and lets it go on later, from
 * where it was. A pause ends the run as Stop does — the runner hears it at
 * its next hello, ends the process and sends the CLI's session with its
 * finish — and holds the agent off that task until Continue, which queues
 * the run that resumes that session with what was written meanwhile.
 *
 * - `agent_pause`: one row an agent a task — the run it ended, who paused
 *   it and when. The workspace in its key and in its policy, read as the
 *   task is. A service record, as a run and a stop are; written only by
 *   `agent_run_pause`, deleted by `agent_run_continue` or by Stop
 *   (`agent_pause_end`).
 * - `agent_run.reason` gains `continue`: the run Continue queues. The
 *   application says it as `assigned` to the apps, which decode three
 *   words, with `why: continue` (`RunRow`).
 * - `agent_run_may_hold`: what `agent_run_stop` asks of the caller — a
 *   person in person, never an agent nor a tool; the task visible to them
 *   and on their project — the task's project, where it is now, not the
 *   one the run was queued in; one the agent takes work from — for the
 *   three below, which ask it of a runner's run on a task.
 * - `agent_run_pause`: only of a run running and not being stopped. Marks
 *   the run stopped by them and writes the pause in the same statement. A
 *   run queued behind it on the same task is ended with it, its waiting
 *   messages moved onto the paused run — up to ten waiting there, as
 *   Continue carries — so nothing starts behind a pause. Under the
 *   queue's lock, which `agent_hears` takes before it asks for a pause.
 * - `agent_run_continue`: the pause deleted, a run of the same agent on
 *   the same task queued under the queue's own lock and caps (`capped`
 *   past them, the pause left standing), and the messages waiting for it
 *   moved onto that run — ten at most, as a claim carries.
 * - `agent_pause_end`: Stop on a paused run — the pause goes and the agent
 *   is left stopped there.
 * - `agent_hears` — 431's, and a pause holds: a comment or a message to
 *   the agent on that task waits on the paused run (`mode = 'next'`), and
 *   every other wake there — given it again, a mention, a list's pipeline,
 *   the task's time, a blocker clearing — wakes nothing. Its note is read.
 *   The pause is asked for under the queue's lock, which Pause and
 *   Continue hold while they write: a wake as Pause is pressed waits for
 *   it and is held, one as Continue is pressed waits and joins its run.
 * - `agent_run_messages_fall_back` — 431's, and a run a pause ended keeps
 *   what was handed to it and not taken, as messages for the run Continue
 *   queues, rather than queueing a run of its own.
 * - `agent_message_remove` — 431's, and a message waiting on a paused run
 *   is its writer's to take out, as one waiting on a queued run.
 * - An agent whose reach changes, that is turned off or that goes ends its
 *   pauses, as its stops end (`agent_stops_end_with_reach`, migration
 *   399); one taken off a project ends its pauses there; a task cleared
 *   for good takes its pauses with it.
 * - A paused run that ends `done` or `failed` rather than `stopped` — it
 *   finished as Pause was pressed — takes its pause with it: there is
 *   nothing to continue.
 *
 * Rows: none rewritten — a new table, a check widened, functions replaced.
 * Locks: SHARE UPDATE EXCLUSIVE on `agent_run` while the widened check is
 * validated; ACCESS EXCLUSIVE briefly to swap it.
 */

set local lock_timeout = '3s';

/* ---------------------------------------------------------------- rows */

create table agent_pause (
  workspace_id uuid not null references workspace(id) on delete cascade,
  agent_id uuid not null references actor(id) on delete cascade,
  object_type object_kind not null,
  /* A task's, for now: one cleared for good takes the pause with it. */
  object_id uuid not null references task(id) on delete cascade,
  project_id uuid references project(id) on delete cascade,
  /* The run the pause ended — the one whose session Continue resumes. */
  run_id uuid not null references agent_run(id) on delete cascade,
  paused_by uuid not null references actor(id) on delete cascade,
  paused_at timestamptz not null default now(),
  primary key (workspace_id, agent_id, object_id),
  constraint agent_pause_on_what check (object_type::text = 'task')
);
create index agent_pause_by_thing on agent_pause (workspace_id, object_id);
create index agent_pause_by_run on agent_pause (run_id);
/* The board's: a project's paused tasks, read with its runs under way. */
create index agent_pause_in_project on agent_pause (project_id);

alter table agent_pause enable row level security;

/* Seen by whoever sees the task, under the task's own policies. */
create policy apa_read on agent_pause for select to tracker_app using (
  workspace_id = current_workspace() and is_member(workspace_id)
  and exists (select 1 from task t where t.id = agent_pause.object_id and t.deleted_at is null)
);
grant select on agent_pause to tracker_app;

alter table agent_run drop constraint agent_run_reason_check;
alter table agent_run add constraint agent_run_reason_check
  check (reason in ('assigned', 'mentioned', 'answered', 'self', 'continue')) not valid;
alter table agent_run validate constraint agent_run_reason_check;
/* And `why` says it was Continue, for the apps that read `reason` as
   one of three. */
alter table agent_run drop constraint agent_run_why_check;
alter table agent_run add constraint agent_run_why_check
  check (why in ('passed', 'unblocked', 'continue')) not valid;
alter table agent_run validate constraint agent_run_why_check;

/* ----------------------------------------------------------- the gates */

/*
 * Whether the caller may stop this run, asked as `agent_run_stop` asks it:
 * a member, a person in person — never an agent, nor a tool acting for a
 * person — the run's task visible to them and on their project, and one
 * the agent takes work from. The run's row, locked; null otherwise.
 */
create function agent_run_may_hold(p_run uuid) returns agent_run
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  x agent_run;
  tp uuid;
begin
  select r.* into x from agent_run r
  where r.id = p_run and r.workspace_id = current_workspace()
  for update;
  if not found or not is_member(x.workspace_id) then
    return null;
  end if;
  if via_tool() or exists (select 1 from agent g where g.actor_id = current_actor()) then
    return null;
  end if;
  if x.object_type::text <> 'task' then
    return null;
  end if;
  /* The task's project, where it is now: a task moved since its run was
     queued is held where it stands. */
  select t.project_id into tp from task t
  where t.id = x.object_id and t.workspace_id = x.workspace_id and t.deleted_at is null;
  if tp is null or tp not in (select visible_projects()) or not in_project(tp) then
    return null;
  end if;
  if not agent_takes_from(x.agent_id, current_actor()) then
    return null;
  end if;
  x.project_id := tp;
  return x;
end $$;
revoke all on function agent_run_may_hold(uuid) from public;

/* ----------------------------------------------------------- the pause */

/*
 * Pause, pressed by a person on a runner's run on a task. Answers
 * `paused`, `not_running` for a run that is not a runner's, not running or
 * already being stopped, or nothing when the caller may not.
 */
create function agent_run_pause(p_run uuid) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  x agent_run;
  me uuid := current_actor();
  q record;
begin
  x := agent_run_may_hold(p_run);
  if x.id is null then
    return null;
  end if;
  if x.via <> 'runner' or x.state <> 'running' or x.stop_asked_at is not null then
    return 'not_running';
  end if;
  /* The queue's lock, held to the commit: a wake that comes as this is
     pressed waits for it, then finds the pause and is held by it
     (`agent_hears` asks for a pause only once it holds this lock). */
  perform pg_advisory_xact_lock(hashtext('agent_run:' || x.agent_id::text));

  update agent_run set stopped_by = me, stop_asked_at = now() where id = p_run;
  insert into agent_pause (workspace_id, agent_id, object_type, object_id, project_id, run_id, paused_by, paused_at)
  values (x.workspace_id, x.agent_id, x.object_type, x.object_id, x.project_id, p_run, me, now())
  on conflict (workspace_id, agent_id, object_id)
    do update set run_id = excluded.run_id, paused_by = excluded.paused_by, paused_at = excluded.paused_at;

  /* A run queued behind it on this task — a message for the next run, a
     second wake — ends with it, and what waited on it waits on the paused
     run for the one Continue queues. */
  for q in
    select r.id from agent_run r
    where r.agent_id = x.agent_id and r.object_id = x.object_id and r.workspace_id = x.workspace_id and r.state = 'queued'
    for update
  loop
    update agent_run_message h set run_id = p_run, mode = 'next'
    where h.id in (
      select y.id from agent_run_message y
      where y.run_id = q.id and y.mode in ('next', 'restart')
        and y.taken_at is null and y.removed_at is null and y.fell_back_at is null
        and not exists (
          select 1 from agent_run_message z
          where z.run_id = p_run and (z.message_id = y.message_id or z.comment_id = y.comment_id))
      order by y.handed_at, y.id
      /* No more than ten wait on the paused run, as Continue carries. */
      limit greatest(0, 10 - agent_run_waiting(p_run)));
    update agent_run set state = 'stopped', finished_at = now(), stopped_by = me, stop_asked_at = now()
    where id = q.id and state = 'queued';
    perform agent_run_said(q.id);
  end loop;
  perform agent_run_said(p_run);
  return 'paused';
end $$;
revoke all on function agent_run_pause(uuid) from public;
grant execute on function agent_run_pause(uuid) to tracker_app;

/*
 * Continue: the pause on this run goes, and a run of the same agent on the
 * same task is queued by the caller (`continue`), carrying the messages
 * that waited. Answers `queued` with the run, `no_pause`, `gone` for an
 * agent that can no longer take it there (taken off the project, no
 * longer reached by runner, turned off), `capped` past the queue's caps
 * with the pause still standing — or nothing when the caller may not.
 */
create function agent_run_continue(p_run uuid) returns table (outcome text, queued uuid)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  x agent_run;
  me uuid := current_actor();
  v_new uuid;
  v_handle text;
  v_title text;
  v_path text;
begin
  x := agent_run_may_hold(p_run);
  if x.id is null then
    return;
  end if;
  perform 1 from agent_pause p
  where p.workspace_id = x.workspace_id and p.agent_id = x.agent_id and p.object_id = x.object_id and p.run_id = p_run
  for update;
  if not found then
    return query select 'no_pause'::text, null::uuid;
    return;
  end if;
  if exists (select 1 from workspace w where w.id = x.workspace_id and w.plan = 'solo')
     or not exists (
       select 1 from agent g
       where g.actor_id = x.agent_id and g.workspace_id = x.workspace_id and g.deleted_at is null
         and g.stopped_at is null and g.reach = 'runner')
     or not exists (
       select 1 from project_member pm
       where pm.project_id = x.project_id and pm.actor_id = x.agent_id and pm.deleted_at is null) then
    return query select 'gone'::text, null::uuid;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('agent_run:' || x.agent_id::text));
  if (select count(*) from agent_run r
      where r.agent_id = x.agent_id and r.queued_at > now() - interval '1 hour') >= 30
     or (select count(*) from agent_run r
         where r.agent_id = x.agent_id and r.state = 'queued') >= 20 then
    return query select 'capped'::text, null::uuid;
    return;
  end if;

  /* Named as the task is now — `x.project_id` is the task's
     (`agent_run_may_hold`). */
  select pr.key || '-' || t.number, t.title, '/' || w.slug || '/' || pr.slug || '/tasks/' || t.number
    into v_handle, v_title, v_path
  from task t join project pr on pr.id = t.project_id join workspace w on w.id = t.workspace_id
  where t.id = x.object_id;

  insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason, why,
                         by_id, chain, handle, title, path)
  values (gen_random_uuid(), x.workspace_id, x.agent_id, x.project_id, x.object_type, x.object_id, 'continue', 'continue',
          me, 0, v_handle, v_title, v_path)
  on conflict (agent_id, object_id) where state = 'queued'
    do update set for_messages = false
  returning id into v_new;

  /* What waited, onto the run that carries it into its prompt — ten at
     most, oldest first, as the claim carries. */
  update agent_run_message h set run_id = v_new
  where h.id in (
    select y.id from agent_run_message y
    where y.run_id = p_run and y.mode = 'next'
      and y.taken_at is null and y.removed_at is null and y.fell_back_at is null
      and not exists (
        select 1 from agent_run_message z
        where z.run_id = v_new and (z.message_id = y.message_id or z.comment_id = y.comment_id))
    order by y.handed_at, y.id
    limit greatest(0, 10 - agent_run_waiting(v_new)));

  delete from agent_pause p where p.workspace_id = x.workspace_id and p.agent_id = x.agent_id and p.object_id = x.object_id;

  perform pg_notify('realtime', json_build_object(
    'topic', 'runner:' || x.agent_id, 'kind', 'run.queued', 'payload', json_build_object('run_id', v_new))::text);
  perform agent_run_said(v_new);
  perform agent_run_said(p_run);
  return query select 'queued'::text, v_new;
end $$;
revoke all on function agent_run_continue(uuid) from public;
grant execute on function agent_run_continue(uuid) to tracker_app;

/*
 * Stop on a paused run: the pause goes, and the agent is left stopped
 * there, as Stop leaves it. What waited on the run is not sent. Answers
 * whether a pause went; nothing when the caller may not.
 */
create function agent_pause_end(p_run uuid) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  x agent_run;
begin
  x := agent_run_may_hold(p_run);
  if x.id is null then
    return null;
  end if;
  delete from agent_pause p where p.workspace_id = x.workspace_id and p.run_id = p_run;
  if found then
    perform agent_run_said(p_run);
    return true;
  end if;
  return false;
end $$;
revoke all on function agent_pause_end(uuid) from public;
grant execute on function agent_pause_end(uuid) to tracker_app;

/* ------------------------------------------------------ a change of reach */

create function agent_pauses_end_with_reach() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_pause p where p.agent_id = new.actor_id;
  return new;
end $$;
revoke all on function agent_pauses_end_with_reach() from public;

create trigger agent_pauses_end_with_reach
  after update of reach, deleted_at, stopped_at on agent
  for each row
  when (old.reach is distinct from new.reach
        or (new.deleted_at is not null and old.deleted_at is null)
        or (new.stopped_at is not null and old.stopped_at is null))
  execute function agent_pauses_end_with_reach();

/* Taken off a project: its pauses there go, as its runs there would not
   start. */
create function agent_pauses_end_with_project() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_pause p where p.agent_id = old.actor_id and p.project_id = old.project_id;
  return null;
end $$;
revoke all on function agent_pauses_end_with_project() from public;

create trigger agent_pauses_end_with_project
  after update of deleted_at on project_member
  for each row
  when (new.deleted_at is not null and old.deleted_at is null)
  execute function agent_pauses_end_with_project();
create trigger agent_pauses_end_with_project_gone
  after delete on project_member
  for each row
  execute function agent_pauses_end_with_project();

/* A paused run that finished — `done` or `failed` as Pause was pressed —
   has nothing to continue: its pause goes with it. Named to fire before
   `agent_run_messages_fall_back`, which then sends what waited on as it
   would for any run that ended. */
create function agent_pause_ends_with_its_run() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_pause p where p.run_id = new.id and p.workspace_id = new.workspace_id;
  return null;
end $$;
revoke all on function agent_pause_ends_with_its_run() from public;

create trigger agent_pause_ends_with_its_run
  after update of state on agent_run
  for each row
  when (old.state = 'running' and new.state in ('done', 'failed'))
  execute function agent_pause_ends_with_its_run();

/* ------------------------------------------------------------ the remove */

/* 431's, and a message waiting on a paused run is its writer's to take out. */
create or replace function agent_message_remove(p_id uuid) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  h record;
begin
  select x.id, x.run_id, r.for_messages into h
  from agent_run_message x join agent_run r on r.id = x.run_id
  where x.id = p_id and x.workspace_id = current_workspace() and is_member(x.workspace_id)
    and x.by_id = current_actor() and x.mode in ('next', 'restart')
    and x.taken_at is null and x.removed_at is null and x.fell_back_at is null
    and (r.state = 'queued' or exists (
      select 1 from agent_pause p where p.run_id = r.id and p.workspace_id = r.workspace_id))
  for update of r, x;
  if not found then
    return null;
  end if;
  update agent_run_message set removed_at = now() where id = h.id;
  if h.for_messages and not exists (
    select 1 from agent_run_message x
    where x.run_id = h.run_id and x.removed_at is null and x.fell_back_at is null) then
    update agent_run set state = 'stopped', finished_at = now(), stopped_by = current_actor(), stop_asked_at = now()
    where id = h.run_id and state = 'queued';
    if found then
      perform agent_run_said(h.run_id);
      return 'stopped';
    end if;
  end if;
  perform agent_run_said(h.run_id);
  return 'removed';
end $$;

/* -------------------------------------------------------- the fall back */

/* 431's, and a run a pause ended keeps what it was handed. */
create or replace function agent_run_messages_fall_back() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  h record;
  giver record;
  queued uuid;
  fresh boolean;
  room record;
  project uuid;
begin
  /* Ended by a pause: what was handed to it and not taken waits on it
     for the run Continue queues, rather than queueing one now. */
  if exists (select 1 from agent_pause p where p.run_id = new.id and p.workspace_id = new.workspace_id) then
    update agent_run_message set mode = 'next'
    where run_id = new.id and mode = 'now' and taken_at is null and fell_back_at is null and removed_at is null;
    if found then
      perform agent_run_said(new.id);
    end if;
    return null;
  end if;
  update agent_run_message set fell_back_at = now()
  where run_id = new.id and mode = 'now' and taken_at is null and fell_back_at is null and removed_at is null;
  if not found then
    return null;
  end if;
  if exists (select 1 from workspace w where w.id = new.workspace_id and w.plan = 'solo')
     or not exists (
       select 1 from agent g
       where g.actor_id = new.agent_id and g.workspace_id = new.workspace_id and g.deleted_at is null
         and g.stopped_at is null and g.reach = 'runner') then
    return null;
  end if;
  if new.object_type::text = 'conversation' then
    select c.id, c.project_id into room from conversation c
    where c.id = new.object_id and c.workspace_id = new.workspace_id and c.deleted_at is null;
    if not found then
      return null;
    end if;
    project := room.project_id;
  else
    project := new.project_id;
    if project is null or (new.object_type::text = 'task' and not exists (
         select 1 from task t where t.id = new.object_id and t.deleted_at is null)) then
      return null;
    end if;
  end if;
  for h in
    select x.by_id, x.chain from agent_run_message x
    left join message m on m.id = x.message_id
    left join comment c on c.id = x.comment_id
    where x.run_id = new.id and x.fell_back_at = now() and x.mode = 'now'
      and coalesce(m.deleted_at, c.deleted_at) is null
    order by x.handed_at, x.id
  loop
    select h.by_id as id into giver
    where agent_run_may_hear(new.workspace_id, new.agent_id, h.by_id, project, new.object_id);
    if found then
      perform pg_advisory_xact_lock(hashtext('agent_run:' || new.agent_id::text));
      if (select count(*) from agent_run r
          where r.agent_id = new.agent_id and r.queued_at > now() - interval '1 hour') >= 30
         or (select count(*) from agent_run r
             where r.agent_id = new.agent_id and r.state = 'queued') >= 20 then
        return null;
      end if;
      insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason,
                             by_id, chain, handle, title, path, for_messages)
      values (gen_random_uuid(), new.workspace_id, new.agent_id, new.project_id, new.object_type, new.object_id,
              'mentioned', h.by_id, h.chain, new.handle, new.title, new.path, true)
      on conflict (agent_id, object_id) where state = 'queued' do nothing
      returning id into queued;
      fresh := queued is not null;
      if queued is null then
        select r.id into queued from agent_run r
        where r.agent_id = new.agent_id and r.object_id = new.object_id and r.state = 'queued';
      end if;
      if queued is not null then
        /* Each writer asked again, not only the first; and no more than
           the queue's ten — past them a message is the thread's, which
           the run reads anyway. */
        insert into agent_run_message (id, workspace_id, run_id, message_id, comment_id, by_id, chain, mode)
        select gen_random_uuid(), x.workspace_id, queued, x.message_id, x.comment_id, x.by_id, x.chain, 'next'
        from agent_run_message x
        left join message m on m.id = x.message_id
        left join comment c on c.id = x.comment_id
        where x.run_id = new.id and x.fell_back_at = now() and x.mode = 'now'
          and coalesce(m.deleted_at, c.deleted_at) is null
          and agent_run_may_hear(new.workspace_id, new.agent_id, x.by_id, project, new.object_id)
        order by x.handed_at, x.id
        limit greatest(0, 10 - agent_run_waiting(queued))
        on conflict do nothing;
        if fresh then
          perform pg_notify('realtime', json_build_object(
            'topic', 'runner:' || new.agent_id, 'kind', 'run.queued', 'payload', json_build_object('run_id', queued))::text);
        end if;
        perform agent_run_said(queued);
      end if;
      return null;
    end if;
  end loop;
  return null;
end $$;

/* ------------------------------------------------------------- the wake */

/* 431's, and a pause holds. Everything else is as it was. */
create or replace function agent_hears() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  project uuid;
  handle text;
  title text;
  path text;
  ws text;
  queued uuid;
  fresh boolean;
  said_id text;
  said_comment text;
  said_msg uuid;
  said_cmt uuid;
  delivery text;
  going uuid;
  going_listens boolean;
  record_mode text;
  waiting uuid;
  paused uuid;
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

  if exists (select 1 from agent_stop s where s.agent_id = new.actor_id and s.object_id = new.object_id)
     and not exists (
       select 1 from agent g
       where g.actor_id = new.actor_id and g.workspace_id = new.workspace_id and g.reach = 'runner') then
    if new.chain = 0 and not new.handed_by_token
       and not (sched is not null and jsonb_typeof(sched) = 'object'
                and sched->>'task' = new.object_id::text and not s_now) then
      delete from agent_stop s where s.agent_id = new.actor_id and s.object_id = new.object_id;
    else
      update notification n set read_at = now(), kept_unread = false where n.id = new.id;
      return new;
    end if;
  end if;

  /* Reached by runner: a run, not a delivery. */
  if exists (
    select 1 from agent g
    where g.actor_id = new.actor_id and g.workspace_id = new.workspace_id and g.deleted_at is null
      and g.stopped_at is null and g.reach = 'runner') then

    /* What is being written, by whoever the note is from: a message in this
       room, or a comment on this thing. */
    if new.reason = 'mentioned' then
      said_id := nullif(current_setting('app.said_message', true), '');
      said_comment := nullif(current_setting('app.said_comment', true), '');
      if new.object_type::text = 'conversation'
         and said_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         and exists (
           select 1 from message m
           where m.id = said_id::uuid and m.conversation_id = new.object_id and m.workspace_id = new.workspace_id
             and m.author_id is not distinct from new.by_id and m.deleted_at is null) then
        said_msg := said_id::uuid;
      elsif new.object_type::text <> 'conversation'
         and said_comment ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         and exists (
           select 1 from comment c
           where c.id = said_comment::uuid and c.object_id = new.object_id and c.workspace_id = new.workspace_id
             and c.author_id is not distinct from new.by_id and c.deleted_at is null) then
        said_cmt := said_comment::uuid;
      end if;
    end if;

    if said_msg is not null or said_cmt is not null then
      delivery := coalesce(nullif(current_setting('app.said_delivery', true), ''), 'now');
      if delivery not in ('now', 'next', 'restart') then
        delivery := 'now';
      end if;
      select r.id, r.listening into going, going_listens from agent_run r
      where r.agent_id = new.actor_id and r.workspace_id = new.workspace_id and r.object_id = new.object_id
        and r.state = 'running' and r.stop_asked_at is null
      order by r.started_at
      limit 1
      for update of r;
      if going is not null then
        if delivery = 'now' and going_listens
           and (select count(*) from agent_run_message h where h.run_id = going) < 20
           and not exists (
             select 1 from agent_run q
             where q.agent_id = new.actor_id and q.object_id = new.object_id and q.state = 'queued') then
          insert into agent_run_message (id, workspace_id, run_id, message_id, comment_id, by_id, chain, mode)
          values (gen_random_uuid(), new.workspace_id, going, said_msg, said_cmt, new.by_id, new.chain, 'now')
          on conflict do nothing;
          perform agent_run_said(going);
          return new;
        end if;
        /* Anything not handed now waits for the next run, a restart too
           until the stop below is taken. */
        record_mode := case when delivery = 'restart' then 'restart' else 'next' end;
      end if;
    end if;

    perform pg_advisory_xact_lock(hashtext('agent_run:' || new.actor_id::text));

    /* Paused here by a person: nothing wakes
       it on this task until Continue. A comment or a message to it waits
       on the run the pause ended, for the run Continue queues — ten at
       most, as a claim carries; anything else — given the task again, a
       mention, a list's pipeline, the task's time, a blocker clearing —
       wakes nothing here. Its note is read, so a mention after Continue
       is a note of its own.

       Asked for here, under the queue's lock, which Pause and Continue
       hold to their commit: a wake that came as Pause was pressed waited
       for it and is held now, rather than queueing a run behind the
       pause; one that came as Continue was pressed finds the pause gone
       and joins the run it queued. With a pause standing no run here is
       going, so nothing above was handed to one. */
    select p.run_id into paused from agent_pause p
    where p.workspace_id = new.workspace_id and p.agent_id = new.actor_id and p.object_id = new.object_id;
    if found then
      if (said_msg is not null or said_cmt is not null) and agent_run_waiting(paused) < 10 then
        insert into agent_run_message (id, workspace_id, run_id, message_id, comment_id, by_id, chain, mode)
        values (gen_random_uuid(), new.workspace_id, paused, said_msg, said_cmt, new.by_id, new.chain, 'next')
        on conflict do nothing;
        perform agent_run_said(paused);
      end if;
      update notification n set read_at = now(), kept_unread = false where n.id = new.id;
      return new;
    end if;
    update agent_run set state = 'failed', finished_at = now(), error_code = 'missed'
    where agent_id = new.actor_id and object_id = new.object_id and state = 'queued'
      and expires_at is not null and expires_at <= now();
    if (select count(*) from agent_run r
        where r.agent_id = new.actor_id and r.queued_at > now() - interval '1 hour') >= 30
       or (select count(*) from agent_run r
           where r.agent_id = new.actor_id and r.state = 'queued') >= 20 then
      return new;
    end if;

    /* A restart: a person's own note, and the run going marked as Stop
       marks it — `agent_run_stop` asks again who the caller is and
       whether they may. Refused, it waits for the next run. */
    /* No more than ten wait on a run: past them the message is a mention
       like any, which the run reads in the thread — nothing queued, so
       nothing is said to wait and then dropped, and no restart. */
    if record_mode is not null and agent_run_waiting((
         select r.id from agent_run r
         where r.agent_id = new.actor_id and r.object_id = new.object_id and r.state = 'queued')) >= 10 then
      record_mode := null;
    end if;

    if record_mode = 'restart' then
      if not (new.chain = 0 and not new.handed_by_token
              and exists (select 1 from agent_run_stop(going) s where s.changed)) then
        record_mode := 'next';
      end if;
    end if;

    insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason,
                           by_id, chain, handle, title, path, scheduled_for, run_now, expires_at, for_messages)
    values (gen_random_uuid(), new.workspace_id, new.actor_id, project, new.object_type, new.object_id,
            case when new.kind = 'answered' then 'answered' else new.reason::text end,
            new.by_id, new.chain, handle, title, path, s_for, s_for is not null and s_now,
            case when s_for is not null then s_until end, record_mode is not null)
    on conflict (agent_id, object_id) where state = 'queued'
      do update set expires_at = null, scheduled_for = null, run_now = false
      where s_for is null and agent_run.scheduled_for is not null
    returning id, (xmax = 0) into queued, fresh;
    if queued is not null then
      perform pg_notify('realtime', json_build_object(
        'topic', 'runner:' || new.actor_id, 'kind', 'run.queued', 'payload', json_build_object('run_id', queued))::text);
      if new.object_type::text = 'task' and project is not null then
        perform pg_notify('realtime', json_build_object(
          'topic', 'project:' || project, 'kind', 'agent.run',
          'payload', json_build_object('run_id', queued, 'task_id', new.object_id, 'agent_id', new.actor_id))::text);
      end if;
    end if;

    if record_mode is not null then
      /* The message waits on the run queued — this one, or the one it
         folded into — and is carried into its prompt. */
      select r.id into waiting from agent_run r
      where r.agent_id = new.actor_id and r.object_id = new.object_id and r.state = 'queued';
      if waiting is not null and agent_run_waiting(waiting) < 10 then
        insert into agent_run_message (id, workspace_id, run_id, message_id, comment_id, by_id, chain, mode)
        values (gen_random_uuid(), new.workspace_id, waiting, said_msg, said_cmt, new.by_id, new.chain, record_mode)
        on conflict do nothing;
        perform agent_run_said(waiting);
      end if;
    elsif not coalesce(fresh, false) then
      /* Folded into a run queued for messages: it is for this wake now too. */
      update agent_run set for_messages = false
      where agent_id = new.actor_id and object_id = new.object_id and state = 'queued' and for_messages;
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
