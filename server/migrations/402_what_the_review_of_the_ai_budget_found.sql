/*
 * What the independent review of a project's AI budget and of
 * read-only connections found.
 *
 * - A runner's spend line is keyed by its run in a column of its own,
 *   `run_id`, with its own unique index, and never has a `session`. It
 *   was keyed `session = 'run:<id>'`, the same column a client's report
 *   is keyed by, so an agent reporting `{ client: "Claude Code",
 *   session: "run:<id>", tokens: 1 }` replaced the measured line of its
 *   own run and lifted a spent budget. A client's report conflicts on
 *   `(task, actor, client, session) where session is not null`; a run's
 *   line has no session, so it can never be the row that report lands on.
 * - One line says at most 1,000,000,000 tokens and $10,000: a single
 *   report from anybody, a read-only token's included, set a project's
 *   budget spent for the month with one number.
 * - `project_ai_budget` is not forced under its own policies: its
 *   definers run as the table's owner, which on a database whose owner is
 *   not a superuser (`docs/self-hosting.md`) would have refused them every
 *   write. The security audit spec says why FORCE is left out.
 * - `ai_budget_told` answers only for a project the caller can see.
 * - `auth_token_read_only` answers only about the caller's own token.
 * - `agent_born_read_only`: an agent connected Read only is made so in the
 *   transaction that connects it, so no agent is left with full access
 *   when the second step fails.
 */

/* ----------------------------------------------------- a run's own line */

alter table task_spend add column run_id uuid;
alter table task_spend add constraint task_spend_run_has_no_session check (run_id is null or session is null);
create unique index task_spend_by_run on task_spend (run_id) where run_id is not null and deleted_at is null;

/*
 * The lines runners already wrote move onto it. Rows rewritten: only a
 * line whose session is `run:<id>` of a run that exists, written as that
 * run's agent on that run's task under the client the runner names for
 * that run's CLI — exactly the line the finish wrote, one a run at most
 * (`task_spend_once`). A line a client sent with a `run:` session of its
 * own stays where it is. Without touching `updated_at`, which the agent's
 * week counts by (`agentWork.ts`): moving a line is not a new report.
 */
alter table task_spend disable trigger touch;
update task_spend s set run_id = r.id, session = null
from agent_run r
where s.session like 'run:%'
  and s.session = 'run:' || r.id::text
  and s.actor_id = r.agent_id
  and s.task_id = r.object_id
  and s.client = case r.cli
    when 'codex' then 'Codex'
    when 'agy' then 'Antigravity'
    when 'gemini' then 'Gemini CLI'
    when 'grok' then 'Grok Build'
    when 'cursor' then 'Cursor'
    else 'Claude Code'
  end;
alter table task_spend enable trigger touch;

/* ------------------------------------------------- how much one line says */

/*
 * Not valid: a line written before this is not refused for what it says,
 * and a removed one (`deleted_at`) is never asked, so a line that says too
 * much can still be taken away. Every line written or changed from now on
 * is asked.
 */
alter table task_spend add constraint task_spend_plausible check (
  deleted_at is not null or (tokens <= 1000000000 and (cost_usd is null or cost_usd <= 10000))
) not valid;

/* ------------------------------------------------------- the budget's row */

alter table project_ai_budget no force row level security;

create or replace function ai_budget_told(p_project uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select m.actor_id from membership m
  join project pr on pr.id = p_project and pr.workspace_id = m.workspace_id
  where m.workspace_id = current_workspace() and m.deleted_at is null and m.joined_at is not null
    and p_project in (select visible_projects())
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

/* ------------------------------------------------------ a token's own word */

/*
 * 384's, about the caller's own token only: in the caller's workspace and
 * theirs (`again()` asks it inside a transaction as the token's person).
 * False for a token gone or somebody else's.
 */
create or replace function auth_token_read_only(p_token uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select t.read_only or coalesce((select g.read_only from agent g where g.actor_id = t.actor_id), false)
    from api_token t
    where t.id = p_token and t.actor_id = current_actor() and t.workspace_id = current_workspace()), false)
$$;

/* ------------------------------------------------- connected Read only */

/*
 * An agent made read-only as it is connected, in the same transaction as
 * `agent_connect`. Only ever narrows — it never gives full access back,
 * which stays `agent_set_read_only`'s, the sign-in role's — and only for
 * whoever may take the agent away (`agent_may_be_removed`), which is
 * less than `agent_disconnect`, already the application's. True when it
 * was made so.
 */
create function agent_born_read_only(p_agent uuid) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not agent_may_be_removed(p_agent) then
    return false;
  end if;
  update agent set read_only = true
  where actor_id = p_agent and workspace_id = current_workspace() and deleted_at is null;
  return found;
end $$;
revoke execute on function agent_born_read_only(uuid) from public;
grant execute on function agent_born_read_only(uuid) to tracker_app;
