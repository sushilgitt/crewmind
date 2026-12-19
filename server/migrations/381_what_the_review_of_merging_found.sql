/*
 * What the independent review of merging from a task found.
 * Migration 380 is applied where it
 * runs, so what changes in it is changed here.
 *
 * - A pull request from a fork is said so (`from_fork`), and by whose
 *   branch (`head_label`, GitHub's `owner:branch`): a stranger's fork that
 *   names a task's handle is not the agent's work, and is never merged from
 *   here.
 * - An Approve on a `github.merge` approval that no run has used yet is
 *   spent by the merge it was for, so the agent's next run is not let
 *   merge once more (#213 opened later, say): closed as `merged`, its
 *   answer kept. `approvals_for_run` reads only unclosed approvals.
 * - An open one is folded only when it names the pull request merged — its
 *   ref the number or the head commit, or its words `#<number>` — and the
 *   fold says which (`closed_pull`).
 */

alter table github_pull
  add column head_label text,
  add column from_fork boolean;

alter table comment add column closed_pull int;

/* Checked against every row there is without holding the table while it
   is: added unchecked, then validated. */
alter table comment drop constraint comment_closed_shape;
alter table comment add constraint comment_closed_shape check (
  ((closed_at is null) = (closed_why is null))
  and (closed_why is null or closed_why in ('replaced', 'closed', 'merged'))
  and (closed_at is null or (choices is not null and (
         answered_at is null
         /* An Approve spent by the merge it was for, never one a run used. */
         or (closed_why = 'merged' and approval_used_at is null))))
  and (closed_why is distinct from 'merged' or approval_kind = 'github.merge')
  and (closed_pull is null or (closed_why = 'merged' and closed_pull > 0))
) not valid;
alter table comment validate constraint comment_closed_shape;

/*
 * Whether an approval names a pull request: its ref the number (`212`,
 * `pr-212`, `pull/212`, `…/pull/212`) or the head commit (whole, or seven
 * hex characters or more of its start), or its words `#212`.
 */
