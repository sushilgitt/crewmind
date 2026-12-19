/*
 * An MCP agent's work, and a Stop that holds,
 *
 * An agent somebody starts in their own terminal is reached through MCP,
 * not by runner, and nothing of Tuff's reads its CLI. The hooks of Claude
 * Code and Codex do: after every tool a small program on the machine sends
 * the step, cleaned there, and asks whether somebody pressed Stop. This is
 * the server's half.
 *
 * - `agent_run.via` — `runner` (every run so far) or `hooks`. A hooked run
 *   is opened and closed by the server, never claimed or finished by the
 *   agent; `reason` gains `self` for it, and only for it — nobody woke the
 *   agent, it took the task up in a session somebody started.
 * - `agent_hook_session` — one CLI session of one agent: the CLI's own
 *   session id, held to the agent (one agent's id never names another's —
 *   the key is the agent and the id together), the machine, the CLI and
 *   its version, the model, the task it said it is at and the run open for
 *   it, and when it was last heard. Read by the agent, its own; written
 *   only by `agent_hook_heard`.
 * - `agent_hook_step` — steps of a session that has said no task yet:
 *   reading the task and its thread comes before the first `set_status`,
 *   and is the start of the work. Shown nowhere, read by nobody, moved to
 *   the run when it opens and dropped five minutes after they came
 *   (`agent_hook_kept`, the one place that number is written).
 * - `agent_hook_heard` — the endpoint's one statement: the session said
 *   again, a `bind` that opens the task's run (closing the one on another
 *   task), the steps, the usage, the end. Asks again what the application
 *   asked: an agent of this workspace, connected, not stopped, not reached
 *   by runner; the task visible to it and on one of its projects. A task a
 *   person stopped it on opens no run, and steps sent while it holds are
 *   dropped. A session stopped on its task stays there: a bind to another
 *   task moves nothing, so the agent cannot talk its way past a Stop with
 *   one `set_status`. A subagent (`<session>:<agent>`) is stopped by its
 *   own task's stop and by its parent's. The steps are numbered here, after
 *   the run's last, whatever the hook said — a hook that lost its count
 *   starts again from one, and its steps would otherwise be the ones the
 *   run already has. Usage with no run to add it to — none going, and its
 *   last run on the task closed more than ten minutes ago — waits on the
 *   session for the run its next bind opens.
 * - `agent_hook_runs_stale` — three minutes with neither a step, a call of
 *   the hook nor a status closes a hooked run `done`; the three minutes
 *   are `agent_doing_fresh`'s, so a run and its line go together.
 * - `agent_hook_clear` — the worker's clear-out of old pending steps and
 *   of sessions nobody heard for a week.
 * - Stop is one Stop: `agent_stop_work` (the status line's) closes the
 *   agent's hooked runs on the task `stopped` with who, and
 *   `agent_run_stop` (the run's) on a hooked run is `agent_stop_work` —
 *   the same row, the same rights, the run closed at once rather than
 *   marked for a runner that is not there. Both take the agent's hook lock
 *   before they write, so a Stop and a run opening are one after the
 *   other, never both half-seen; and the run's Stop closes a hooked run
 *   even where the agent's stop cannot be written — an agent taken off
 *   the project since — since the person may stop the run they see.
 * - A runner's runs are untouched: `agent_runs_lost` asks only of them,
 *   and an agent that comes to be reached by runner, goes or is stopped
 *   ends its hooked runs, as its runner's are ended.
 *
 * Read as before: a hooked run is a run, seen as its task (`ar_read`), its
 * steps as their run (`ars_read`). The agent writes none of it directly:
 * it has no insert on `agent_run`, its update there is held to runner
 * agents (`ar_run`), and `agent_run_moves_on` keeps every state forward.
 *
 * Rows: none changed. Locks: ACCESS EXCLUSIVE on `agent_run` for the new
 * column and checks, a scan of it for the checks, until this file commits.
 */

set local lock_timeout = '3s';

/* ------------------------------------------------------------ the run */

alter table agent_run add column via text not null default 'runner' check (via in ('runner', 'hooks'));
alter table agent_run drop constraint agent_run_reason_check;
alter table agent_run add constraint agent_run_reason_check check (reason in ('assigned', 'mentioned', 'answered', 'self'));
/* A hooked run is one nobody woke, on a task; and only a hooked run is. */
alter table agent_run add constraint agent_run_self_is_hooked check (
  (via = 'hooks') = (reason = 'self') and (via = 'runner' or object_type::text = 'task'));

