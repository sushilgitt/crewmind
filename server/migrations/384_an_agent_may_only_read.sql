/*
 * A connection that only reads.
 *
 * Two places say it: a token (`api_token.read_only`), chosen on the consent
 * page, when connecting an agent or making one by hand; and an agent
 * (`agent.read_only`), which makes every token of it read-only whichever
 * way it came. False by default, so every token and agent made before this
 * keeps full access. `can()` and the gate in front of every route refuse
 * what it may not do; the rows here only carry the choice to the request.
 */
alter table api_token add column read_only boolean not null default false;
alter table agent add column read_only boolean not null default false;
/* For the ten minutes between Allow and the trade. */
alter table oauth_code add column read_only boolean not null default false;
/* Account's list says it (002 grants the columns one at a time). */
grant select (read_only) on api_token to tracker_app;

/*
 * Who a token is, as before, and whether it only reads: its own word or its
 * agent's. Asked for every request through a token, so one index lookup
 * and one primary-key read at most.
 */
drop function auth_lookup_api_token(text);
create function auth_lookup_api_token(p_hash text)
returns table (actor_id uuid, workspace_id uuid, token_id uuid, project_ids uuid[], read_only boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
    update api_token t
    set last_used_at = now()
    where t.token_hash = p_hash
      and t.revoked_at is null
      and t.expires_at > now()
      and t.deleted_at is null
    returning t.actor_id, t.workspace_id, t.id, t.project_ids,
              t.read_only or coalesce((select g.read_only from agent g where g.actor_id = t.actor_id), false);
end $$;
grant execute on function auth_lookup_api_token(text) to tracker_app;

/*
 * The code carries the press's choice to the trade. The arguments before it
 * are 269's; null and false by default, so a call with seven still makes a
 * full-access code.
 */
drop function oauth_code_make(text, uuid, uuid, uuid, text, text, uuid);
create function oauth_code_make(
  p_hash text, p_workspace uuid, p_client uuid, p_actor uuid, p_uri text, p_challenge text,
  p_agent uuid default null, p_read_only boolean default false
) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from membership m
    where m.workspace_id = p_workspace and m.actor_id = p_actor and m.deleted_at is null
  ) then
    return false;
  end if;
  if p_agent is not null and not oauth_agent_managed(p_agent, p_workspace, p_actor) then
    return false;
  end if;
  insert into oauth_code (code_hash, workspace_id, client_id, actor_id, redirect_uri, challenge, expires_at, agent_id, read_only)
  values (p_hash, p_workspace, p_client, p_actor, p_uri, p_challenge, now() + interval '10 minutes', p_agent,
          coalesce(p_read_only, false));
  return true;
end $$;

drop function oauth_code_take(text);
create function oauth_code_take(p_hash text)
returns table (workspace_id uuid, client_id uuid, actor_id uuid, redirect_uri text, challenge text, agent_id uuid, read_only boolean)
language sql volatile security definer set search_path = public, pg_temp as $$
  update oauth_code c set used_at = now()
  where c.code_hash = p_hash and c.used_at is null and c.expires_at > now()
  returning c.workspace_id, c.client_id, c.actor_id, c.redirect_uri, c.challenge, c.agent_id, c.read_only
$$;

/* 152's, answering besides whether the pair it spent only read: the new
   pair is made the same, so a refresh never widens a connection. */
