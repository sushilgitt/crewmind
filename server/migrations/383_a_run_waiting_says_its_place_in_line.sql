/*
 * A run waiting says its place in line.
 *
 * A run queued while its agent already runs as many as it may at once
 * (`agent.concurrency`, migration 348) waits for one of them to end, and
 * the room said *will start soon* for as long as that took. Now it says
 * *next in line*, *3rd in line*.
 *
 * Counted over every run of that agent its runner would take first — the
 * queued ones before it, not past their wait, whose thing has no run going
 * (`take` in `server/src/http/runner.ts` skips those) — including runs on
 * things the reader cannot see: a definer, answering a count and nothing
 * about what they are. Null while the agent has room for another run, and
 * for a run that is not queued.
 */
create function agent_run_place(p_run uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select case
           when (select count(*) from agent_run x where x.agent_id = r.agent_id and x.state = 'running')
                >= coalesce((select g.concurrency from agent g where g.actor_id = r.agent_id and g.deleted_at is null), 8)
           then 1 + (
             select count(*)::int from agent_run q
             where q.agent_id = r.agent_id and q.state = 'queued'
               and (q.expires_at is null or q.expires_at > now())
               and (q.queued_at, q.id) < (r.queued_at, r.id)
               and not exists (
                 select 1 from agent_run x
                 where x.agent_id = q.agent_id and x.object_id = q.object_id and x.state = 'running'))
         end
  from agent_run r
  where r.id = p_run and r.workspace_id = current_workspace() and is_member(r.workspace_id) and r.state = 'queued'
$$;
revoke all on function agent_run_place(uuid) from public;
grant execute on function agent_run_place(uuid) to tracker_app;