/* An agent's hooked runs going, for the caps and the clear-out. */
create index agent_run_hooked_going on agent_run (agent_id) where via = 'hooks' and state = 'running';

/* The one place the five minutes are written. */
create function agent_hook_kept(came timestamptz) returns boolean
language sql stable as $$ select came > now() - interval '5 minutes' $$;

/* ------------------------------------------------------------ the session */

create table agent_hook_session (
  id uuid primary key,
  workspace_id uuid not null references workspace(id) on delete cascade,
  agent_id uuid not null references actor(id) on delete cascade,
  /* The CLI's own id for the session — what the hook is handed. */
  session text not null check (session ~ '^[A-Za-z0-9._:-]{1,200}$'),
  machine text not null check (char_length(machine) between 1 and 100),
  cli text not null check (cli ~ '^[a-z][a-z0-9-]{0,19}$'),
  cli_version text check (char_length(cli_version) <= 40),
  model text check (char_length(model) <= 80),
  /* The task it said it is at, and its last run there — going, or closed
     since; null before its first and once it said it is somewhere else. */
  task_id uuid references task(id) on delete set null,
  run_id uuid references agent_run(id) on delete set null,
  /* What its turns spent while it had no run to add it to — before its
     first bind — added to the run that bind opens. */
  tokens_input bigint not null default 0 check (tokens_input >= 0),
  tokens_output bigint not null default 0 check (tokens_output >= 0),
  tokens_cache_read bigint not null default 0 check (tokens_cache_read >= 0),
  tokens_cache_write bigint not null default 0 check (tokens_cache_write >= 0),
  cost_usd numeric(14, 6) check (cost_usd >= 0 and cost_usd <= 99999999),
  made_at timestamptz not null default now(),
  heard_at timestamptz not null default now(),
  unique (agent_id, session)
);
create index agent_hook_session_in_workspace on agent_hook_session (workspace_id);
create index agent_hook_session_heard on agent_hook_session (heard_at);
create index agent_hook_session_of_run on agent_hook_session (run_id) where run_id is not null;

create table agent_hook_step (
  session_id uuid not null references agent_hook_session(id) on delete cascade,
  workspace_id uuid not null references workspace(id) on delete cascade,
  seq int not null check (seq >= 0),
  kind text not null check (kind in ('thought', 'tool', 'text', 'error')),
  title text not null check (char_length(title) <= 200),
  detail text check (char_length(detail) <= 4096),
  at timestamptz not null default now(),
  tool text check (char_length(tool) between 1 and 100),
  act text check (act in ('command', 'edit', 'read')),
  path text check (
    char_length(path) between 1 and 300
    and path !~ '^[/\\~]'
    and path !~ '^[A-Za-z]:'
    and path !~ '(^|/)\.\.(/|$)'
    and path !~ '[[:cntrl:]]'),
  came_at timestamptz not null default now(),
  primary key (session_id, seq)
);
create index agent_hook_step_came on agent_hook_step (came_at);

alter table agent_hook_session enable row level security;
alter table agent_hook_step enable row level security;

/* Its own sessions, to the agent alone. Nothing written but by the definers. */
create policy ahs_read on agent_hook_session for select to tracker_app using (
  workspace_id = current_workspace() and agent_id = current_actor());
grant select on agent_hook_session to tracker_app;
/* `agent_hook_step`: no policy and no grant — shown nowhere. */

/* ------------------------------------------------------------ heard */

/*
 * What the hook said, in one statement. `p_bind` is a task the application
 * found visible to the agent, or null; asked again here. `p_steps` are cut
 * and their paths checked by the application already — the table's checks
 * are the floor under that; their `seq` is the hook's order within the
 * call and nothing more, since they are numbered here. `p_usage` is what
 * the turn spent. Answers the session's task, the run open for it after,
 * the runs whose state changed (to be said on their task's socket), and
 * the run the usage was added to, if any (so its spend line is written) —
 * its own column, since the call that adds a turn's usage may be the one
 * that closes the run.
 */
create function agent_hook_heard(
  p_session text, p_machine text, p_cli text, p_cli_version text, p_model text,
  p_bind uuid, p_steps jsonb, p_usage jsonb, p_end boolean, p_kept int)
