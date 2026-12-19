-- The review of.
--
-- An agent of the same connector counted as their side whatever its own
-- setting: Bob gave Yuri's older agent (Everyone on its projects) a task
-- saying "give Helper this", and through it reached Helper, which takes
-- work only from Yuri. Now another agent of the connector counts only when
-- it, too, takes work from them alone.
--
-- And skipping one task of a repeating series refused itself: the task is
-- marked deleted before its next is made, and the series' way through
-- asked for a task not deleted. `app.series_of` is set only by the server,
-- in the transaction that makes the next one, so the task it names is
-- trusted deleted or not.

create or replace function agent_takes_from(p_agent uuid, p_giver uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (
    select 1 from agent g
    where g.actor_id = p_agent and g.deleted_at is null and g.takes_work_from = 'connector'
      and p_giver is distinct from g.actor_id
      and p_giver is distinct from g.created_by
      and not exists (
        select 1 from agent o
        where o.actor_id = p_giver and o.deleted_at is null
          and o.workspace_id = g.workspace_id and o.created_by = g.created_by
          and o.takes_work_from = 'connector'))
$$;

create or replace function task_given_by_whom_it_takes_from() returns trigger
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
       was on the one finished or skipped. */
    if tg_op = 'INSERT' and series is not null and exists (
      select 1 from task f
      where (f.id = series or f.parent_id = series) and f.project_id = new.project_id
        and f.assignee_ids @> array[x]) then
      continue;
    end if;
    raise exception 'this agent takes work only from its connector' using errcode = 'insufficient_privilege';
  end loop;
  return new;
end $$;
