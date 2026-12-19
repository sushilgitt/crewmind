/*
 * A message to an agent while it works in the same room reaches the run
 * under way.
 *
 * A second message in a room where an agent reached by runner was already
 * working waited behind the run until it ended (`agent_run_one_queued`, and
 * the claim takes nothing on a thing with a run going). On 29 November
 * "which model are you on?" waited ten minutes while the agent ran a full
 * check. Claude Code started with streaming input takes a new message
 * between its steps, as it does in a terminal; so when the run's CLI can,
 * the message is handed to that run instead of queueing another.
 *
 * - `agent_run.listening` — the runner says, in every hello, which of its
 *   runs can take a message now (`listening` in the hello). Only those are
 *   handed one; a CLI without the mode keeps today's queue.
 * - `agent_run_message` — a message handed to a run: the run, the message,
 *   who wrote it and its chain; when its runner gave it to the CLI
 *   (`taken_at`), or when it went back to the queue (`fell_back_at`). A
 *   service record of the room, like the run; not a fifth entity.
 * - `agent_hears` — migration 344's, and one branch before the run is
 *   queued: a mention in a room (a direct message to the agent is one,
 *   migration 267) where this agent has a run going on that room, listening,
 *   not being stopped, with nothing queued behind it and fewer than twenty
 *   messages handed to it already, is handed to that run. The note was
 *   written, so every gate stood before it — whom the agent takes work from
 *   (341), the chain, nothing from GitHub. The message is the one the
 *   application is writing (`app.said_message`, set by `writeMessage` for
 *   its own notes), and only if it is in that room and by whoever the note
 *   is from; a note from anywhere else queues a run as before. The run is
 *   locked (`for update`), so a finish at the same moment either sees the
 *   message and sends it back, or the message sees the run finished and
 *   queues a run.
 * - `agent_run_messages_took` — the runner says which it gave the CLI,
 *   only of its own runs still running.
 * - `agent_run_messages_fall_back` — a run that ends with a message its
 *   runner never gave the CLI (it ended first, or the runner never heard)
 *   queues a run on the room as the message would have: nothing is lost.
 *   Every gate a wake meets is asked again then — Duo, the agent still
 *   reached by runner and in the room, the writer still in the workspace
 *   and the room, still one it takes work from — under the queue's own
 *   lock and caps; one that fails queues nothing.
 *
 * Rows: none changed. Locks: ACCESS EXCLUSIVE on `agent_run` for its new
 * column (a default that is a constant, no rewrite) and the trigger, until
 * this file commits.
 */

set local lock_timeout = '3s';

/* ------------------------------------------------------------ listening */

alter table agent_run add column listening boolean not null default false;
/* 344's columns, and this one: the hello writes it. */
grant update (listening) on agent_run to tracker_app;

/* ------------------------------------------------------- the hand-offs */

create table agent_run_message (
  id uuid primary key,
  workspace_id uuid not null references workspace(id) on delete cascade,
  run_id uuid not null references agent_run(id) on delete cascade,
  message_id uuid not null references message(id) on delete cascade,
  by_id uuid references actor(id) on delete set null,
  chain int,
  handed_at timestamptz not null default now(),
  taken_at timestamptz,
  fell_back_at timestamptz,
  unique (run_id, message_id)
);
/* What a hello hands over: those neither taken nor sent back. */
create index agent_run_message_waiting on agent_run_message (run_id, handed_at)
  where taken_at is null and fell_back_at is null;

alter table agent_run_message enable row level security;
/* Seen as its run is: by whoever sees the room, and by the agent, its own. */
create policy arm_read on agent_run_message for select to tracker_app using (
  workspace_id = current_workspace()
  and exists (select 1 from agent_run r where r.id = agent_run_message.run_id));
grant select on agent_run_message to tracker_app;

/*
 * The runner gave these to its CLI. Only of the agent's own runs that are
 * running, while it is reached by runner; one already taken or sent back
 * stays as it was. Answers how many it marked.
 */
create function agent_run_messages_took(p_ids uuid[]) returns int
language sql volatile security definer set search_path = public, pg_temp as $$
  with t as (
    update agent_run_message h set taken_at = now()
    from agent_run r
    where h.id = any(p_ids) and h.taken_at is null and h.fell_back_at is null
      and r.id = h.run_id and r.workspace_id = current_workspace() and h.workspace_id = r.workspace_id
      and r.agent_id = current_actor() and r.state = 'running' and agent_is_runner(current_actor())
    returning 1)
  select count(*)::int from t