returns table (task_id uuid, run_id uuid, changed uuid[], counted uuid)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  ws uuid := current_workspace();
  me uuid := current_actor();
  v_by uuid;
  s record;
  v_run uuid;
  v_run_task uuid;
  v_last uuid;
  v_last_task uuid;
  v_last_done timestamptz;
  v_task uuid;
  v_parent_task uuid;
  v_changed uuid[] := '{}';
  v_counted uuid;
  v_spent uuid;
  t record;
  v_held boolean;
  v_stopper uuid;
  v_from timestamptz;
begin
  if ws is null or me is null or not is_member(ws) then
    return;
  end if;
  /* An agent of this workspace, connected, not stopped, and not reached by
     runner — a runner's work already has its window. */
  select g.created_by into v_by from agent g
  where g.actor_id = me and g.workspace_id = ws and g.deleted_at is null and g.stopped_at is null
    and g.reach <> 'runner';
  if not found then
    return;
  end if;
  /* One call of an agent's at a time: its sessions, caps and runs — and a
     person's Stop of it (`agent_stop_work`, `agent_run_stop`) takes the
     same lock, so a run never opens across a Stop being written. */
  perform pg_advisory_xact_lock(hashtext('agent_hook:' || me::text));

  select * into s from agent_hook_session x
  where x.agent_id = me and x.workspace_id = ws and x.session = p_session
  for update;
  if not found then
    /* A hundred sessions an agent at most. Past them the quietest goes —
       one quiet for over an hour, with no run going, no person's stop on
       its task and no subagent of its own heard within the hour: a run, a
       Stop or a parent whose subagents still work, lost with it. A session
       heard within the hour is somebody's terminal, and fifty people's
       worth of new ones must not push it out. With none like that, nothing
       opens. A subagent's key is its parent's and a colon, compared as
       text — `like` would read the `_` a session id may hold as any
       character. */
    if (select count(*) from agent_hook_session x where x.agent_id = me) >= 100 then
      delete from agent_hook_session x
      where x.id = (
        select q.id from agent_hook_session q
        where q.agent_id = me
          and q.heard_at < now() - interval '1 hour'
          and not exists (select 1 from agent_run r where r.id = q.run_id and r.state = 'running')
          and not exists (select 1 from agent_stop a where a.agent_id = me and a.object_id = q.task_id)
          and not exists (
            select 1 from agent_hook_session k
            where k.agent_id = me and starts_with(k.session, q.session || ':')
              and k.heard_at >= now() - interval '1 hour')
        order by q.heard_at, q.id
        limit 1);
      if not found then
        return query select null::uuid, null::uuid, '{}'::uuid[], null::uuid;
        return;
      end if;
    end if;
    insert into agent_hook_session (id, workspace_id, agent_id, session, machine, cli, cli_version, model)
    values (gen_random_uuid(), ws, me, p_session, p_machine, p_cli, p_cli_version, p_model)
    returning * into s;
  else
    update agent_hook_session x
    set machine = p_machine, cli = p_cli, cli_version = coalesce(p_cli_version, x.cli_version),
        model = coalesce(p_model, x.model), heard_at = now()
    where x.id = s.id;
  end if;
  v_task := s.task_id;

  /* A subagent's session is `<session>:<agent>`: a Stop on its parent's
     task holds it as well as one on its own. */
  if strpos(p_session, ':') > 0 then
    select x.task_id into v_parent_task from agent_hook_session x
    where x.agent_id = me and x.workspace_id = ws and x.session = split_part(p_session, ':', 1);
  end if;

  /* Its last run, going or closed since; and its run, while still going. */
  select r.id, r.object_id, r.finished_at into v_last, v_last_task, v_last_done from agent_run r
  where r.id = s.run_id and r.agent_id = me and r.via = 'hooks';
  select r.id, r.object_id into v_run, v_run_task from agent_run r
  where r.id = v_last and r.state = 'running';

  /* A run going where it may no longer be: a person's stop written there
     ends it stopped, with who — and for a subagent a stop on its parent's
     task as well, with whoever stopped the parent, since the Stop holds
     the subagent from then on and a run left going would say it still
     works; the agent taken off the project, or the task out of its sight,
     ends it done. */
  if v_run is not null then
    select a.stopped_by into v_stopper from agent_stop a
    where a.agent_id = me and a.object_id in (v_run_task, v_parent_task)
    order by (a.object_id = v_run_task) desc
    limit 1;
    if found then
      update agent_run set state = 'stopped', finished_at = now(), stopped_by = v_stopper, stop_asked_at = now()
      where id = v_run and state = 'running';
      v_changed := v_changed || v_run;
      v_run := null;
    elsif not exists (
      select 1 from task tk
      where tk.id = v_run_task and tk.workspace_id = ws and tk.deleted_at is null
        and tk.project_id in (select visible_projects())
        and exists (select 1 from project_member pm
                    where pm.project_id = tk.project_id and pm.actor_id = me and pm.deleted_at is null)) then
      update agent_run set state = 'done', finished_at = now() where id = v_run and state = 'running';
      v_changed := v_changed || v_run;
      v_run := null;
    end if;
  end if;

  /* Which task: one it can see, on one of its projects, not in the bin. */
  if p_bind is not null then
    select tk.id, tk.project_id, tk.title, tk.number, pr.key, pr.slug, w.slug::text as ws_slug into t
    from task tk join project pr on pr.id = tk.project_id join workspace w on w.id = tk.workspace_id
    where tk.id = p_bind and tk.workspace_id = ws and tk.deleted_at is null
      and tk.project_id in (select visible_projects())
      and exists (select 1 from project_member pm
                  where pm.project_id = tk.project_id and pm.actor_id = me and pm.deleted_at is null);
    /* Stopped on its task, it stays there: another task's bind moves
       nothing, and the Stop goes on being its answer. */
    if found and (v_task is null or v_task = t.id
                  or not exists (select 1 from agent_stop a where a.agent_id = me and a.object_id = v_task)) then
      /* At another task now: the run on the last one is done. */
      if v_run is not null and v_run_task <> t.id then
        update agent_run set state = 'done', finished_at = now() where id = v_run and state = 'running';
        v_changed := v_changed || v_run;
        v_run := null;
      end if;
      v_task := t.id;
      v_held := exists (select 1 from agent_stop a where a.agent_id = me and a.object_id in (t.id, v_parent_task));
      /* A run opens unless a person stopped it there, and within its caps:
         twenty going at once and sixty opened an hour an agent. */
      if v_run is null and not v_held
         and (select count(*) from agent_run r where r.agent_id = me and r.via = 'hooks' and r.state = 'running') < 20
         and (select count(*) from agent_run r
              where r.agent_id = me and r.via = 'hooks' and r.queued_at > now() - interval '1 hour') < 60 then
        /* Started when its first step kept was taken: reading the task
           before saying so is the start of the work. And what its turns
           spent before it, waiting on the session, is the run's. */
        select least(now(), min(h.at)) into v_from from agent_hook_step h
        where h.session_id = s.id and agent_hook_kept(h.came_at);
        insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason, via,
                               by_id, handle, title, path, state, queued_at, started_at,
                               machine, cli, cli_version, model,
                               tokens_input, tokens_output, tokens_cache_read, tokens_cache_write, cost_usd)
        values (gen_random_uuid(), ws, me, t.project_id, 'task', t.id, 'self', 'hooks',
                v_by, t.key || '-' || t.number, t.title, '/' || t.ws_slug || '/' || t.slug || '/tasks/' || t.number,
                'running', coalesce(v_from, now()), coalesce(v_from, now()),
                p_machine, p_cli, coalesce(p_cli_version, s.cli_version), coalesce(p_model, s.model),
                nullif(s.tokens_input, 0), nullif(s.tokens_output, 0), nullif(s.tokens_cache_read, 0),
                nullif(s.tokens_cache_write, 0), s.cost_usd)
        returning id into v_run;
        v_changed := v_changed || v_run;
        if s.tokens_input + s.tokens_output + s.tokens_cache_read + s.tokens_cache_write > 0 or s.cost_usd > 0 then
          v_counted := v_run;
        end if;
        update agent_hook_session x
        set tokens_input = 0, tokens_output = 0, tokens_cache_read = 0, tokens_cache_write = 0, cost_usd = null
        where x.id = s.id;
        /* Numbered from one in the run, in the order they came. */
        insert into agent_run_step (run_id, workspace_id, seq, kind, title, detail, at, tool, act, path)
        select v_run, ws, (row_number() over (order by h.seq))::int, h.kind, h.title, h.detail, h.at, h.tool, h.act, h.path
        from agent_hook_step h
        where h.session_id = s.id and agent_hook_kept(h.came_at);
        delete from agent_hook_step h where h.session_id = s.id;
      end if;
    end if;
  end if;

  /* The steps: to the run going, numbered after its last; dropped while a
     person's stop holds on its task (or its parent's); kept for five
     minutes otherwise, under the session alone. */
  if jsonb_array_length(coalesce(p_steps, '[]'::jsonb)) > 0 then
    if v_run is not null then
      insert into agent_run_step (run_id, workspace_id, seq, kind, title, detail, at, tool, act, path)
      select v_run, ws,
             coalesce((select max(z.seq) from agent_run_step z where z.run_id = v_run), 0) + e.n::int,
             x.kind, x.title, x.detail,
             greatest(r.started_at, least(coalesce(x.at, now()), now())), x.tool, x.act, x.path
      from jsonb_array_elements(p_steps) with ordinality as e(v, n)
      cross join lateral jsonb_to_record(e.v)
        as x(kind text, title text, detail text, at timestamptz, tool text, act text, path text)
      join agent_run r on r.id = v_run;
      delete from agent_run_step
      where agent_run_step.run_id = v_run and seq < (
        select z.seq from agent_run_step z where z.run_id = v_run order by z.seq desc offset p_kept - 1 limit 1);
    elsif not exists (select 1 from agent_stop a where a.agent_id = me and a.object_id in (v_task, v_parent_task)) then
      insert into agent_hook_step (session_id, workspace_id, seq, kind, title, detail, at, tool, act, path)
      select s.id, ws,
             coalesce((select max(z.seq) from agent_hook_step z where z.session_id = s.id), 0) + e.n::int,
             x.kind, x.title, x.detail,
             greatest(now() - interval '5 minutes', least(coalesce(x.at, now()), now())), x.tool, x.act, x.path
      from jsonb_array_elements(p_steps) with ordinality as e(v, n)
      cross join lateral jsonb_to_record(e.v)
        as x(kind text, title text, detail text, at timestamptz, tool text, act text, path text);
      delete from agent_hook_step
      where session_id = s.id and seq < (
        select z.seq from agent_hook_step z where z.session_id = s.id order by z.seq desc offset p_kept - 1 limit 1);
    end if;
  end if;

  /* What the turn spent: to the run going; or to its last run on the task
     it is still at when that closed within ten minutes — a Stop, three
     quiet minutes, or this very call, which read it still going — since
     the turn was spent there; or else kept on the session for the run its
     next bind opens. A
     run closed long ago is somebody's finished account, read and perhaps
     paid for: a turn an hour on is new work, not more of it. And the model
     it said. */
  v_spent := coalesce(v_run, case when v_last_task = v_task and coalesce(v_last_done, now()) > now() - interval '10 minutes' then v_last end);
  if p_usage is not null and v_spent is null then
    update agent_hook_session x set
      tokens_input = x.tokens_input + coalesce((p_usage->>'input')::bigint, 0),
      tokens_output = x.tokens_output + coalesce((p_usage->>'output')::bigint, 0),
      tokens_cache_read = x.tokens_cache_read + coalesce((p_usage->>'cache_read')::bigint, 0),
      tokens_cache_write = x.tokens_cache_write + coalesce((p_usage->>'cache_write')::bigint, 0),
      cost_usd = case when p_usage->>'cost_usd' is null then x.cost_usd
                      else least(coalesce(x.cost_usd, 0) + (p_usage->>'cost_usd')::numeric, 99999999) end
    where x.id = s.id;
  elsif v_spent is not null and (p_usage is not null or (p_model is not null and v_spent = v_run)) then
    update agent_run r set
      model = case when r.id = v_run then coalesce(p_model, r.model) else r.model end,
      tokens_input = case when p_usage is null then r.tokens_input
                          else coalesce(r.tokens_input, 0) + coalesce((p_usage->>'input')::bigint, 0) end,
      tokens_output = case when p_usage is null then r.tokens_output
                           else coalesce(r.tokens_output, 0) + coalesce((p_usage->>'output')::bigint, 0) end,
      tokens_cache_read = case when p_usage is null then r.tokens_cache_read
                               else coalesce(r.tokens_cache_read, 0) + coalesce((p_usage->>'cache_read')::bigint, 0) end,
      tokens_cache_write = case when p_usage is null then r.tokens_cache_write
                                else coalesce(r.tokens_cache_write, 0) + coalesce((p_usage->>'cache_write')::bigint, 0) end,
      cost_usd = case when p_usage is null or p_usage->>'cost_usd' is null then r.cost_usd
                      else least(coalesce(r.cost_usd, 0) + (p_usage->>'cost_usd')::numeric, 99999999) end
    where r.id = v_spent;
    if p_usage is not null then
      v_counted := v_spent;
    end if;
  end if;

  /* The session ended: its run is done. */
  if p_end and v_run is not null then
    update agent_run set state = 'done', finished_at = now() where id = v_run and state = 'running';
    v_changed := v_changed || v_run;
  end if;

  /* Its last run on its task stays named, going or not, for the usage of
     the turn that ends after it closed. */
  update agent_hook_session x
  set task_id = v_task, run_id = coalesce(v_run, case when v_last_task = v_task then v_last end)
  where x.id = s.id;
  return query select v_task, case when p_end then null else v_run end, v_changed, v_counted;
