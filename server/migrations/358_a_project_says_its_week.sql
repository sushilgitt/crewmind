/*
 * A project's week: the day it starts on and the days that are its weekend.
 * The a decision, beside `several_assignees`.
 *
 * - `project.week_starts`, an ISO day, 1 Monday … 7 Sunday; Monday by
 *   default, which is what every calendar here drew before.
 * - `project.weekend`, the ISO days that are not worked: Saturday and
 *   Sunday by default; none at all is allowed, all seven is not.
 *
 * Held by the database as well as by the endpoint: a day out of range, a
 * day twice, or a week with no working day in it is refused here too.
 * Idempotent: the columns are added once, the check's function replaced,
 * the constraints dropped and made again.
 */

alter table project add column if not exists week_starts smallint not null default 1;
alter table project add column if not exists weekend smallint[] not null default '{6,7}';

/* Distinct ISO days, no null among them, six at most. A function, because
   a check cannot hold a subquery. */
create or replace function week_days_ok(d smallint[]) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select cardinality(d) <= 6
     and array_position(d, null) is null
     and d <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]
     and cardinality(d) = (select count(distinct x) from unnest(d) as x)
$$;
/* Pure, and asked by every write to a project, whoever writes it. */
grant execute on function week_days_ok(smallint[]) to public;

alter table project drop constraint if exists project_week_starts_day;
alter table project add constraint project_week_starts_day check (week_starts between 1 and 7);
alter table project drop constraint if exists project_weekend_days;
alter table project add constraint project_weekend_days check (week_days_ok(weekend));