create function approval_names_pull(p_ref text, p_what text, p_number int, p_sha text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(
    (p_ref is not null and (
       (p_sha is not null and lower(p_ref) = lower(p_sha))
       or (p_sha is not null and p_ref ~* '^[0-9a-f]{7,64}$' and lower(p_sha) like lower(p_ref) || '%')
       or p_ref ~* ('^(pr|pull|pulls)?[-/:]?' || p_number::text || '$')
       or p_ref ~* ('/pulls?/' || p_number::text || '$')))
    or (p_what is not null and p_what ~ ('#' || p_number::text || '([^0-9]|$)')),
    false)
$$;
grant execute on function approval_names_pull(text, text, int, text) to tracker_app;

/*
 * As migration 380 has it, with the fold made narrower and the spend: a
 * `merged` close names the pull request (`closed_pull`), merged here by the
 * person writing, of the approval's task; it may close an approval already
 * answered only when no run has used it. Every other close is still the
 * asking agent's own, and never names a pull request.
 */
create or replace function approval_stays_as_asked() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.approval_kind is not null and (
       new.body is distinct from old.body
       or new.approval_kind is distinct from old.approval_kind
       or new.approval_what is distinct from old.approval_what
       or new.approval_ref is distinct from old.approval_ref
       or (new.approval_allow is distinct from old.approval_allow and new.approval_allow is not null)) then
    raise exception 'an approval keeps what it asked'
      using errcode = 'check_violation';
  end if;
  if old.approval_kind is null and new.approval_kind is not null then
    raise exception 'a comment does not become an approval'
      using errcode = 'check_violation';
  end if;
  /* The run it was used by, deleted: the use stays, said by its time. */
  if new.approval_used_by is null and old.approval_used_by is not null
     and new.approval_used_at is not distinct from old.approval_used_at then
    null;
  elsif new.approval_used_by is distinct from old.approval_used_by
     or new.approval_used_at is distinct from old.approval_used_at then
    if old.approval_used_at is not null
       or new.approval_used_by is null or new.approval_used_at is null
       or current_actor() is distinct from old.author_id
       or approval_meaning(old.choices, old.answer) not in ('approve', 'always')
       or old.closed_at is not null
       or not exists (
         select 1 from agent_run r
         where r.id = new.approval_used_by and r.agent_id = old.author_id
           and r.object_type = 'task' and r.object_id = old.object_id and r.state = 'running') then
      raise exception 'an approval is used once, by a run of the agent that asked, on its task'
        using errcode = 'check_violation';
    end if;
  end if;
  /* Who closed it, gone: it stays closed. */
  if new.closed_by is null and old.closed_by is not null
     and new.closed_at is not distinct from old.closed_at and new.closed_why is not distinct from old.closed_why
     and new.closed_pull is not distinct from old.closed_pull then
    null;
  elsif new.closed_at is distinct from old.closed_at
     or new.closed_by is distinct from old.closed_by
     or new.closed_why is distinct from old.closed_why
     or new.closed_pull is distinct from old.closed_pull then
    if new.closed_why = 'merged' then
      if old.closed_at is not null
         or (old.answered_at is not null and old.approval_used_at is not null)
         or old.approval_kind is distinct from 'github.merge'
         or old.object_type <> 'task'
         or new.closed_at is null
         or new.closed_pull is null
         or current_actor() is null
         or new.closed_by is distinct from current_actor()
         or via_tool()
         or exists (select 1 from agent g where g.actor_id = current_actor())
         or not exists (
           select 1 from github_pull_task pt join github_pull p on p.id = pt.pull_id
           where pt.task_id = old.object_id and p.state = 'merged' and p.merged_by = current_actor()
             and p.number = new.closed_pull) then
        raise exception 'a merge approval is folded only by the person who merged a pull request of its task here'
          using errcode = 'check_violation';
      end if;
    elsif old.closed_at is not null or old.answered_at is not null
       or new.closed_pull is not null
       or current_actor() is distinct from old.author_id
       or new.closed_by is distinct from old.author_id then
      raise exception 'a question is closed once, by whoever asked it, before it is answered'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

/*
 * The fold, narrower, and the spend. After the person merged pull request
 * `p_number` (head `p_sha`) of a task they can see:
 * - every Approve on a `github.merge` approval of that task no run has used
 *   is spent — whichever pull request it was for, since a run would read it
 *   as leave to merge once, and the merge it was for is done;
 * - every open one that names this pull request is folded; one that names
 *   another, or nothing, stays open.
 */
drop function fold_merge_approvals(uuid);
create function fold_merge_approvals(p_task uuid, p_number int, p_sha text)
returns table (id uuid, asked uuid[], spent boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_actor() is null or via_tool() or exists (select 1 from agent g where g.actor_id = current_actor()) then
    return;
  end if;
  if not exists (
    select 1 from task t
    where t.id = p_task and t.deleted_at is null
      and (current_workspace() is null or t.workspace_id = current_workspace())
      and t.project_id in (select visible_projects())) then
    return;
  end if;
  return query
    update comment c set closed_at = now(), closed_by = current_actor(), closed_why = 'merged', closed_pull = p_number
    where c.object_type = 'task' and c.object_id = p_task and c.approval_kind = 'github.merge'
      and c.closed_at is null and c.deleted_at is null
      and (
        (c.answered_at is not null and c.approval_used_at is null
         and approval_meaning(c.choices, c.answer) in ('approve', 'always'))
        or (c.answered_at is null and approval_names_pull(c.approval_ref, c.approval_what, p_number, p_sha)))
    returning c.id, c.asked, (c.answered_at is not null);
end $$;
revoke all on function fold_merge_approvals(uuid, int, text) from public;
grant execute on function fold_merge_approvals(uuid, int, text) to tracker_app;