end $$;
revoke all on function agent_hook_heard(text, text, text, text, text, uuid, jsonb, jsonb, boolean, int) from public;
grant execute on function agent_hook_heard(text, text, text, text, text, uuid, jsonb, jsonb, boolean, int) to tracker_app;

/*
 * The worker's: hooked runs with neither a step, a call of the hook nor a
 * status for three minutes, done. Answers the runs closed.
 */
create function agent_hook_runs_stale()
returns table (id uuid, agent_id uuid, project_id uuid, object_type text, object_id uuid)
language sql volatile security definer set search_path = public, pg_temp as $$
  update agent_run r set state = 'done', finished_at = now()
  where r.via = 'hooks' and r.state = 'running'
    and not agent_doing_fresh(greatest(
      r.started_at,
      (select max(s.at) from agent_run_step s where s.run_id = r.id),
      (select max(h.heard_at) from agent_hook_session h where h.run_id = r.id),
      (select d.at from agent_doing d where d.agent_id = r.agent_id and d.task_id = r.object_id)))
  returning r.id, r.agent_id, r.project_id, r.object_type::text, r.object_id
$$;
revoke all on function agent_hook_runs_stale() from public;
grant execute on function agent_hook_runs_stale() to tracker_worker;

/* The worker's clear-out: steps no run took in five minutes, and sessions quiet for a week. */
create function agent_hook_clear() returns int
language sql volatile security definer set search_path = public, pg_temp as $$
  with steps as (delete from agent_hook_step where not agent_hook_kept(came_at) returning 1),
       sessions as (delete from agent_hook_session where heard_at < now() - interval '7 days' returning 1)
  select ((select count(*) from steps) + (select count(*) from sessions))::int