drop function oauth_refresh_take(text, uuid);
create function oauth_refresh_take(p_hash text, p_client uuid)
returns table (actor_id uuid, workspace_id uuid, name text, grant_id uuid, read_only boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  t record;
begin
  update api_token a
  set revoked_at = now(), refresh_hash = null, updated_at = now()
  where a.refresh_hash = p_hash and a.oauth_client_id = p_client
    and a.refresh_expires_at > now() and a.revoked_at is null and a.deleted_at is null
  returning a.actor_id, a.workspace_id, a.name, coalesce(a.oauth_grant, a.id) as g, a.read_only as ro into t;

  if found then
    insert into oauth_refresh_spent (hash, grant_id) values (p_hash, t.g) on conflict do nothing;
    delete from oauth_refresh_spent where spent_at < now() - interval '91 days';
    return query select t.actor_id, t.workspace_id, t.name, t.g, t.ro;
    return;
  end if;

  /* Spent before, and not a moment ago: somebody else has it. */
  update api_token a
  set revoked_at = now(), refresh_hash = null, updated_at = now()
  from oauth_refresh_spent s
  where s.hash = p_hash and s.spent_at < now() - interval '10 seconds'
    and a.oauth_grant = s.grant_id and a.oauth_client_id = p_client and a.revoked_at is null;
end $$;

/*
 * An agent made read-only, or given full access back. Read only: whoever
 * connected it or the owner (`agent_may_be_removed` — taking access away
 * hands nothing over). Full access: whoever connected it alone
 * (`agent_may_be_managed`) — it is a way to act as somebody's agent. The
 * row half of `agent.remove` and `agent.manage`; `can()` asked first. The
 * name, for the audit line; null when it may not.
 */
create function agent_set_read_only(p_agent uuid, p_read_only boolean) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  named text;
begin
  if p_read_only is null then
    return null;
  end if;
  if p_read_only and not agent_may_be_removed(p_agent) then
    return null;
  end if;
  if not p_read_only and not agent_may_be_managed(p_agent) then
    return null;
  end if;
  update agent set read_only = p_read_only
  where actor_id = p_agent and workspace_id = current_workspace() and deleted_at is null;
  select a.name into named from actor a where a.id = p_agent;
  return named;
end $$;

/*
 * One of the person's own tokens, read-only or not — never anybody else's,
 * never an agent's (its page says it for all of them), never one revoked.
 * Its id when it changed; null when it is not theirs to change.
 */
create function api_token_set_read_only(p_token uuid, p_read_only boolean) returns uuid
language sql volatile security definer set search_path = public, pg_temp as $$
  update api_token t set read_only = p_read_only, updated_at = now()
  where t.id = p_token and p_read_only is not null
    and t.actor_id = current_actor() and t.workspace_id = current_workspace()
    and t.revoked_at is null and t.deleted_at is null
    and not exists (select 1 from agent g where g.actor_id = t.actor_id)
  returning t.id
$$;

/* The sign-in role's, as every function that makes, trades or widens a
   token is (migrations 308, 311): never the application's or anybody's. */
grant execute on function oauth_code_make(text, uuid, uuid, uuid, text, text, uuid, boolean) to tracker_auth;
grant execute on function oauth_code_take(text) to tracker_auth;
grant execute on function oauth_refresh_take(text, uuid) to tracker_auth;
grant execute on function agent_set_read_only(uuid, boolean) to tracker_auth;
grant execute on function api_token_set_read_only(uuid, boolean) to tracker_auth;
revoke execute on function oauth_code_make(text, uuid, uuid, uuid, text, text, uuid, boolean) from tracker_app, public;
revoke execute on function oauth_code_take(text) from tracker_app, public;
revoke execute on function oauth_refresh_take(text, uuid) from tracker_app, public;
revoke execute on function agent_set_read_only(uuid, boolean) from tracker_app, public;
revoke execute on function api_token_set_read_only(uuid, boolean) from tracker_app, public;
revoke execute on function auth_lookup_api_token(text) from public;

/*
 * Whether a token only reads now — for a connection that outlives its
 * request (a document's socket asks again before an edit, `again()`), so an
 * agent switched to Read only while its socket is open stops typing at
 * once rather than at its next connection. False for a token gone.
 */
create function auth_token_read_only(p_token uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select t.read_only or coalesce((select g.read_only from agent g where g.actor_id = t.actor_id), false)
    from api_token t where t.id = p_token), false)
$$;
revoke execute on function auth_token_read_only(uuid) from public;
grant execute on function auth_token_read_only(uuid) to tracker_app;
