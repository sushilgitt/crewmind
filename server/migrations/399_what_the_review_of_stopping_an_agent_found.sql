/*
 * What the independent review of stopping an agent found,
 * 382's functions,
 * narrower:
 *
 * - `agent_hears`: a stop is let go only by a person's own press — an
 *   assignment or a mention in a session of theirs, or their Run now. The
 *   clock's wake (made as whoever set the time) and a person's own token
 *   both carried chain 0 and let it go; they are held now, as another
 *   agent's hand-off is. An agent reached by runner is past the stop.
 * - `agent_stop_work`: the agent must be where a wake would reach it — on
 *   the task's or room's project, or in a room outside every project —
 *   or nothing is done: a person on one project stopped an agent that was
 *   only on another, and its webhook was sent a title it never had. The
 *   caller must be one who may write there (`in_project`), not only see
 *   it; a tool acting for a person is refused (`via_tool`, as 379 and 381
 *   do); and a second press while a stop holds sends and logs nothing —
 *   `fresh` says which.
 * - `agent_run_stop`: the same `via_tool` and `in_project`.
 * - A change of reach, or the agent's going, takes its stops away: a
 *   leftover stop held a runner agent's hand-offs without anybody seeing.
 * - `agent_run_place`: answers only about a run the caller can see.
 */

/* ------------------------------------------------------------ the press */

drop function agent_stop_work(uuid, text, uuid);
create function agent_stop_work(p_agent uuid, p_type text, p_object uuid)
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
    /* The agent on the task's project — one that is not was never at work
       on it — and the caller one who may write there, as a mention asks. */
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
    /* The agent where a wake would reach it — on the room's project, or in
       a room outside every project — and the caller one who may write
       there. */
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
    /* A room of chosen people says its name only to an agent in it, as a
       wake does. */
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

  /* Pressed again while it holds: the first press stands — who and when —
     and nothing is sent or logged twice. */
  with made as (
    insert into agent_stop (agent_id, workspace_id, object_type, object_id, project_id, stopped_by, at)
    values (p_agent, ws, p_type::object_kind, p_object, v_project, me, v_at)
    on conflict (agent_id, object_id) do nothing
    returning 1
  )
  select exists (select 1 from made) into v_fresh;

  /* What it said it was doing there, and its wake in the room, go now. */
  with gone as (
    delete from agent_doing d
    where d.agent_id = p_agent and (d.task_id = p_object or d.conversation_id = p_object)
    returning agent_doing_fresh(d.at) as was_fresh
  )
  select coalesce(bool_or(was_fresh), false) into v_status from gone;
  delete from agent_woken w where w.agent_id = p_agent and w.conversation_id = p_object;
  /* Its notes about the thing are read: a person's next mention there is a
     new note, which sets it going again, rather than the same unread one
     (`already_named`) — webhook agents seldom mark anything read. */
  update notification n set read_at = now(), kept_unread = false
  where n.actor_id = p_agent and n.workspace_id = ws
    and n.object_type = p_type::object_kind and n.object_id = p_object and n.read_at is null;

  /* A wake about it not sent yet is not sent now. */
  update webhook_delivery d
  set delivered_at = now(), last_error = 'Not sent: a person stopped the agent here first'
  from webhook w
  where d.webhook_id = w.id and w.agent_id = p_agent and d.workspace_id = ws
    and d.delivered_at is null and d.event in ('agent.assigned', 'agent.mentioned')
    and d.payload->>'object_id' = p_object::text;

  /* And the agent told, by its webhook — signed and retried as every
     delivery, once a stop. Not a routine's: a routine is started by what
     it is sent. */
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
revoke all on function agent_stop_work(uuid, text, uuid) from public;
grant execute on function agent_stop_work(uuid, text, uuid) to tracker_app;

/* --------------------------------------------------------- a run's Stop */

create or replace function agent_run_stop(p_run uuid)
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
  /* A person's press: never an agent's, whoever connected it, nor a
     tool's acting for a person. */
  if via_tool() or exists (select 1 from agent g where g.actor_id = current_actor()) then
    return;
  end if;
  if x.project_id is not null then
    /* Seen, and a project the caller may write on, as a mention asks. */
    if x.project_id not in (select visible_projects()) or not in_project(x.project_id) then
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

/* ------------------------------------------------------------- the wake */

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

  /* Stopped here by a person: only a person's own press sets it going
     again and lets the stop go — an assignment or a mention made in a
     session of theirs (chain 0, not through a token), or their Run now. The
     clock's wake (as whoever set the time), a person's own token, and
     another agent's hand-off are held: neither queued nor sent, and the
     note read, so a person's mention after it is a note of its own. An
     agent reached by runner has no stop here: its runs have their own. */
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

/* ------------------------------------------------------ a change of reach */

create function agent_stops_end_with_reach() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_stop s where s.agent_id = new.actor_id;
  return new;
end $$;
revoke all on function agent_stops_end_with_reach() from public;

create trigger agent_stops_end_with_reach
  after update of reach, deleted_at on agent
  for each row
  when (old.reach is distinct from new.reach or (new.deleted_at is not null and old.deleted_at is null))
  execute function agent_stops_end_with_reach();

/* ------------------------------------------------------- a place in line */

/* 383's, and only about a run the caller can see — as the runs list's own
   policy has it (`ar_read`): the agent itself, the room for a room's run,
   the project for the rest. */
create or replace function agent_run_place(p_run uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select case
           when (select count(*) from agent_run x where x.agent_id = r.agent_id and x.state = 'running')
                >= coalesce((select g.concurrency from agent g where g.actor_id = r.agent_id and g.deleted_at is null), 8)
           then 1 + (
             select count(*)::int from agent_run q
             where q.agent_id = r.agent_id and q.state = 'queued'
               and (q.expires_at is null or q.expires_at > now())
               and (q.queued_at, q.id) < (r.queued_at, r.id)
               and not exists (
                 select 1 from agent_run x
                 where x.agent_id = q.agent_id and x.object_id = q.object_id and x.state = 'running'))
         end
  from agent_run r
  where r.id = p_run and r.workspace_id = current_workspace() and is_member(r.workspace_id) and r.state = 'queued'
    and (r.agent_id = current_actor()
         or case r.object_type::text
              when 'conversation' then can_see_conversation(r.object_id)
              else r.project_id is not null and r.project_id in (select visible_projects())
            end)
$$;