$$;
revoke all on function agent_hook_clear() from public;
grant execute on function agent_hook_clear() to tracker_worker;

/* ------------------------------------------------------------ the runner's, untouched */

/* 343's, of a runner's runs alone: a hooked run has no runner to lose. */
create or replace function agent_runs_lost()
returns table (id uuid, agent_id uuid, project_id uuid, object_type text, object_id uuid)
language sql security definer set search_path = public, pg_temp as $$
  update agent_run r set state = 'failed', finished_at = now(), error_code = 'runner_lost'
  where r.state = 'running' and r.via = 'runner'
    and coalesce(r.started_at, r.queued_at) < now() - interval '5 minutes'
    and not exists (
      select 1 from agent_runner p
      where p.agent_id = r.agent_id and p.hello_at > now() - interval '5 minutes')
  returning r.id, r.agent_id, r.project_id, r.object_type::text, r.object_id
$$;

/* 440's, of a runner's runs alone: a hooked run was queued by no note. */
create or replace function agent_run_why() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.why is null and new.object_type::text = 'task' and new.via = 'runner' then
    select case when n.kind in ('passed', 'unblocked') then n.kind end into new.why
    from notification n
    where n.workspace_id = new.workspace_id and n.actor_id = new.agent_id and n.object_id = new.object_id
      and n.created_at >= now() - interval '5 seconds'
    order by n.created_at desc, n.id desc
    limit 1;
  end if;
  return new;
