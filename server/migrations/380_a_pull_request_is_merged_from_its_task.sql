/*
 * A pull request, merged from its task.
 *
 * - What GitHub says of a pull request's size and whether it conflicts,
 *   and which branch it goes into — its own counts from the webhook, never
 *   the code.
 * - Who merged it and when: `merged_by` the person who pressed Merge here,
 *   written once, only as the person writing, never by an agent or a tool;
 *   `merged_login` GitHub's word for whoever merged it there.
 * - An open `github.merge` approval on the task is folded by the merge
 *   (`closed_why = 'merged'`) — by the person who merged a pull request of
 *   that task here, and nobody else. Closing opens nothing:
 *   `approvals_for_run` reads only answered, unclosed approvals.
 */

/* ------------------------------------------------------------ the columns */

alter table github_pull
  add column base_ref text,
  add column additions int,
  add column deletions int,
  add column changed_files int,
  add column mergeable boolean,
  add column merged_at timestamptz,
  add column merged_by uuid references actor(id) on delete set null,
  add column merged_login text;

/*
 * Who merged it here: written once, as whoever writes the row, by a person
 * in the product — not an agent, not a token, not GitHub or an import
 * acting as somebody — and only on a pull request that is merged. Let go
 * of (null) when that person is deleted.
 */
create function github_pull_merged_by() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.merged_by is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.merged_by is not distinct from old.merged_by then
    return new;
  end if;
  if (tg_op = 'UPDATE' and old.merged_by is not null)
     or current_actor() is null
     or new.merged_by is distinct from current_actor()
     or via_tool()
     or exists (select 1 from agent g where g.actor_id = current_actor())
     or new.state <> 'merged' then
    raise exception 'a pull request is said merged here only by the person who pressed it, once'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger github_pull_merged_by
  before insert or update of merged_by, state on github_pull
  for each row execute function github_pull_merged_by();

/* -------------------------------------------- an approval folded by a merge */

alter table comment drop constraint comment_closed_shape;
alter table comment add constraint comment_closed_shape check (
  ((closed_at is null) = (closed_why is null))
  and (closed_why is null or closed_why in ('replaced', 'closed', 'merged'))
  and (closed_at is null or (choices is not null and answered_at is null))
  and (closed_why is distinct from 'merged' or approval_kind = 'github.merge')
);

/*
 * As migration 375 has it, with one more way to close: an open, unanswered
 * `github.merge` approval on a task, folded as `merged` by the person
 * writing — not an agent, not a tool — who has merged a pull request of
 * that task here. Every other close is still the asking agent's own.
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
     and new.closed_at is not distinct from old.closed_at and new.closed_why is not distinct from old.closed_why then
    null;
  elsif new.closed_at is distinct from old.closed_at
     or new.closed_by is distinct from old.closed_by
     or new.closed_why is distinct from old.closed_why then
    if new.closed_why = 'merged' then
      if old.closed_at is not null or old.answered_at is not null
         or old.approval_kind is distinct from 'github.merge'
         or old.object_type <> 'task'
         or new.closed_at is null
         or current_actor() is null
         or new.closed_by is distinct from current_actor()
         or via_tool()
         or exists (select 1 from agent g where g.actor_id = current_actor())
         or not exists (
           select 1 from github_pull_task pt join github_pull p on p.id = pt.pull_id
           where pt.task_id = old.object_id and p.state = 'merged' and p.merged_by = current_actor()) then
        raise exception 'a merge approval is folded only by the person who merged a pull request of its task here'
          using errcode = 'check_violation';
      end if;
    elsif old.closed_at is not null or old.answered_at is not null
       or current_actor() is distinct from old.author_id
       or new.closed_by is distinct from old.author_id then
      raise exception 'a question is closed once, by whoever asked it, before it is answered'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

/*
 * The fold itself: every open `github.merge` approval on a task the person
 * can see, after they merged a pull request of it here. A definer because
 * an approval is the agent's comment, which `cmt_update` lets only its
 * author and the project's runners change; the trigger above is what
 * decides, whoever writes.
 */
create function fold_merge_approvals(p_task uuid) returns table (id uuid, asked uuid[])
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
    update comment c set closed_at = now(), closed_by = current_actor(), closed_why = 'merged'
    where c.object_type = 'task' and c.object_id = p_task and c.approval_kind = 'github.merge'
      and c.answered_at is null and c.closed_at is null and c.deleted_at is null
    returning c.id, c.asked;
end $$;
revoke all on function fold_merge_approvals(uuid) from public;
grant execute on function fold_merge_approvals(uuid) to tracker_app;
