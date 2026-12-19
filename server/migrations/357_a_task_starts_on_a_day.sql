/*
 * A task's start date.
 *
 * `starts_on`, a day like `due_on`: the timeline draws a task as a bar from
 * the day it starts to the day it is due. A date and not a time, because a
 * time with a zone moved a bar by a day for whoever was west of the server.
 * `starts_at` and `ends_at` (times, from the calendar that was taken out)
 * are not this and are left as they are.
 *
 * The start is never after the due date. The application works the pair
 * out (`datesInOrder` in shared-schema) and records what it did; this
 * trigger is what holds for a path that forgets — an importer, a seed, a
 * repeat — and it moves the date that was not changed to the one that was,
 * as the application does, never refusing.
 *
 * Idempotent: the column is added once, the function replaced, the trigger
 * dropped and made again.
 */

alter table task add column if not exists starts_on date;

create or replace function task_dates_in_order() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.starts_on is null or new.due_on is null or new.starts_on <= new.due_on then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.starts_on is distinct from old.starts_on
     and new.due_on is not distinct from old.due_on then
    /* Only the start moved: the due date follows it. */
    new.due_on := new.starts_on;
  else
    /* The due date moved, or both did, or it is new: the start comes to it. */
    new.starts_on := new.due_on;
  end if;
  return new;
end $$;
revoke all on function task_dates_in_order() from public;

drop trigger if exists task_dates_in_order on task;
create trigger task_dates_in_order
  before insert or update of starts_on, due_on on task
  for each row execute function task_dates_in_order();
