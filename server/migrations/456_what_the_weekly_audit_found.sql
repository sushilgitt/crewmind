/*
 * What the weekly audit of 6 December 2026 found in the database. Each was
 * open only to SQL written as `tracker_app`; the application's own paths
 * already asked the same.
 *
 * 1. `webhook_delivery` is written only by definers. The application
 *    could insert a delivery with a payload of its own to any webhook of
 *    its workspace, or rewrite a pending one, and the worker signed and
 *    sent it — for a Claude routine, words in the owner's cloud agent
 *    with the owner's token. Insert and update are taken from
 *    `tracker_app`; what queues a delivery already is a definer
 *    (`queue_webhooks`, `agent_hears`, `agent_stop_work`), and the test
 *    button's delivery is `webhook_test_queue`, which asks what the
 *    endpoint asks. `webhook_delivery_keeps_its_workspace`: a delivery's
 *    webhook is of the delivery's own workspace, on insert or update and
 *    for every role, definers included — `whd_write` asked only for the
 *    row's workspace, so a delivery in A could name an agent's webhook in
 *    B. `agent_delivery_brief` asks for the workspace too, and
 *    `due_webhook_deliveries` joins the webhook by its workspace as well
 *    as its id. 454's `agent_delivery_from_hook` is left as it is: it
 *    already reads by the row's workspace.
 * 2. `approval_answered_by_who_may`: a first answer to an approval,
 *    however written, only from somebody `may_answer_approval` holds for
 *    — whoever connected the agent or runs the project, in person, never
 *    a tool's request. `cmt_update` let anybody who may change the
 *    comment write the answer.
 * 3. `file_stays_whose_it_is`: a file keeps its author and its workspace,
 *    and never moves to a project of another workspace (`o_update` checks
 *    `true`). A comment has had the same since 237.
 * 4. `file_marked_for_agents_on_its_way_in`: a document inserted already
 *    marked for agents asks `may_point_agents`, as 394 asks on update.
 * 5. `task_spend`: a line is inserted only as its writer, with `run_id`
 *    empty or the writer's own run on that task (`spend_run_is_mine`);
 *    `task_spend_stays_whose_it_is` keeps whose a line is, where it sits,
 *    its client, session and run, and lets only its writer change what it
 *    says, and lets a line be taken back (`deleted_at`) only as the
 *    endpoint does: its own writer, in person and not an agent, or whoever
 *    runs the project (`time.own`, `time.any`); never put back.
 * 6. `aww_again` checks what `aww_write` checks of the row it leaves: a
 *    live task and a connected agent, both of the row's workspace.
 *
 * Rows: none. Locks: SHARE ROW EXCLUSIVE on `comment` and `file` for their
 * triggers, ACCESS EXCLUSIVE on `webhook_delivery`, `task_spend` and
 * `agent_wake_wait` for their policies and grants, each asked for no
 * longer than three seconds.
 */
set local lock_timeout = '3s';

/* ------------------------------------------- 1. a delivery's workspace */

create function webhook_delivery_keeps_its_workspace() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from webhook w where w.id = new.webhook_id and w.workspace_id = new.workspace_id) then
    raise exception 'a delivery goes to a webhook of its own workspace'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function webhook_delivery_keeps_its_workspace() from public;

create trigger webhook_delivery_keeps_its_workspace
  before insert or update of webhook_id, workspace_id on webhook_delivery
  for each row execute function webhook_delivery_keeps_its_workspace();

/* Written only by definers: the application's own writes were the test
   button's, below, and nothing updates a delivery but the worker's
   definers (`due_webhook_deliveries`, `record_webhook_attempt`,
   `purge_queues`). */
revoke insert, update on webhook_delivery from tracker_app;
drop policy whd_write on webhook_delivery;
drop policy whd_update on webhook_delivery;

/*
 * A test sent to a webhook — `POST /api/webhooks/:id/test`. What the
 * endpoint asks, asked again: the owner in person (`audit.read`: a proved
 * address, never a tool), a workspace's own webhook in the session's
 * workspace, standing and on. The payload is the server's, never the
 * caller's. Null when any of it does not hold.
 */
create function webhook_test_queue(p_webhook uuid) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := gen_random_uuid();
begin
  if current_actor() is null or current_workspace() is null or via_tool()
     or role_in(current_workspace()) is distinct from 'owner'
     or auth_email_confirmed(current_actor()) is false
     or not exists (
       select 1 from webhook w
       where w.id = p_webhook and w.workspace_id = current_workspace()
         and w.agent_id is null and w.deleted_at is null and w.enabled) then
    return null;
  end if;
  insert into webhook_delivery (id, workspace_id, webhook_id, event, payload)
  values (v_id, current_workspace(), p_webhook, 'webhook.test',
          jsonb_build_object('webhook_id', p_webhook, 'workspace_id', current_workspace(), 'sent_by', current_actor()));
  return v_id;
