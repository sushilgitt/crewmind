/*
 * A workspace's owner asks for a dearer plan, and the server's owner says
 * yes or no.
 *
 * Where no payment provider takes the money, an upgrade is not a press: it
 * is a request, kept here until one of the server's owners answers it.
 * Approved, the application moves the workspace's plan through
 * `billing_apply`, in the same transaction that marks the request.
 *
 * One request waits per workspace: asking again changes what is asked for
 * rather than queueing a second. The application role reads and writes
 * the table only through the functions below, each of which asks for
 * itself who is calling.
 */
create table plan_request (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspace(id) on delete cascade,
  asked_by     uuid references actor(id) on delete set null,
  plan         text not null check (plan in ('team', 'company', 'unlimited')),
  period       text not null check (period in ('month', 'year')),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'withdrawn')),
  asked_at     timestamptz not null default now(),
  decided_at   timestamptz,
  decided_by   uuid references actor(id) on delete set null
);
create unique index plan_request_one_waiting on plan_request (workspace_id) where status = 'pending';
create index plan_request_waiting on plan_request (asked_at) where status = 'pending';
alter table plan_request enable row level security;
revoke all on plan_request from public, tracker_app, tracker_worker;

/* Whether whoever is asking owns the workspace they are in. */
create function plan_request_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from membership m
    where m.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
      and m.actor_id = current_actor() and m.role = 'owner'
      and m.deleted_at is null and m.joined_at is not null)
$$;
revoke all on function plan_request_owner() from public;

/* Ask, or change what is asked. Null for anybody but the workspace's owner. */
create function plan_request_ask(p_plan text, p_period text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid := nullif(current_setting('app.workspace_id', true), '')::uuid;
  v_id uuid;
begin
  if not plan_request_owner() then return null; end if;
  insert into plan_request (workspace_id, asked_by, plan, period)
  values (v_ws, current_actor(), p_plan, p_period)
  on conflict (workspace_id) where status = 'pending'
  do update set plan = excluded.plan, period = excluded.period, asked_by = excluded.asked_by, asked_at = now()
  returning id into v_id;
  return v_id;
end $$;
revoke all on function plan_request_ask(text, text) from public;
grant execute on function plan_request_ask(text, text) to tracker_app;

/* What this workspace is waiting on, to its owner. */
create function plan_request_of() returns table (id uuid, plan text, period text, asked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.id, r.plan, r.period, r.asked_at from plan_request r
  where r.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
    and r.status = 'pending' and plan_request_owner()
$$;
revoke all on function plan_request_of() from public;
grant execute on function plan_request_of() to tracker_app;

/* The owner thinking better of it; and a request a plan change made moot. */
create function plan_request_withdraw() returns boolean
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not plan_request_owner() then return false; end if;
  update plan_request set status = 'withdrawn', decided_at = now(), decided_by = current_actor()
  where workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid and status = 'pending';
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;
revoke all on function plan_request_withdraw() from public;
grant execute on function plan_request_withdraw() to tracker_app;

/* Every request waiting on this server, oldest first. Nothing for anybody but its owners. */
create function plan_requests_waiting() returns table (
  id uuid, workspace_id uuid, workspace_name text, workspace_slug text, current_plan text,
  plan text, period text, asked_at timestamptz, asked_by_name text, asked_by_email text, people int
)
language sql stable security definer set search_path = public as $$
  select r.id, r.workspace_id, w.name, w.slug::text, w.plan, r.plan, r.period, r.asked_at,
         a.name, u.email::text, workspace_held(w.id)::int
  from plan_request r
  join workspace w on w.id = r.workspace_id
  left join actor a on a.id = r.asked_by
  left join app_user u on u.actor_id = r.asked_by
  where r.status = 'pending' and is_instance_owner()
  order by r.asked_at
$$;
revoke all on function plan_requests_waiting() from public;
grant execute on function plan_requests_waiting() to tracker_app;

/* Yes or no, by one of the server's owners. The row it answered, or nothing
   where there was none waiting or the caller is not one of them. */
create function plan_request_decide(p_id uuid, p_approve boolean) returns table (
  workspace_id uuid, workspace_name text, workspace_slug text, asked_by uuid, asked_by_email text, plan text, period text
)
language plpgsql security definer set search_path = public as $$
begin
  if not is_instance_owner() then return; end if;
  return query
  with done as (
    update plan_request r
    set status = case when p_approve then 'approved' else 'declined' end, decided_at = now(), decided_by = current_actor()
    where r.id = p_id and r.status = 'pending'
    returning r.workspace_id, r.asked_by, r.plan, r.period
  )
  select d.workspace_id, w.name, w.slug::text, d.asked_by, u.email::text, d.plan, d.period
  from done d join workspace w on w.id = d.workspace_id left join app_user u on u.actor_id = d.asked_by;
end $$;
revoke all on function plan_request_decide(uuid, boolean) from public;
grant execute on function plan_request_decide(uuid, boolean) to tracker_app;

/* Where a new request is told to: the server's owners' addresses. */
create function plan_request_tells() returns table (email text)
language sql stable security definer set search_path = public as $$
  select u.email::text from instance_owner o join app_user u on u.actor_id = o.actor_id
  join actor a on a.id = o.actor_id where a.deleted_at is null
$$;
revoke all on function plan_request_tells() from public;
grant execute on function plan_request_tells() to tracker_app;