$$;
revoke all on function agent_run_messages_took(uuid[]) from public;
grant execute on function agent_run_messages_took(uuid[]) to tracker_app;

/*
 * A run ended with messages its CLI never had: they go back to the queue,
 * as one run on the room, from whoever wrote the first of them that would
 * still wake the agent — asked again now, as a wake is asked: the
 * workspace not on Duo, the agent still reached by runner and still in the
 * room (or on its project), the writer still in the workspace and the room
 * (or on its project), and still one the agent takes work from. Then under
 * the queue's own advisory lock and caps (thirty an hour, twenty waiting),
 * folded into a run already queued there, as a second wake is. Whatever
 * fails, the messages are marked sent back and nothing is queued.
 */
create function agent_run_messages_fall_back() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  h record;
  giver record;
  queued uuid;
  room record;
begin
  update agent_run_message set fell_back_at = now()
  where run_id = new.id and taken_at is null and fell_back_at is null;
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
  select c.id, c.project_id into room from conversation c
  where c.id = new.object_id and c.workspace_id = new.workspace_id and c.deleted_at is null;
  if not found then
    return null;
  end if;
  /* Somebody is in the room as a wake asks it: on its project, or a joined member of a room with none. */
  for h in
    select x.by_id, x.chain from agent_run_message x join message m on m.id = x.message_id
    where x.run_id = new.id and x.fell_back_at = now() and m.deleted_at is null
    order by x.handed_at, x.id
  loop
    select h.by_id as id into giver
    where h.by_id is not null
      and exists (
        select 1 from membership mb
        where mb.workspace_id = new.workspace_id and mb.actor_id = h.by_id
          and mb.deleted_at is null and mb.joined_at is not null)
      and agent_takes_from(new.agent_id, h.by_id)
      and (select bool_and(case when room.project_id is null then exists (
             select 1 from conversation_member cm
             where cm.conversation_id = room.id and cm.actor_id = who
               and cm.deleted_at is null and cm.joined_at is not null)
           else exists (
             select 1 from project_member pm
             where pm.project_id = room.project_id and pm.actor_id = who and pm.deleted_at is null) end)
           from unnest(array[h.by_id, new.agent_id]) who);
    if found then
      perform pg_advisory_xact_lock(hashtext('agent_run:' || new.agent_id::text));
      if (select count(*) from agent_run r
          where r.agent_id = new.agent_id and r.queued_at > now() - interval '1 hour') >= 30
         or (select count(*) from agent_run r
             where r.agent_id = new.agent_id and r.state = 'queued') >= 20 then
        return null;
      end if;
      insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason,
                             by_id, chain, handle, title, path)
      values (gen_random_uuid(), new.workspace_id, new.agent_id, new.project_id, new.object_type, new.object_id,
              'mentioned', h.by_id, h.chain, new.handle, new.title, new.path)
      on conflict (agent_id, object_id) where state = 'queued' do nothing
      returning id into queued;
      if queued is not null then
        perform pg_notify('realtime', json_build_object(
          'topic', 'runner:' || new.agent_id, 'kind', 'run.queued', 'payload', json_build_object('run_id', queued))::text);
      end if;
      return null;
    end if;
  end loop;
  return null;
end $$;
revoke all on function agent_run_messages_fall_back() from public;
create trigger agent_run_messages_fall_back
  after update of state on agent_run
  for each row
  when (old.state = 'running' and new.state in ('done', 'failed', 'stopped') and new.object_type = 'conversation')
  execute function agent_run_messages_fall_back();

/* ------------------------------------------------------------- the wake */

/*
 * 344's, and the hand-off before the queue. Everything above the runner's
 * branch is as it was.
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
      /* Counted under the run's lock, which every hand-off to it takes: two
         messages at once cannot both find nineteen. Nothing queued behind
         it, asked now too. */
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
        /* The room reads its runs again, and says the run has it. */
        perform pg_notify('realtime', json_build_object(
          'topic', 'conversation:' || new.object_id, 'kind', 'agent.working',
          'payload', json_build_object('conversation_id', new.object_id, 'agent_id', new.actor_id, 'run_id', going))::text);
        return new;
      end if;
    end if;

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