end $$;
revoke all on function webhook_test_queue(uuid) from public;
grant execute on function webhook_test_queue(uuid) to tracker_app;

/* As 391 has it, with the webhook asked for in the row's own workspace. */
create or replace function agent_delivery_brief() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  said_agent uuid;
  said_object uuid;
begin
  begin
    said_agent := (new.payload->>'agent_id')::uuid;
    said_object := (new.payload->>'object_id')::uuid;
  exception when others then
    return new;
  end;
  if said_agent is null or said_object is null or not exists (
    select 1 from webhook w
    where w.id = new.webhook_id and w.workspace_id = new.workspace_id and w.agent_id = said_agent) then
    return new;
  end if;
  new.payload := new.payload || agent_brief(said_agent, new.payload->>'object_type', said_object);
  return new;
end $$;
revoke all on function agent_delivery_brief() from public;

/* As 294 has it, with each webhook joined by its workspace as well. */
create or replace function due_webhook_deliveries(p_limit int, p_workspace uuid default null, p_each int default 10)
returns table (
  id uuid, url text, secret text, auth_enc text, shape text, event text, payload jsonb, attempts int
)
language sql volatile security definer set search_path = public, pg_temp as $$
  with spaces as (
    select distinct w.workspace_id from webhook w
    where w.enabled and w.deleted_at is null
      and (p_workspace is null or w.workspace_id = p_workspace)
  ), chosen as (
    select x.id, x.deliver_after, x.turn
    from spaces s
    cross join lateral (
      select d.id, d.deliver_after, row_number() over (order by d.deliver_after) as turn
      from webhook_delivery d join webhook w on w.id = d.webhook_id and w.workspace_id = d.workspace_id
      where d.workspace_id = s.workspace_id and d.delivered_at is null
        and d.deliver_after <= now() and d.attempts < 10 and w.enabled
      order by d.deliver_after
      limit greatest(p_each, 1)
    ) x
    order by x.turn, x.deliver_after
    limit p_limit
  ), picked as (
    select d.id, c.turn, c.deliver_after
    from webhook_delivery d join chosen c on c.id = d.id
    where d.delivered_at is null and d.deliver_after <= now()
    for update of d skip locked
  ), claimed as (
    update webhook_delivery d set deliver_after = now() + interval '5 minutes'
    from picked where d.id = picked.id
    returning d.id, d.workspace_id, d.webhook_id, d.event, d.payload, d.attempts
  )
  select c.id, w.url, w.secret_enc, w.authorization_enc, w.shape, c.event, c.payload, c.attempts
  from claimed c
  join picked p on p.id = c.id
  join webhook w on w.id = c.webhook_id and w.workspace_id = c.workspace_id
  order by p.turn, p.deliver_after
$$;
revoke all on function due_webhook_deliveries(int, uuid, int) from public;
grant execute on function due_webhook_deliveries(int, uuid, int) to tracker_app;

/* ----------------------------------------- 2. who answers an approval */

create function approval_answered_by_who_may() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_actor() is not null and (
       new.answer is distinct from old.answer
       or new.answered_by is distinct from old.answered_by
       or new.answered_at is distinct from old.answered_at)
     and not may_answer_approval(old.author_id, old.project_id) then
    raise exception 'an approval is answered by whoever connected the agent or runs the project, in person'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function approval_answered_by_who_may() from public;

create trigger approval_answered_by_who_may
  before update of answer, answered_by, answered_at on comment
  for each row when (old.approval_kind is not null and old.answered_at is null)
  execute function approval_answered_by_who_may();

/* ------------------------------------------------- 3. whose a file is */

create function file_stays_whose_it_is() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.author_id is distinct from old.author_id or new.workspace_id is distinct from old.workspace_id then
    raise exception 'a file keeps its author and its workspace'
      using errcode = 'check_violation';
  end if;
  if new.project_id is distinct from old.project_id and new.project_id is not null and not exists (
    select 1 from project p where p.id = new.project_id and p.workspace_id = new.workspace_id) then
    raise exception 'a file stays in its workspace'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function file_stays_whose_it_is() from public;

create trigger file_stays_whose_it_is
  before update of author_id, workspace_id, project_id on file
  for each row execute function file_stays_whose_it_is();

/* ------------------------------------ 4. marked for agents on the way in */

