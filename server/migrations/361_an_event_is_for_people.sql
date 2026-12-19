/*
 * An event is for people, never an agent, by decision after trying it. An event is a meeting: an agent named
 * on one is woken by nothing and attends nothing. The server refuses one
 * first (`agentsAmong`); this is the floor under it, for whatever writes a
 * row next. Only names added are asked, as in 360, so an event that already
 * names an agent can still be changed.
 *
 * `create or replace` keeps the grants 360 gave.
 */
create or replace function event_people_belong(p_workspace uuid, p_project uuid, p_ids uuid[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select (current_workspace() is null or p_workspace = current_workspace())
    and exists (select 1 from project pr where pr.id = p_project and pr.workspace_id = p_workspace)
    and coalesce((
      select bool_and(exists (
        select 1 from membership m
        where m.workspace_id = p_workspace and m.actor_id = x
          and m.deleted_at is null and m.joined_at is not null
          and not exists (select 1 from feedback_page f where f.actor_id = m.actor_id)
          and not exists (select 1 from agent g where g.actor_id = m.actor_id)
          and (m.role = 'owner' or exists (
            select 1 from project_member pm
            where pm.project_id = p_project and pm.actor_id = m.actor_id and pm.deleted_at is null))))
      from unnest(p_ids) x), true)
$$;
