/*
 * A trial run. Try run, beside Run
 * now on a task with a time, queues a run that reads and changes nothing,
 * and keeps the agent's last message: what it would have done.
 *
 * - `agent_run.trial` — written only here, by `agent_run_try`; the agent
 *   has no grant on it, so nothing the runner or the agent says can make a
 *   real run a trial or a trial real.
 * - `agent_run.answer` — the agent's last message, which the runner sends
 *   with the finish; only ever on a trial, at most 8 000 characters.
 * - A trial never takes a message while it works (`listening`).
 * - `agent_run_try` — the press, asked again as a definer: a person in a
 *   session of their own, who may write on the task's project, of an agent
 *   on the task that takes work from them, reached by runner, not paused
 *   there, whose runner said its CLI keeps a no-change mode; the task has a
 *   time; nothing of that agent's is waiting or going on it; the runner's
 *   caps hold. Fifteen minutes to be taken, then skipped as a scheduled
 *   run is.
 * - `agent_run_trial_gives_way` — a real wake on the task ends a trial of
 *   that agent's there, waiting or working, so the wake is never lost or
 *   held behind a run that may do nothing: a working one ends `stopped`
 *   with a step that says why, and its runner stops it at its next hello.
 * - `agent_run_pause` and `agent_run_continue` (migration 455), replaced:
 *   a trial is stopped, never paused, and Continue never makes one real.
 * - `api_token.run_id` and `agent_run_trial_token` — the token a trial's
 *   CLI holds: made at the claim, by the agent itself, for its own trial
 *   while it runs; read-only, kept to the task's project, twelve hours at
 *   most. `auth_lookup_api_token` answers it only while its run is
 *   `running`, and says which run it is for.
 *
 * Rows: none changed. Locks: ACCESS EXCLUSIVE on `agent_run` and
 * `api_token` for the columns and the trigger, briefly.
 */

alter table agent_run
  add column trial boolean not null default false,
  add column answer text,
  add constraint agent_run_answer_is_a_trials check (answer is null or (trial and char_length(answer) <= 8000)),
  add constraint agent_run_trial_never_listens check (not (trial and listening));

/* The finish writes the answer; the trial itself is nobody's to write. */
grant update (answer) on agent_run to tracker_app;

alter table api_token add column run_id uuid references agent_run(id) on delete cascade;
create index api_token_for_run on api_token (run_id) where run_id is not null;
/* Read so a token list and a count can leave a run's own out. */
grant select (run_id) on api_token to tracker_app;

/* ------------------------------------------------------------ the lookup */

/*
 * 384's, and a token made for a run: alive only while that run is running,
 * always read-only, and said with its run so the request knows it is a
 * trial's.
 */
