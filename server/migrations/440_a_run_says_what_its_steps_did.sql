/*
 * A run's window.
 *
 * - `agent_run_step.tool`, `.act`, `.path` — what a tool step did, as the
 *   runner tells it: the tool's own name, `command` / `edit` / `read`, and
 *   the file's path relative to the run's working folder. Each optional: an
 *   older runner sends none of them. Written as the rest of a step is, by
 *   the agent on its own running run (`ars_say`, migration 343; insert is
 *   granted on the table, so the new columns come with it). The server
 *   checks the path is relative before it gets here; the check below is
 *   the floor under that.
 *
 * - `agent_run.why` — `passed` (a task moved into the agent's list) or
 *   `unblocked` (its last blocker finished), which the run's `reason`
 *   (`assigned`) cannot say. Filled when the run is queued, from the kind
 *   of the note that queued it — the newest note for that agent on that
 *   thing, made in the same transaction — by a trigger of its own, so the
 *   wake's function is not written again here. The agent's update grant is
 *   by column (migration 344) and does not name it: no runner writes it.
 *
 * Read as before: steps as their run, a run as its thing (`ar_read`,
 * `ars_read`). Nothing here widens who sees what.
 */

alter table agent_run_step
  add column tool text check (char_length(tool) between 1 and 100),
  add column act text check (act in ('command', 'edit', 'read')),
  add column path text check (
    char_length(path) between 1 and 300
    and path !~ '^[/\\~]'
    and path !~ '^[A-Za-z]:'
    and path !~ '(^|/)\.\.(/|$)'
    and path !~ '[[:cntrl:]]');

alter table agent_run add column why text check (why in ('passed', 'unblocked'));

create function agent_run_why() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.why is null and new.object_type::text = 'task' then
    select case when n.kind in ('passed', 'unblocked') then n.kind end into new.why
    from notification n
    where n.workspace_id = new.workspace_id and n.actor_id = new.agent_id and n.object_id = new.object_id
      and n.created_at >= now() - interval '5 seconds'
    order by n.created_at desc, n.id desc
    limit 1;
  end if;
  return new;
end $$;
revoke all on function agent_run_why() from public;

create trigger agent_run_why before insert on agent_run
  for each row execute function agent_run_why();