/* A write with nobody signed in — a migration, a seed — is the owner's of
   the database, as 310 says of the update. */
create function file_marked_for_agents_on_its_way_in() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_actor() is not null and not may_point_agents(new.project_id) then
    raise exception 'Not yours to say what agents read here.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function file_marked_for_agents_on_its_way_in() from public;

create trigger file_marked_for_agents_on_its_way_in
  before insert on file
  for each row when (new.for_agents is true or new.for_agents_at is not null)
  execute function file_marked_for_agents_on_its_way_in();

/* ------------------------------------------------- 5. a spend line's own */

/* Whether this run is the caller's own, on this task: the runner's line
   is keyed by its run, and no other line may name one. */
create function spend_run_is_mine(p_run uuid, p_task uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from agent_run r
    where r.id = p_run and r.agent_id = current_actor() and r.workspace_id = current_workspace()
      and r.object_type = 'task' and r.object_id = p_task)
$$;
revoke all on function spend_run_is_mine(uuid, uuid) from public;
grant execute on function spend_run_is_mine(uuid, uuid) to tracker_app;

drop policy ts_write on task_spend;
create policy ts_write on task_spend for insert with check (
  workspace_id = current_workspace() and project_id in (select visible_projects())
  /* And on a task of that project, so a line cannot name one place and sit in another. */
  and exists (select 1 from task t where t.id = task_id and t.project_id = task_spend.project_id)
  /* The writer's own line, and a run's only from that run's agent. */
  and actor_id = current_actor()
  and (run_id is null or spend_run_is_mine(run_id, task_id)));

create function task_spend_stays_whose_it_is() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.project_id is distinct from old.project_id
     or new.task_id is distinct from old.task_id
     or new.actor_id is distinct from old.actor_id
     or new.run_id is distinct from old.run_id
     or new.client is distinct from old.client
     or new.session is distinct from old.session
     or new.created_at is distinct from old.created_at then
    raise exception 'a spend line keeps whose it is and where'
      using errcode = 'check_violation';
  end if;
  if current_actor() is not null and current_actor() is distinct from old.actor_id and (
       new.tokens is distinct from old.tokens
       or new.cost_usd is distinct from old.cost_usd
       or new.model is distinct from old.model) then
    raise exception 'only its writer changes what a spend line says'
      using errcode = '42501';
  end if;
  /* Taken back as `DELETE /api/spend/:id` takes it: one's own line in
     person (`time.own`), or anybody's by whoever runs the project
     (`time.any`); never through a tool, and never put back — a line
     taken back lifts a spent budget, and one put back can pass it. */
  if current_actor() is not null and new.deleted_at is distinct from old.deleted_at then
    if new.deleted_at is null then
      raise exception 'a spend line taken back stays taken back'
        using errcode = '42501';
    end if;
    if via_tool() or not (
         (old.actor_id = current_actor()
          and not exists (select 1 from agent g where g.actor_id = current_actor()))
         or (manages_project(old.project_id)
             /* An owner whose address is unproved counts as a member, as
                in `can()`: only `manage` there, not the owner's arm. */
             and (auth_email_confirmed(current_actor()) is not false
                  or exists (select 1 from project_member pm
                             where pm.project_id = old.project_id and pm.actor_id = current_actor()
                               and pm.deleted_at is null and 'manage' = any (pm.rights))))) then
      raise exception 'only its writer or whoever runs the project takes a spend line back'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function task_spend_stays_whose_it_is() from public;

create trigger task_spend_stays_whose_it_is
  before update on task_spend
  for each row execute function task_spend_stays_whose_it_is();

/* ---------------------------------------------- 6. a wait pushed on */

/* As 410 has it, with the row it leaves checked as `aww_write` checks a
   new one: a live task and a connected agent, both of its workspace. */
drop policy aww_again on agent_wake_wait;
create policy aww_again on agent_wake_wait for update to tracker_app
  using (workspace_id = current_workspace() and is_member(workspace_id)
         and not exists (select 1 from agent g where g.actor_id = current_actor())
         and exists (select 1 from task t where t.id = agent_wake_wait.task_id and t.deleted_at is null))
  with check (
    workspace_id = current_workspace() and by_id = current_actor()
    and not exists (select 1 from agent g where g.actor_id = current_actor())
    and exists (select 1 from task t where t.id = agent_wake_wait.task_id and t.deleted_at is null
                  and t.workspace_id = agent_wake_wait.workspace_id)
    and exists (select 1 from agent g where g.actor_id = agent_wake_wait.agent_id
                  and g.workspace_id = agent_wake_wait.workspace_id and g.deleted_at is null));
