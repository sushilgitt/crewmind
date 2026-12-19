/*
 * What the independent review of found,
 * and
 *
 * - `agent_was_handed(object)`: whether the asking agent was handed this
 *   thing in its current chain — a note to it on the thing, assigned or
 *   mentioned, chain 1 or more, since the latest a person handed it
 *   anything and within the day (the window `agent_chain` counts in). A
 *   pass down a pipeline carries the mover's chain only then: an agent
 *   that made a task itself and moved it into another agent's list was
 *   carrying nothing, and two agents doing that in turn handed work back
 *   and forth at chain 2 for ever. Otherwise the move is a hop like any.
 * - `task_passes`: a chain-0 note starts the count again only when it is a
 *   person handing the task on — not the clock's wake (`scheduled`), an
 *   unblocked task (`unblocked`) or an answer (`answered`), which are
 *   chain 0 without anybody stepping in. "Let them go on" still starts it
 *   again, by its own chain-0 note of kind `passed`.
 * - A wake held for a task is let go when the same agent is woken on that
 *   task at once by anything else — a mention, Run now, an unblocked task,
 *   the clock, an agent or a token giving it: a trigger on the note. It
 *   woke twice.
 * - `agent_wake_wait`: the workspace first in its key and its task index,
 *   as every table here; the due index stays the worker's, across
 *   workspaces, as `task_reminder_due` is. Its UPDATE policy reaches only
 *   rows on a task the caller can read. A wake tried five times is not let
 *   go in silence: `agent_wakes_given_up` hands it to the worker, which
 *   says so in its log with the task and the agent.
 *
 * Rows: none rewritten. Locks: ACCESS EXCLUSIVE on `agent_wake_wait`, a
 * table of a few rows, for its key; a trigger added to `notification`
 * (SHARE ROW EXCLUSIVE, a moment).
 */

