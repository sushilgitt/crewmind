/*
 * What the independent review of approvals found.
 *
 * - A standing `branch.delete` opened every run in its project, and the
 *   runner lifted git's lock for it, so pushing was open for good. No kind
 *   the runner holds is standing now: `branch.delete` joins `git.push` and
 *   `github.merge` with Approve and Deny alone. Its approvals asked before
 *   carry those two choices from here (Approve always read as Approve), and
 *   the standing approvals of it there were are deleted.
 * - `approvals_for_run` reads no standing approval at all — none can be of
 *   a kind it opens — and only approvals of the run's own project.
 * - A question is written only on the project its task is on: `cmt_write`
 *   does not tie a comment's project to its task's, and an approval's
 *   project is what says who may answer it.
 * - `answer_approval` refuses Approve always where a kind has none.
 * - `allow_made` says who allowed a standing approval only in a project the
 *   reader can see.
 */

/* ----------------------------------------------- no standing held kind */

create or replace function approval_choices(p_kind text) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select case when p_kind in ('git.push', 'github.merge', 'branch.delete')
    then '[{"label": "Approve", "recommended": false}, {"label": "Deny", "recommended": false}]'::jsonb
    else '[{"label": "Approve", "recommended": false}, {"label": "Approve always", "recommended": false}, {"label": "Deny", "recommended": false}]'::jsonb
  end
$$;

/* The branch.delete approvals asked before: two choices, the answer kept in
   meaning — Approve always is Approve now, Deny moves up. Written past the
   triggers that keep a question as asked, which is what this changes. */
do $$
begin
  if exists (select 1 from comment where approval_kind = 'branch.delete' and jsonb_array_length(choices) = 3) then
    alter table comment disable trigger question_stays_as_asked;
    alter table comment disable trigger approval_stays_as_asked;
    update comment
       set choices = approval_choices('branch.delete'),
           answer = case when answer is null then null when answer <= 1 then 0 else 1 end
     where approval_kind = 'branch.delete' and jsonb_array_length(choices) = 3;
    alter table comment enable trigger question_stays_as_asked;
    alter table comment enable trigger approval_stays_as_asked;
  end if;
end $$;

/* The standing ones there were go, after the approvals they answered have
   their two choices: the delete sets those approvals' `approval_allow` to
   null, which checks their shape again. What they answered keeps its
   answer. (Moved here by the second review; `migrate.ts` keeps no
   checksum, and no database met such a row — dev had none, production
   has no approvals.) */
delete from agent_allow where kind in ('git.push', 'github.merge', 'branch.delete');
alter table agent_allow drop constraint if exists agent_allow_kind_check;
alter table agent_allow add constraint agent_allow_kind_check check (
  char_length(kind) <= 60 and kind ~ '^[a-z][a-z0-9_-]{0,29}(\.[a-z0-9_-]{1,30}){0,3}$'
  /* Every push, merge and branch deleted is a press of its own. */
  and kind not in ('git.push', 'github.merge', 'branch.delete'));


/* ------------------------------------- a question is on its task's project */

create or replace function approval_born_answered() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.object_type = 'task' and not exists (
       select 1 from task t where t.id = new.object_id and t.project_id = new.project_id
         and t.workspace_id = new.workspace_id) then
    raise exception 'a question is on the project its task is on'
      using errcode = 'check_violation';
  end if;
  if new.closed_at is not null or new.approval_used_at is not null or new.approval_used_by is not null then
    raise exception 'a question is born open'
      using errcode = 'check_violation';
  end if;
  if new.answered_at is null and new.answer is null and new.answered_by is null and new.approval_allow is null then
    return new;
  end if;
  if new.approval_kind is null or new.approval_allow is null or new.answered_by is not null
     or approval_meaning(new.choices, new.answer) is distinct from 'approve'
     or not exists (
       select 1 from agent_allow a
       where a.id = new.approval_allow and a.taken_back_at is null
         and a.agent_id = new.author_id and a.project_id = new.project_id
         and a.kind = new.approval_kind and a.workspace_id = new.workspace_id) then
    raise exception 'a question is answered by a press, or at once by a standing approval of its agent, project and kind'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

/* ------------------------------------------------- what a run may do */

create or replace function approvals_for_run(p_run uuid, p_held text[]) returns text[]
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  r_row agent_run%rowtype;
  kinds text[];
begin
  select r.* into r_row from agent_run r
   where r.id = p_run and r.agent_id = current_actor() and r.workspace_id = current_workspace()
     and r.state = 'running' and agent_is_runner(r.agent_id);
  if not found or r_row.object_type <> 'task' then
    return '{}';
  end if;
  /* A press on this run's task, by its agent, in its project, used now. */
  with used as (
    update comment c set approval_used_by = r_row.id, approval_used_at = now()
     where c.object_type = 'task' and c.object_id = r_row.object_id
       and c.workspace_id = r_row.workspace_id
       and c.project_id = r_row.project_id
       and c.author_id = r_row.agent_id
       and c.approval_kind = any (p_held)
       and c.answered_at is not null and c.approval_used_at is null
       and c.closed_at is null and c.deleted_at is null
       and approval_meaning(c.choices, c.answer) = 'approve'
       and exists (select 1 from task t where t.id = c.object_id and t.deleted_at is null
                     and t.project_id = r_row.project_id)
    returning c.approval_kind
  )
  select coalesce(array_agg(distinct k order by k), '{}') into kinds from (select approval_kind as k from used) s;
  return kinds;
end $$;

/* ---------------------------------------------------------- answering */

create or replace function answer_approval(q uuid, pick int) returns text
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  q_row comment%rowtype;
begin
  if current_actor() is null or via_tool() or exists (select 1 from agent g where g.actor_id = current_actor()) then
    return 'missing';
  end if;
  select c.* into q_row from comment c
   where c.id = q and c.deleted_at is null and c.approval_kind is not null
     and c.object_type = 'task'
     and (current_workspace() is null or c.workspace_id = current_workspace())
     and c.project_id in (select visible_projects())
     and exists (select 1 from task t where t.id = c.object_id and t.deleted_at is null
                   and t.project_id = c.project_id
                   and t.project_id in (select visible_projects()))
   for update;
  if not found then
    return 'missing';
  end if;
  if not may_answer_approval(q_row.author_id, q_row.project_id) then
    return 'forbidden';
  end if;
  if q_row.answered_at is not null then
    return 'answered';
  end if;
  if q_row.closed_at is not null then
    return 'closed';
  end if;
  if pick < 0 or pick >= jsonb_array_length(q_row.choices)
     or (approval_meaning(q_row.choices, pick) = 'always'
         and q_row.approval_kind in ('git.push', 'github.merge', 'branch.delete')) then
    return 'out_of_range';
  end if;
  update comment set answer = pick, answered_by = current_actor(), answered_at = now()
   where id = q;
  if approval_meaning(q_row.choices, pick) = 'always' then
    insert into agent_allow (id, workspace_id, agent_id, project_id, kind, made_by, question_id)
    values (gen_random_uuid(), q_row.workspace_id, q_row.author_id, q_row.project_id,
            q_row.approval_kind, current_actor(), q)
    on conflict (agent_id, project_id, kind) where taken_back_at is null do nothing;
  end if;
  return 'done';
end $$;

/* ------------------------------------------------- who allowed it, seen */

create or replace function allow_made(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('by_name', a.name, 'at', w.made_at)
  from agent_allow w left join actor a on a.id = w.made_by
  where w.id = p_id and w.workspace_id = current_workspace() and is_member(w.workspace_id)
    and w.project_id in (select visible_projects())
$$;