end $$;

/*
 * An agent that comes to be reached by runner, goes, or is stopped ends its
 * hooked runs, as its runner's are ended (`agent_runs_end_with_reach`):
 * nothing more will be heard for them.
 */
create function agent_hook_runs_end_with_reach() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
begin
  for r in
    update agent_run set state = 'failed', finished_at = now(),
                         error_code = case when new.reach = 'runner' and new.deleted_at is null and new.stopped_at is null
                                           then 'reach_changed' else 'disconnected' end
    where agent_id = new.actor_id and via = 'hooks' and state = 'running'
    returning id, project_id, object_id
  loop
    if r.project_id is not null then
      perform pg_notify('realtime', json_build_object(
        'topic', 'project:' || r.project_id, 'kind', 'agent.run',
        'payload', json_build_object('run_id', r.id, 'task_id', r.object_id, 'agent_id', new.actor_id))::text);
    end if;
  end loop;
  return new;
end $$;
revoke all on function agent_hook_runs_end_with_reach() from public;
create trigger agent_hook_runs_end_with_reach
  after update of reach, deleted_at, stopped_at on agent
  for each row
  when (old.reach <> 'runner' and (new.reach = 'runner'
        or (new.deleted_at is not null and old.deleted_at is null)
        or (new.stopped_at is not null and old.stopped_at is null)))
  execute function agent_hook_runs_end_with_reach();