create or replace function task_passes(p_task uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from notification n
  where n.object_id = p_task and n.object_type = 'task'
    and n.workspace_id = current_workspace() and is_member(current_workspace())
    /* The task as the caller may read it — its project visible to the
       caller, since a definer's body is not under them. */
    and exists (
      select 1 from task t
      where t.id = p_task and t.workspace_id = current_workspace() and t.deleted_at is null
        and t.project_id in (select visible_projects()))
    and n.reason = 'assigned' and n.kind = 'passed' and n.chain >= 1 and n.deleted_at is null
    and n.created_at > greatest(
      now() - interval '1 day',
      coalesce((
        select max(z.created_at) from notification z
        where z.workspace_id = current_workspace() and z.object_id = p_task and z.object_type = 'task'
          and z.reason in ('assigned', 'mentioned') and z.chain = 0 and z.handed_by_token is not true
          and coalesce(z.kind, '') not in ('scheduled', 'unblocked', 'answered')
          and z.deleted_at is null), '-infinity'::timestamptz))
$$;

create function agent_was_handed(p_object uuid) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  me uuid := current_actor();
  since timestamptz;
begin
  if not exists (select 1 from agent g where g.actor_id = me and g.deleted_at is null) then
    return false;
  end if;
  select max(n.created_at) into since from notification n
   where n.actor_id = me and n.workspace_id = current_workspace()
     and n.chain = 0 and n.reason in ('assigned', 'mentioned') and n.deleted_at is null
     and n.created_at > now() - interval '1 day';
  return exists (
    select 1 from notification n
    where n.actor_id = me and n.workspace_id = current_workspace() and n.object_id = p_object
      and n.chain >= 1 and n.reason in ('assigned', 'mentioned') and n.deleted_at is null
      and n.created_at > coalesce(since, now() - interval '1 day'));
end $$;
revoke all on function agent_was_handed(uuid) from public;
grant execute on function agent_was_handed(uuid) to tracker_app;

/* The workspace first. */
alter table agent_wake_wait drop constraint agent_wake_wait_pkey;
alter table agent_wake_wait add primary key (workspace_id, agent_id, task_id);
drop index agent_wake_wait_task;
create index agent_wake_wait_task on agent_wake_wait (workspace_id, task_id);

/* Pushed on by its giver only where they read the task. */
drop policy aww_again on agent_wake_wait;
create policy aww_again on agent_wake_wait for update to tracker_app
  using (workspace_id = current_workspace() and is_member(workspace_id)
         and not exists (select 1 from agent g where g.actor_id = current_actor())
         and exists (select 1 from task t where t.id = agent_wake_wait.task_id and t.deleted_at is null))
  with check (
    workspace_id = current_workspace() and by_id = current_actor()
    and not exists (select 1 from agent g where g.actor_id = current_actor()));

create or replace function agent_wake_wait_off() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_wake_wait w
  where w.workspace_id = new.workspace_id and w.task_id = new.id and w.reason = 'assigned'
    and not (w.agent_id = any(new.assignee_ids));
  return null;
end $$;

create or replace function agent_wake_wait_stopped() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_wake_wait w
  where w.workspace_id = new.workspace_id and w.agent_id = new.agent_id and w.task_id = new.object_id;
  return new;
end $$;

/* Woken at once by anything else: the held wake goes, or it wakes twice. */
create function agent_wake_woken() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_wake_wait w
  where w.workspace_id = new.workspace_id and w.agent_id = new.actor_id and w.task_id = new.object_id;
  return null;
end $$;
revoke all on function agent_wake_woken() from public;
create trigger agent_wake_woken
  after insert on notification
  for each row
  when (new.object_type = 'task' and new.reason in ('assigned', 'mentioned') and new.chain is not null)
  execute function agent_wake_woken();

/* Those due, held a minute each while they wake; one tried five times is
   left for `agent_wakes_given_up`, not taken away here unseen. */
create or replace function agent_wakes_due(p_limit int)
returns table (agent_id uuid, task_id uuid, workspace_id uuid, by_id uuid, reason text, what text, kind text, created_at timestamptz)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select w.workspace_id, w.agent_id, w.task_id from agent_wake_wait w
    where w.due_at <= now() and w.tries < 5
    order by w.due_at
    limit greatest(1, least(p_limit, 200))
    for update skip locked
  )
  update agent_wake_wait w
  set due_at = now() + interval '1 minute', until_at = greatest(w.until_at, now() + interval '1 minute'), tries = w.tries + 1
  from due
  where w.workspace_id = due.workspace_id and w.agent_id = due.agent_id and w.task_id = due.task_id
  returning w.agent_id, w.task_id, w.workspace_id, w.by_id, w.reason, w.what, w.kind, w.created_at;
end $$;

create function agent_wakes_given_up(p_limit int)
returns table (agent_id uuid, task_id uuid, workspace_id uuid, by_id uuid, tries int)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
  with gone as (
    select w.workspace_id, w.agent_id, w.task_id from agent_wake_wait w
    where w.due_at <= now() and w.tries >= 5
    limit greatest(1, least(p_limit, 200))
    for update skip locked
  )
  delete from agent_wake_wait w
  using gone
  where w.workspace_id = gone.workspace_id and w.agent_id = gone.agent_id and w.task_id = gone.task_id
  returning w.agent_id, w.task_id, w.workspace_id, w.by_id, w.tries;
end $$;
revoke all on function agent_wakes_given_up(int) from public;
grant execute on function agent_wakes_given_up(int) to tracker_worker;

drop function agent_wake_drop(uuid, uuid);
create function agent_wake_drop(p_workspace uuid, p_agent uuid, p_task uuid) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  delete from agent_wake_wait where workspace_id = p_workspace and agent_id = p_agent and task_id = p_task
$$;
revoke all on function agent_wake_drop(uuid, uuid, uuid) from public;
grant execute on function agent_wake_drop(uuid, uuid, uuid) to tracker_worker;