drop function auth_lookup_api_token(text);
create function auth_lookup_api_token(p_hash text)
returns table (actor_id uuid, workspace_id uuid, token_id uuid, project_ids uuid[], read_only boolean, run_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
    update api_token t
    set last_used_at = now()
    where t.token_hash = p_hash
      and t.revoked_at is null
      and t.expires_at > now()
      and t.deleted_at is null
      and (t.run_id is null or exists (
        select 1 from agent_run r
        where r.id = t.run_id and r.state = 'running' and r.trial and r.agent_id = t.actor_id))
    returning t.actor_id, t.workspace_id, t.id, t.project_ids,
              t.read_only or t.run_id is not null
                or coalesce((select g.read_only from agent g where g.actor_id = t.actor_id), false),
              t.run_id;
end $$;
revoke execute on function auth_lookup_api_token(text) from public;
grant execute on function auth_lookup_api_token(text) to tracker_app;

/* ------------------------------------------------------------ the press */

create function agent_run_try(p_task uuid, p_agent uuid) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  t record;
  g record;
  ws text;
  made uuid;
begin
  /* A person's press: never an agent's, nor a tool's acting for a person. */
  if current_actor() is null or via_tool() or exists (select 1 from agent a where a.actor_id = current_actor()) then
    return null;
  end if;
  if exists (select 1 from workspace w where w.id = current_workspace() and w.plan = 'solo') then
    return null;
  end if;
  select k.id, k.workspace_id, k.project_id, k.number, k.title, k.assignee_ids into t
  from task k
  where k.id = p_task and k.workspace_id = current_workspace() and k.deleted_at is null
    and k.parent_id is null and k.repeat_at is not null
  for update;
  if not found or not is_member(t.workspace_id) then
    return null;
  end if;
  /* Seen, and a project the presser may write on, as a mention asks. */
  if t.project_id not in (select visible_projects()) or not in_project(t.project_id) then
    return null;
  end if;
  if not (p_agent = any(t.assignee_ids)) then
    return null;
  end if;
  select a.actor_id, a.cli into g from agent a
  where a.actor_id = p_agent and a.workspace_id = t.workspace_id and a.deleted_at is null
    and a.reach = 'runner' and a.stopped_at is null;
  if not found then
    return null;
  end if;
  if not exists (select 1 from project_member pm
                 where pm.project_id = t.project_id and pm.actor_id = p_agent and pm.deleted_at is null) then
    return null;
  end if;
  if not agent_takes_from(p_agent, current_actor()) then
    return null;
  end if;
  if exists (select 1 from agent_pause p where p.agent_id = p_agent and p.object_id = p_task) then
    return null;
  end if;
  /* Its runner said the CLI it runs keeps a no-change mode. */
  if not exists (
    select 1 from agent_runner p, jsonb_array_elements(p.clis) e
    where p.agent_id = p_agent and e->>'name' = g.cli and e->'trial' = 'true'::jsonb) then
    return null;
  end if;
  /* The runner's caps, counted as a wake counts them. */
  perform pg_advisory_xact_lock(hashtext('agent_run:' || p_agent::text));
  if (select count(*) from agent_run r
      where r.agent_id = p_agent and r.queued_at > now() - interval '1 hour') >= 30
     or (select count(*) from agent_run r where r.agent_id = p_agent and r.state = 'queued') >= 20 then
    return null;
  end if;
  /* Beside nothing: never folded into a real wake, nor taking one in. */
  if exists (select 1 from agent_run r
             where r.agent_id = p_agent and r.object_id = p_task and r.state in ('queued', 'running')) then
    return null;
  end if;
  select w.slug::text into ws from workspace w where w.id = t.workspace_id;
  insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason,
                         by_id, chain, handle, title, path, expires_at, trial)
  select gen_random_uuid(), t.workspace_id, p_agent, t.project_id, 'task', p_task, 'assigned',
         current_actor(), 0, pr.key || '-' || t.number, t.title,
         '/' || ws || '/' || pr.slug || '/tasks/' || t.number,
         now() + interval '15 minutes', true
  from project pr where pr.id = t.project_id
  returning id into made;
  if made is not null then
    perform pg_notify('realtime', json_build_object(
      'topic', 'runner:' || p_agent, 'kind', 'run.queued', 'payload', json_build_object('run_id', made))::text);
    perform pg_notify('realtime', json_build_object(
      'topic', 'project:' || t.project_id, 'kind', 'agent.run',
      'payload', json_build_object('run_id', made, 'task_id', p_task, 'agent_id', p_agent))::text);
  end if;
  return made;
end $$;
revoke all on function agent_run_try(uuid, uuid) from public;
grant execute on function agent_run_try(uuid, uuid) to tracker_app;

/* ------------------------------------------------- a real wake goes first */

/*
 * The trials of an agent that give way: on one thing (`p_object`), or —
 * with none — on every thing where a real run of that agent's waits.
 * Waiting, a trial ends. Working, it ends too, and says so in its steps:
 * its runner stops it at its next hello, its token dies with it, and the
 * real run is claimed as soon as it is free — a scheduled one is not left
 * to be missed behind a trial.
 *
 * `skip locked`: a trial whose row another statement holds — its claim
 * taking it, its finish ending it — is left alone, never waited for. A
 * finish holds the run before the task (its spend line); a wake holds the
 * task before the run (Run now, a change to the task). Waiting here was a
 * deadlock. One left running is ended by its runner's next hello
 * (`agent_run_trials_give_way`), or ends by itself.
 */
