/*
 * What the independent review of found.
 *
 * - The fall back asked only its first writer whether their words may
 *   still reach the agent, and carried everybody's. Now each writer is
 *   asked (`agent_run_may_hear`), as the first was.
 * - No more than ten messages wait on a queued run (`agent_run_waiting`),
 *   in `agent_hears` and in the fall back: the claim carries ten, and an
 *   eleventh was said to wait and then never handed. Past ten a message is
 *   a mention like any — the run reads it in the thread — with nothing
 *   queued, and a restart past them stops nothing.
 * - `agent_message_remove` says `stopped` when the last one out ended its
 *   run, so the application logs that stop.
 *
 * Rows: none. Locks: none past replacing three functions; the trigger on
 * `agent_run` is 430's and calls the function by name.
 */

set local lock_timeout = '3s';

/* ----------------------------------------------------------- the asks */

/*
 * Whether a writer's words may still reach the agent on a thing: a member
 * of the workspace who has joined, one the agent takes work from, and both
 * of them on the project — or, in a room outside every project, both in
 * the room. What the fall back asked of its first writer only.
 */
create function agent_run_may_hear(p_ws uuid, p_agent uuid, p_by uuid, p_project uuid, p_object uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_by is not null
    and exists (
      select 1 from membership mb
      where mb.workspace_id = p_ws and mb.actor_id = p_by and mb.deleted_at is null and mb.joined_at is not null)
    and agent_takes_from(p_agent, p_by)
    and (select bool_and(case when p_project is null then exists (
           select 1 from conversation_member cm
           where cm.conversation_id = p_object and cm.actor_id = who
             and cm.deleted_at is null and cm.joined_at is not null)
         else exists (
           select 1 from project_member pm
           where pm.project_id = p_project and pm.actor_id = who and pm.deleted_at is null) end)
         from unnest(array[p_by, p_agent]) who)
$$;
revoke all on function agent_run_may_hear(uuid, uuid, uuid, uuid, uuid) from public;

/* How many wait on a queued run for its prompt: not taken out, not sent back. */
create function agent_run_waiting(p_run uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from agent_run_message h
  where h.run_id = p_run and h.mode in ('next', 'restart') and h.removed_at is null and h.fell_back_at is null
$$;
revoke all on function agent_run_waiting(uuid) from public;

/* ------------------------------------------------------------ the remove */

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
    and r.state = 'queued'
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
