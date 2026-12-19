/*
 * A project's monthly AI budget.
 *
 * In tokens, in dollars, or both, counted over the project's spend lines
 * (`task_spend`, migration 198) since the first of the month in UTC. At 80%
 * and at 100% whoever runs the project and the owner are told, once a
 * month each; at 100% a runner takes no new run on the project until the
 * month turns or the budget is raised. No row is no budget: off by default.
 */
create table project_ai_budget (
  project_id uuid primary key references project(id) on delete cascade,
  workspace_id uuid not null references workspace(id),
  tokens bigint check (tokens > 0),
  cost_usd numeric(14, 2) check (cost_usd > 0),
  /* The month each line was said in, so it is said once a month. */
  warned_month date,
  reached_month date,
  updated_by uuid references actor(id),
  updated_at timestamptz not null default now(),
  check (tokens is not null or cost_usd is not null)
);
create index project_ai_budget_in on project_ai_budget (workspace_id);

alter table project_ai_budget enable row level security;
alter table project_ai_budget force row level security;
/* Read as its project is; written only by the definers below. */
create policy ab_read on project_ai_budget for select using (
  workspace_id = current_workspace() and project_id in (select visible_projects())
);
grant select on project_ai_budget to tracker_app;

/* A month's lines of one project, read for every claim of a run on it. */
create index task_spend_by_month on task_spend (project_id, created_at) where deleted_at is null;

/* The month a budget is counted in: the first of it, in UTC. */
create function ai_budget_month() returns date
language sql stable as $$
  select date_trunc('month', now() at time zone 'UTC')::date
$$;
grant execute on function ai_budget_month() to tracker_app;

/*
 * What a project's budget is and what it has spent this month — every
 * line on it, whoever wrote it and whatever the caller may read of them:
 * a budget counts the project's spend, not the reader's share of it. In
 * the caller's workspace and on a project they can see, or nothing.
 */
create function ai_budget_use(p_project uuid)
returns table (tokens bigint, cost_usd numeric, spent_tokens bigint, spent_cost numeric, used numeric)
language sql stable security definer set search_path = public, pg_temp as $$
  select b.tokens, b.cost_usd, s.tokens, s.cost,
         greatest(
           case when b.tokens is null then 0 else s.tokens::numeric / b.tokens end,
           case when b.cost_usd is null then 0 else s.cost / b.cost_usd end
         )
  from project_ai_budget b
  cross join lateral (
    select coalesce(sum(t.tokens), 0)::bigint as tokens, coalesce(sum(t.cost_usd), 0)::numeric as cost
    from task_spend t
    where t.project_id = b.project_id and t.deleted_at is null
      and t.created_at >= (ai_budget_month()::timestamp at time zone 'UTC')
  ) s
  where b.project_id = p_project and b.workspace_id = current_workspace()
    and p_project in (select visible_projects())
$$;
grant execute on function ai_budget_use(uuid) to tracker_app;

/*
 * Whether this month's budget is spent — what a runner's claim asks before
 * taking a run on the project. False for a project with none.
 */
create function ai_budget_spent(p_project uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select u.used >= 1 from ai_budget_use(p_project) u), false)
$$;
grant execute on function ai_budget_spent(uuid) to tracker_app;

/*
 * A budget set, changed or taken off (both null). Whoever runs the project
 * or the owner (`manages_project`, the row half of `project.budget`), in
 * person — never a tool's, whatever `can()` was asked. What is already
 * crossed at the new figures is marked as said, so nobody is told about
 * the line they have just drawn; what is no longer crossed is unmarked, so
 * a budget raised past this month's spend is told again when it is
 * reached again. True when it changed.
 */
create function ai_budget_set(p_project uuid, p_tokens bigint, p_cost numeric) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  ws uuid;
  u record;
begin
  if via_tool() then
    return false;
  end if;
  select pr.workspace_id into ws from project pr
  where pr.id = p_project and pr.workspace_id = current_workspace() and pr.deleted_at is null;
  if ws is null or not manages_project(p_project) then
    return false;
  end if;
  if p_tokens is null and p_cost is null then
    delete from project_ai_budget where project_id = p_project;
    return true;
  end if;
  insert into project_ai_budget (project_id, workspace_id, tokens, cost_usd, updated_by, updated_at)
  values (p_project, ws, p_tokens, p_cost, current_actor(), now())
  on conflict (project_id) do update
    set tokens = excluded.tokens, cost_usd = excluded.cost_usd,
        updated_by = excluded.updated_by, updated_at = now();
  select * into u from ai_budget_use(p_project);
  update project_ai_budget set
    warned_month = case when u.used >= 0.8 then ai_budget_month() end,
    reached_month = case when u.used >= 1 then ai_budget_month() end
  where project_id = p_project;
  return true;
end $$;

/*
 * After a spend line: which line this month's spend has just crossed, said
 * once — 'reached' at 100%, 'warned' at 80%, null for neither or for one
 * already said. The row is locked for the question, so two lines written
 * at once never both say it.
 */
create function ai_budget_cross(p_project uuid) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  b project_ai_budget;
  u record;
  m date := ai_budget_month();
begin
  select * into b from project_ai_budget
  where project_id = p_project and workspace_id = current_workspace()
  for update;
  if not found then
    return null;
  end if;
  select * into u from ai_budget_use(p_project);
  if u.used is null then
    return null;
  end if;
  if u.used >= 1 and b.reached_month is distinct from m then
    update project_ai_budget set reached_month = m, warned_month = m where project_id = p_project;
    return 'reached';
  end if;
  if u.used >= 0.8 and b.warned_month is distinct from m then
    update project_ai_budget set warned_month = m where project_id = p_project;
    return 'warned';
  end if;
  return null;
end $$;

/*
 * Whom a crossed line is said to: the workspace's owner and whoever holds
 * `manage` on the project — people, never an agent, still in the workspace.
 */
create function ai_budget_told(p_project uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select m.actor_id from membership m
  join project pr on pr.id = p_project and pr.workspace_id = m.workspace_id
  where m.workspace_id = current_workspace() and m.deleted_at is null and m.joined_at is not null
    and not exists (select 1 from agent g where g.actor_id = m.actor_id)
    and (
      m.role = 'owner'
      or exists (
        select 1 from project_member pm
        where pm.project_id = p_project and pm.actor_id = m.actor_id
          and pm.deleted_at is null and 'manage' = any (pm.rights)
      )
    )
$$;

revoke execute on function ai_budget_set(uuid, bigint, numeric) from public;
revoke execute on function ai_budget_cross(uuid) from public;
revoke execute on function ai_budget_told(uuid) from public;
revoke execute on function ai_budget_use(uuid) from public;
revoke execute on function ai_budget_spent(uuid) from public;
revoke execute on function ai_budget_month() from public;
grant execute on function ai_budget_set(uuid, bigint, numeric) to tracker_app;
grant execute on function ai_budget_cross(uuid) to tracker_app;
grant execute on function ai_budget_told(uuid) to tracker_app;