create function agent_run_trial_steps_aside(p_agent uuid, p_object uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  t record;
begin
  for t in
    update agent_run r set state = 'stopped', finished_at = now(), error_code = 'trial_gave_way',
                           stop_asked_at = coalesce(r.stop_asked_at, now())
    where r.id in (
      select x.id from agent_run x
      where x.agent_id = p_agent and x.trial and x.state in ('queued', 'running')
        and (case when p_object is null
                  then exists (select 1 from agent_run q
                               where q.agent_id = x.agent_id and q.object_id = x.object_id
                                 and q.state = 'queued' and not q.trial)
                  else x.object_id = p_object end)
      for update skip locked)
      and r.state in ('queued', 'running')
    returning r.id, r.workspace_id, r.started_at
  loop
    if t.started_at is not null then
      insert into agent_run_step (run_id, workspace_id, seq, kind, title)
      values (t.id, t.workspace_id,
              coalesce((select max(z.seq) from agent_run_step z where z.run_id = t.id), 0) + 1,
              'text', 'Stopped: a real run of this task started, so the trial gave way.');
    end if;
    perform agent_run_said(t.id);
  end loop;
end $$;
revoke all on function agent_run_trial_steps_aside(uuid, uuid) from public;

/* A real run's insert: the trials of its agent on its thing give way. */
create function agent_run_trial_gives_way() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not new.trial and new.state = 'queued' then
    perform agent_run_trial_steps_aside(new.agent_id, new.object_id);
  end if;
  return new;
end $$;
revoke all on function agent_run_trial_gives_way() from public;
create trigger agent_run_trial_gives_way
  before insert on agent_run
  for each row
  execute function agent_run_trial_gives_way();

/*
 * The runner's hello, as its agent: a trial of its own still working where
 * a real run of its own waits — one the wake left alone, being claimed or
 * finished as it came — gives way now, and is in this hello's stop list.
 */
create function agent_run_trials_give_way() returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if current_actor() is null or not exists (select 1 from agent g where g.actor_id = current_actor()) then
    return;
  end if;
  perform agent_run_trial_steps_aside(current_actor(), null);
end $$;
revoke all on function agent_run_trials_give_way() from public;
grant execute on function agent_run_trials_give_way() to tracker_app;

/* ------------------------------------------------------------ its token */

/*
 * Made by the agent's own claim — on the sign-in connection, as the agent —
 * for its own trial while it runs, once. The
 * hash is the server's; the token itself never reaches the database.
 */
create function agent_run_trial_token(p_run uuid, p_hash text) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  r record;
begin
  select x.id, x.workspace_id, x.agent_id, x.project_id into r from agent_run x
  where x.id = p_run and x.workspace_id = current_workspace() and x.agent_id = current_actor()
    and x.trial and x.state = 'running' and x.project_id is not null
  for update;
  if not found or p_hash is null or char_length(p_hash) not between 20 and 200 then
    return false;
  end if;
  if exists (select 1 from api_token k where k.run_id = p_run) then
    return false;
  end if;
  insert into api_token (id, workspace_id, actor_id, name, project_ids, token_hash, expires_at, read_only, run_id)
  values (gen_random_uuid(), r.workspace_id, r.agent_id, 'Trial run', array[r.project_id], p_hash,
          now() + interval '12 hours', true, p_run);
  return true;
end $$;
revoke all on function agent_run_trial_token(uuid, text) from public;
/* The sign-in role's alone, as every definer that writes a token (308, 311): the claim
   makes it on that connection, for the agent asking — `auth-definers.ts`. */
grant execute on function agent_run_trial_token(uuid, text) to tracker_auth;
revoke execute on function agent_run_trial_token(uuid, text) from tracker_app;

/* ------------------------------------------- a trial is stopped, not paused */

/*
 * Pause and Continue (migration 455) as they were, but for a trial:
 * Pause refuses one (`trial`), and Continue never queues a real run from
 * one.
 */

create or replace function agent_run_pause(p_run uuid) returns text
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
  /* A trial is stopped, never paused: Continue would queue a real run in
     its place, and its pause would hold every real wake on the task. */
  if x.trial then
    return 'trial';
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

create or replace function agent_run_continue(p_run uuid) returns table (outcome text, queued uuid)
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
  /* Never from a trial, should one have a pause: it would go on as a real run. */
  if x.trial then
    return query select 'no_pause'::text, null::uuid;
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
