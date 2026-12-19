/*
 * One person on a task, unless its project says several.
 *
 * By a decision a task has one assignee, and several is a
 * project's switch, off by default. The list (`assignee_ids`, migration
 * 145) stays: a project that turns it on has what it had.
 *
 * - `project.several_assignees`, false for a project made from now on.
 * - The projects that already have a task with two or more people on it,
 *   in the bin or not, are turned on, so nothing changes for them. Done
 *   once, with the column: run again, this changes nothing.
 * - `task_one_assignee`, a trigger on `task.assignee_ids`: more than one
 *   person on a task of a project that is off is refused, unless the new
 *   list only takes people off the one the task had — a task with three,
 *   from before the switch was turned off, can still be brought down to
 *   one. The application asks first and answers 422 `one_assignee`; this
 *   is what holds for a path that forgets, and `answerError` gives its
 *   refusal the same answer.
 */

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'project' and column_name = 'several_assignees'
  ) then
    alter table project add column several_assignees boolean not null default false;
    update project p set several_assignees = true
    where exists (select 1 from task t where t.project_id = p.id and cardinality(t.assignee_ids) > 1);
  end if;
end $$;

create or replace function task_one_assignee() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if cardinality(new.assignee_ids) < 2 then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.assignee_ids <@ old.assignee_ids then
    return new;
  end if;
  if exists (select 1 from project p where p.id = new.project_id and p.several_assignees) then
    return new;
  end if;
  raise exception 'one_assignee' using errcode = 'P0001';
end $$;
revoke all on function task_one_assignee() from public;

drop trigger if exists task_one_assignee on task;
create trigger task_one_assignee
  before insert or update of assignee_ids on task
  for each row execute function task_one_assignee();
