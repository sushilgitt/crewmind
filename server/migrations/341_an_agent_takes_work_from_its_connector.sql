/*
 * Who may give an agent work.
 *
 * An agent connected through MCP runs on its connector's machine with that
 * person's own access there, often with nobody watching. Anybody on its
 * projects who could assign tasks could set it going — assigning it,
 * mentioning it, moving a task into a list it takes — and a task written
 * to be read as an instruction then ran on somebody else's computer. What
 * Tuff calls "content is data" keeps a task from widening Tuff's rights; it
 * does nothing for the machine.
 *
 * So each agent says whom it takes work from: `connector` — its connector,
 * that person's own token, its connector's other agents and itself — or
 * `project`, anybody on its projects, as before. The owner is not
 * exempt: an owner giving work to somebody's personal agent is the case.
 *
 * New agents take work from their connector; the agents already connected
 * keep what they had, by decision. Added with `project` as the
 * default, which every existing row reads without being rewritten, and
 * the default then turned to `connector` for the rows to come.
 *
 * The application asks `can('agent.give')` before it writes; these say it
 * again on the rows, so a path that forgets is refused rather than obeyed:
 *
 * - `agent_takes_from(agent, giver)` — the one question, a definer, since
 *   the agent's connector is read under the agent table's own policy.
 * - a trigger on `task.assignee_ids` refuses an agent newly put on a task
 *   by somebody it does not take work from. Somebody already on it stays:
 *   assignments made before the switch are not rewritten. The next of a
 *   repeating task keeps the agents of the one finished (`app.series_of`,
 *   checked against that row), and is only not woken.
 * - a trigger on `task_list.agent_id` refuses naming such an agent on a list.
 * - a trigger on `notification` drops a note that would hand it something —
 *   assigned, mentioned, replied, messaged — from somebody else, so neither
 *   its webhook (`agent_hears`) nor `my_mentions` hears it. The answer to a
 *   question it asked (`kind = 'answered'`) still reaches it.
 *
 * Changes no rows.
 */

alter table agent add column takes_work_from text not null default 'project'
  check (takes_work_from in ('connector', 'project'));
alter table agent alter column takes_work_from set default 'connector';

/* Whether this agent takes work from this giver. True for anybody who is
   not a live agent, so it can be asked of every assignee. */
create function agent_takes_from(p_agent uuid, p_giver uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (
    select 1 from agent g
    where g.actor_id = p_agent and g.deleted_at is null and g.takes_work_from = 'connector'
      and p_giver is distinct from g.actor_id
      and p_giver is distinct from g.created_by
      and not exists (
        select 1 from agent o
        where o.actor_id = p_giver and o.deleted_at is null
          and o.workspace_id = g.workspace_id and o.created_by = g.created_by))
$$;
revoke all on function agent_takes_from(uuid, uuid) from public;
grant execute on function agent_takes_from(uuid, uuid) to tracker_app;

/* Its manager's word, written through the same question `agent.manage`
   asks on every other row of it (migration 290). */
create function agent_takes_work(p_agent uuid, p_from text) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if p_from not in ('connector', 'project') or not agent_may_be_managed(p_agent) then
    return false;
  end if;
  update agent set takes_work_from = p_from where actor_id = p_agent;
  return true;
end $$;
revoke all on function agent_takes_work(uuid, text) from public;
grant execute on function agent_takes_work(uuid, text) to tracker_app;

create function task_given_by_whom_it_takes_from() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  x uuid;
  series uuid := nullif(current_setting('app.series_of', true), '')::uuid;
begin
  for x in
    select unnest(new.assignee_ids)
    except
    select unnest(case when tg_op = 'UPDATE' then old.assignee_ids else '{}'::uuid[] end)
  loop
    if agent_takes_from(x, current_actor()) then
      continue;
    end if;
    /* The next of a repeating task, or one of its parts, keeps whoever
       was on the one finished. */
    if tg_op = 'INSERT' and series is not null and exists (
      select 1 from task f
      where (f.id = series or f.parent_id = series) and f.project_id = new.project_id
        and f.deleted_at is null and f.assignee_ids @> array[x]) then
      continue;
    end if;
    raise exception 'this agent takes work only from its connector' using errcode = 'insufficient_privilege';
  end loop;
  return new;
end $$;
revoke all on function task_given_by_whom_it_takes_from() from public;

create trigger task_given_by_whom_it_takes_from
  before insert or update of assignee_ids on task
  for each row execute function task_given_by_whom_it_takes_from();

create function task_list_agent_takes_from() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.agent_id is null or (tg_op = 'UPDATE' and new.agent_id is not distinct from old.agent_id) then
    return new;
  end if;
  if not agent_takes_from(new.agent_id, current_actor()) then
    raise exception 'this agent takes work only from its connector' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
revoke all on function task_list_agent_takes_from() from public;

create trigger task_list_agent_takes_from
  before insert or update of agent_id on task_list
  for each row execute function task_list_agent_takes_from();

/* Fired before `notification_chain`, by name, so a note dropped here is
   never counted either. */
create function notification_agent_takes_from() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.reason in ('assigned', 'mentioned', 'replied', 'messaged')
     and new.kind is distinct from 'answered'
     and not agent_takes_from(new.actor_id, new.by_id) then
    return null;
  end if;
  return new;
end $$;
revoke all on function notification_agent_takes_from() from public;

create trigger notification_agent_takes_from
  before insert on notification
  for each row execute function notification_agent_takes_from();
