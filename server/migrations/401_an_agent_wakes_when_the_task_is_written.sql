/*
 * An agent wakes when its task is written, not on the first word.
 *
 * A person giving a task to an agent in a session of their own, while the
 * task is still changing, holds the agent's wake until the task has gone a
 * minute without a change, and never more than three minutes after the
 * giving. The note itself is not written until then — so no webhook, no
 * run and nothing in `my_mentions` — and the worker writes it as the
 * person when the time comes, through `notify`.
 *
 * - `agent_wake_wait`: one row an agent a task, a service record. Read by
 *   whoever reads the task (its screen says *Starts in a minute*); written
 *   by the person giving, as themselves; let go by them at the wake.
 * - Every change to the task's title or description, and a subtask made
 *   under it, starts the minute again, inside the three.
 * - Taken off the task, the agent's wait goes; a person's Stop on it there
 *   takes it away too, pressed first or again.
 * - `agent_wakes_due`, the worker's: the waits whose time came, each held
 *   for a minute while it is woken, so a wake that failed is tried again
 *   — five times at most.
 */

create table agent_wake_wait (
  agent_id uuid not null references actor(id) on delete cascade,
  task_id uuid not null references task(id) on delete cascade,
  workspace_id uuid not null references workspace(id) on delete cascade,
  /* Who gave it, whose wake it will be. */
  by_id uuid not null references actor(id) on delete cascade,
  reason text not null check (reason in ('assigned', 'mentioned')),
  /* The note's line and kind as they will be written. */
  what text,
  kind text,
  /* The quiet it waits for, as it was when it was held. */
  quiet_s int not null check (quiet_s > 0),
  created_at timestamptz not null default now(),
  due_at timestamptz not null,
  until_at timestamptz not null,
  tries int not null default 0,
  primary key (agent_id, task_id)
);
create index agent_wake_wait_due on agent_wake_wait (due_at);
create index agent_wake_wait_task on agent_wake_wait (task_id);

alter table agent_wake_wait enable row level security;

/* Seen by whoever reads the task, under the task's own policies. */
create policy aww_read on agent_wake_wait for select to tracker_app using (
  workspace_id = current_workspace() and is_member(workspace_id)
  and exists (select 1 from task t where t.id = agent_wake_wait.task_id and t.deleted_at is null)
);
/* Written by a person, as themselves, on a task they read, for an agent of
   this workspace still connected. Never by an agent: what an agent gives is
   whole, and wakes at once. */
create policy aww_write on agent_wake_wait for insert to tracker_app with check (
  workspace_id = current_workspace() and is_member(workspace_id)
  and by_id = current_actor()
  and not exists (select 1 from agent g where g.actor_id = current_actor())
  and exists (select 1 from task t where t.id = agent_wake_wait.task_id and t.deleted_at is null
                and t.workspace_id = agent_wake_wait.workspace_id)
  and exists (select 1 from agent g where g.actor_id = agent_wake_wait.agent_id
                and g.workspace_id = agent_wake_wait.workspace_id and g.deleted_at is null)
);
create policy aww_again on agent_wake_wait for update to tracker_app
  using (workspace_id = current_workspace() and is_member(workspace_id)
         and not exists (select 1 from agent g where g.actor_id = current_actor()))
  with check (
    workspace_id = current_workspace() and by_id = current_actor()
    and not exists (select 1 from agent g where g.actor_id = current_actor()));
grant select, insert, update on agent_wake_wait to tracker_app;

/* ------------------------------------------------------ a change pushes it */

create function agent_wake_waits_on() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update agent_wake_wait w
  set due_at = least(now() + make_interval(secs => w.quiet_s), w.until_at)
  where w.task_id = case when tg_op = 'INSERT' then new.parent_id else new.id end
    and w.workspace_id = new.workspace_id;
  return null;
end $$;
revoke all on function agent_wake_waits_on() from public;

create trigger agent_wake_waits_on_words
  after update of title, body on task
  for each row
  when (old.title is distinct from new.title or old.body is distinct from new.body)
  execute function agent_wake_waits_on();

create trigger agent_wake_waits_on_parts
  after insert on task
  for each row
  when (new.parent_id is not null)
  execute function agent_wake_waits_on();

/* ----------------------------------------------- taken off, or stopped */

create function agent_wake_wait_off() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_wake_wait w
  where w.task_id = new.id and w.reason = 'assigned'
    and not (w.agent_id = any(new.assignee_ids));
  return null;
end $$;
revoke all on function agent_wake_wait_off() from public;

create trigger agent_wake_wait_off
  after update of assignee_ids on task
  for each row
  when (old.assignee_ids is distinct from new.assignee_ids)
  execute function agent_wake_wait_off();

/* Before the insert, so a second press — which inserts nothing, the first
   standing — takes the wait away too. */
create function agent_wake_wait_stopped() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_wake_wait w where w.agent_id = new.agent_id and w.task_id = new.object_id;
  return new;
end $$;
revoke all on function agent_wake_wait_stopped() from public;

create trigger agent_wake_wait_stopped
  before insert on agent_stop
  for each row execute function agent_wake_wait_stopped();

/* ------------------------------------------------------------- the wake */

/* The waits whose time came, the worker's: each held a minute while it is
   woken, and one tried five times let go. */
create function agent_wakes_due(p_limit int)
returns table (agent_id uuid, task_id uuid, workspace_id uuid, by_id uuid, reason text, what text, kind text, created_at timestamptz)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  delete from agent_wake_wait w where w.due_at <= now() and w.tries >= 5;
  return query
  with due as (
    select w.agent_id, w.task_id from agent_wake_wait w
    where w.due_at <= now()
    order by w.due_at
    limit greatest(1, least(p_limit, 200))
    for update skip locked
  )
  update agent_wake_wait w
  set due_at = now() + interval '1 minute', until_at = greatest(w.until_at, now() + interval '1 minute'), tries = w.tries + 1
  from due
  where w.agent_id = due.agent_id and w.task_id = due.task_id
  returning w.agent_id, w.task_id, w.workspace_id, w.by_id, w.reason, w.what, w.kind, w.created_at;
end $$;
revoke all on function agent_wakes_due(int) from public;
grant execute on function agent_wakes_due(int) to tracker_worker;

/* One the worker could not wake as anybody — its giver gone from the workspace. */
create function agent_wake_drop(p_agent uuid, p_task uuid) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  delete from agent_wake_wait where agent_id = p_agent and task_id = p_task
$$;
revoke all on function agent_wake_drop(uuid, uuid) from public;
grant execute on function agent_wake_drop(uuid, uuid) to tracker_worker;

/* Let go by whoever gave it, in the transaction that wakes the agent. */
create function agent_wake_let_go(p_agent uuid, p_task uuid) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  n int;
begin
  delete from agent_wake_wait
  where agent_id = p_agent and task_id = p_task
    and by_id = current_actor() and workspace_id = current_workspace();
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function agent_wake_let_go(uuid, uuid) from public;
grant execute on function agent_wake_let_go(uuid, uuid) to tracker_app;