/* ------------------------------------------------------------ one Stop */

/*
 * 399's, and the agent's hooked runs on the task closed `stopped` with who:
 * the status line's Stop and the run's are the same press. Every gate
 * before it is as it was.
 */
create or replace function agent_stop_work(p_agent uuid, p_type text, p_object uuid)
returns table (project_id uuid, had_status boolean, sent boolean, fresh boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  ws uuid := current_workspace();
  me uuid := current_actor();
  v_project uuid;
  v_handle text;
  v_title text;
  v_path text;
  v_slug text;
  v_at timestamptz := now();
  v_status boolean;
  v_sent boolean := false;
  v_fresh boolean;
begin
  if ws is null or me is null or not is_member(ws) then
    return;
  end if;
  /* A person's press: never an agent's, whoever connected it, nor a
     tool's acting for a person. */
  if via_tool() or exists (select 1 from agent g where g.actor_id = me) then
    return;
  end if;
  /* An agent of this workspace, still connected, and not reached by runner
     — its runs have their own Stop. */
  if not exists (
    select 1 from agent g
    where g.actor_id = p_agent and g.workspace_id = ws and g.deleted_at is null and g.reach <> 'runner') then
    return;
  end if;
  select w.slug::text into v_slug from workspace w where w.id = ws;
  if p_type = 'task' then
    select t.project_id, pr.key || '-' || t.number, t.title, '/' || v_slug || '/' || pr.slug || '/tasks/' || t.number
    into v_project, v_handle, v_title, v_path
    from task t join project pr on pr.id = t.project_id
    where t.id = p_object and t.workspace_id = ws and t.deleted_at is null
      and t.project_id in (select visible_projects());
    if not found then
      return;
    end if;
    if not exists (
         select 1 from project_member pm
         where pm.project_id = v_project and pm.actor_id = p_agent and pm.deleted_at is null)
       or not in_project(v_project) then
      return;
    end if;
  elsif p_type = 'conversation' then
    if not can_see_conversation(p_object) then
      return;
    end if;
    select c.project_id, c.name, '/' || v_slug || '/chat/' || c.id
    into v_project, v_title, v_path
    from conversation c
    where c.id = p_object and c.workspace_id = ws and c.deleted_at is null;
    if not found then
      return;
    end if;
    if v_project is not null then
      if not exists (
           select 1 from project_member pm
           where pm.project_id = v_project and pm.actor_id = p_agent and pm.deleted_at is null)
         or not in_project(v_project) then
        return;
      end if;
    elsif not exists (
      select 1 from conversation_member cm
      where cm.conversation_id = p_object and cm.actor_id = p_agent
        and cm.deleted_at is null and cm.joined_at is not null) then
      return;
    end if;
    if exists (select 1 from conversation c where c.id = p_object and c.chosen)
       and not exists (
         select 1 from conversation_member cm
         where cm.conversation_id = p_object and cm.actor_id = p_agent
           and cm.deleted_at is null and cm.joined_at is not null) then
      v_title := null;
    end if;
  else
    return;
  end if;
  if not agent_takes_from(p_agent, me) then
    return;
  end if;

  /* The agent's hook lock, which `agent_hook_heard` holds while it opens a
     run: the stop is written before a run opens or after it, never while. */
  perform pg_advisory_xact_lock(hashtext('agent_hook:' || p_agent::text));

  with made as (
    insert into agent_stop (agent_id, workspace_id, object_type, object_id, project_id, stopped_by, at)
    values (p_agent, ws, p_type::object_kind, p_object, v_project, me, v_at)
    on conflict (agent_id, object_id) do nothing
    returning 1
  )
  select exists (select 1 from made) into v_fresh;

  /* Its hooked runs there end now, stopped by this press: its hook hears
     it in the answer to its next step, and refuses every tool but the
     report from then on. */
  update agent_run r set state = 'stopped', finished_at = now(), stopped_by = me, stop_asked_at = now()
  where r.agent_id = p_agent and r.workspace_id = ws and r.object_id = p_object
    and r.via = 'hooks' and r.state = 'running';

  with gone as (
    delete from agent_doing d
    where d.agent_id = p_agent and (d.task_id = p_object or d.conversation_id = p_object)
    returning agent_doing_fresh(d.at) as was_fresh
  )
  select coalesce(bool_or(was_fresh), false) into v_status from gone;
  delete from agent_woken w where w.agent_id = p_agent and w.conversation_id = p_object;
  update notification n set read_at = now(), kept_unread = false
  where n.actor_id = p_agent and n.workspace_id = ws
    and n.object_type = p_type::object_kind and n.object_id = p_object and n.read_at is null;

  update webhook_delivery d
  set delivered_at = now(), last_error = 'Not sent: a person stopped the agent here first'
  from webhook w
  where d.webhook_id = w.id and w.agent_id = p_agent and d.workspace_id = ws
    and d.delivered_at is null and d.event in ('agent.assigned', 'agent.mentioned')
    and d.payload->>'object_id' = p_object::text;

  if v_fresh then
    with q as (
      insert into webhook_delivery (id, workspace_id, webhook_id, event, payload)
      select gen_random_uuid(), ws, w.id, 'agent.stopped',
             jsonb_build_object('agent_id', p_agent, 'object_type', p_type, 'object_id', p_object,
                                'handle', v_handle, 'title', v_title, 'path', v_path,
                                'by_name', (select a.name from actor a where a.id = me),
                                'stopped_at', v_at)
      from agent g
      join webhook w on w.agent_id = g.actor_id and w.workspace_id = g.workspace_id
        and w.enabled and w.deleted_at is null and w.shape = 'tuff'
      where g.actor_id = p_agent and g.workspace_id = ws and g.deleted_at is null and g.reach = 'webhook'
      returning 1
    )
    select exists (select 1 from q) into v_sent;
  end if;

  return query select v_project, v_status, v_sent, v_fresh;
end $$;

/*
 * 399's, and a hooked run's Stop is the status line's: `agent_stop_work`,
 * which writes the agent's stop on the task and closes the run `stopped`.
 * Where that writes nothing — the agent taken off the project since, the
 * task gone — the run is still closed `stopped` by this press: its reader
 * may stop what they see, and a run left going would say the agent is
 * still at it. A runner's run is marked for its runner, as before.
 */
create or replace function agent_run_stop(p_run uuid)
returns table (state text, agent_id uuid, project_id uuid, object_type text, object_id uuid, changed boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  x record;
  w record;
  v_agent uuid;
begin
  /* A hooked run's agent's hook lock before its row's: `agent_hook_heard`
     takes them in that order, and the other order could wait on it for
     ever. Neither column of the run ever changes. */
  select r.agent_id into v_agent from agent_run r
  where r.id = p_run and r.workspace_id = current_workspace() and r.via = 'hooks';
  if found then
    perform pg_advisory_xact_lock(hashtext('agent_hook:' || v_agent::text));
  end if;
  select r.* into x from agent_run r
  where r.id = p_run and r.workspace_id = current_workspace()
  for update;
  if not found or not is_member(x.workspace_id) then
    return;
  end if;
  if via_tool() or exists (select 1 from agent g where g.actor_id = current_actor()) then
    return;
  end if;
  if x.project_id is not null then
    if x.project_id not in (select visible_projects()) or not in_project(x.project_id) then
      return;
    end if;
  elsif x.object_type::text <> 'conversation' or not can_see_conversation(x.object_id) then
    return;
  end if;
  if not agent_takes_from(x.agent_id, current_actor()) then
    return;
  end if;
  if x.via = 'hooks' then
    if x.state <> 'running' then
      return query select x.state, x.agent_id, x.project_id, x.object_type::text, x.object_id, false;
      return;
    end if;
    select * into w from agent_stop_work(x.agent_id, 'task', x.object_id);
    if not found then
      update agent_run r set state = 'stopped', finished_at = now(), stopped_by = current_actor(), stop_asked_at = now()
      where r.id = p_run and r.state = 'running';
    end if;
    return query select 'stopped'::text, x.agent_id, x.project_id, x.object_type::text, x.object_id, true;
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
