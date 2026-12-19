/*
 * A pipeline of lists.
 *
 * A task moved into a list an agent takes is given to that agent whoever
 * is on it, the agent that moved it and the agents of the project's other
 * lists coming off. An agent's move is not a hop of the chain of three: it
 * is counted on the task instead, eight since a person last handed the
 * task on, within the day, and then the people are asked.
 *
 * - `task_passes(task)`: the agents' passes of a task since a person's own
 *   hand-off on it — a note `assigned` of kind `passed`, chain 1 or more —
 *   counted from the latest assignment or mention on the task with chain
 *   0 not made through a token, and within the day. A definer: the notes
 *   are their readers' rows. Answers nothing outside the caller's
 *   workspace, nor for a task the caller cannot read.
 * - `comment.stops_passes`: the question that stopped them, beside
 *   `stops_chain`, so its "Let them go on" gives the task to its list's
 *   agent as the person's own move. Not in any answer.
 */

alter table comment add column stops_passes boolean not null default false;

/* What `task_passes` walks, one task's hand-offs newest first, is
   `notification_handed_on`: built `concurrently`, in a file of its own
   (412), so `notification` takes writes while it is built. This file
   built it in a transaction before review; 411 drops that one. */

create function task_passes(p_task uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from notification n
  where n.object_id = p_task and n.object_type = 'task'
    and n.workspace_id = current_workspace() and is_member(current_workspace())
    /* The task the caller reads, under its own policies — asked as the
       caller, since a definer's body is not under them. */
    and exists (
      select 1 from task t
      where t.id = p_task and t.workspace_id = current_workspace() and t.deleted_at is null
        and t.project_id in (select visible_projects()))
    and n.reason = 'assigned' and n.kind = 'passed' and n.chain >= 1 and n.deleted_at is null
    and n.created_at > greatest(
      now() - interval '1 day',
      coalesce((
        select max(z.created_at) from notification z
        where z.object_id = p_task and z.object_type = 'task' and z.workspace_id = current_workspace()
          and z.reason in ('assigned', 'mentioned') and z.chain = 0 and z.handed_by_token is not true
          and z.deleted_at is null), '-infinity'::timestamptz))
$$;
revoke all on function task_passes(uuid) from public;
grant execute on function task_passes(uuid) to tracker_app;
