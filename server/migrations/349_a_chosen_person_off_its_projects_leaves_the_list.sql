/*
 * A chosen person taken off the agent's projects leaves its list,
 * after the security
 * review of.
 *
 * Migration 348 stopped such a person counting at once (`agent_picked`
 * asks for a shared project each time) and dropped the row only at the
 * manager's next save. Until then the row stood, and putting the person —
 * or the agent — back on a project they share made them count again
 * without the manager choosing them a second time. A choice is the
 * manager's to make, not a project's membership to remember.
 *
 * So when a `project_member` row ends — soft-deleted, as removing,
 * leaving and leaving the workspace do, or deleted, as a project going
 * for good cascades — every row of `agent_work_giver` that row was part
 * of goes too if the two no longer share a project: the person's, as a
 * giver, and the agent's, as the one taking work. The same question
 * `agent_picked` and `agent_work_givers` ask, mirroring the trigger that
 * empties the lists when somebody leaves the workspace.
 *
 * An agent left on Chosen people with nobody on its list takes work from
 * its connector's side alone, as Only me does, and is saved as Only me on
 * its next save; no wider door than before.
 *
 * Rows: deletes the `agent_work_giver` rows that already share no project,
 * which count for nothing today; 348 goes live with this file, so in
 * production there are none to delete. Locks: SHARE ROW EXCLUSIVE on
 * `project_member` for its triggers, until this file commits.
 */

set local lock_timeout = '3s';

create function agent_work_giver_off_projects() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r project_member := case when tg_op = 'DELETE' then old else new end;
begin
  delete from agent_work_giver w
  where w.workspace_id = r.workspace_id
    and (w.actor_id = r.actor_id or w.agent_id = r.actor_id)
    and not exists (
      select 1 from project_member a
      join project_member b on b.project_id = a.project_id and b.actor_id = w.actor_id and b.deleted_at is null
      where a.actor_id = w.agent_id and a.deleted_at is null);
  return null;
end $$;
revoke all on function agent_work_giver_off_projects() from public;

create trigger project_member_leaves_work_givers after update of deleted_at on project_member
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function agent_work_giver_off_projects();

create trigger project_member_gone_leaves_work_givers after delete on project_member
  for each row when (old.deleted_at is null)
  execute function agent_work_giver_off_projects();

/* What already stands on nothing. */
delete from agent_work_giver w
where not exists (
  select 1 from project_member a
  join project_member b on b.project_id = a.project_id and b.actor_id = w.actor_id and b.deleted_at is null
  where a.actor_id = w.agent_id and a.deleted_at is null);
