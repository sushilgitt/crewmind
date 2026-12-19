/*
 * What the review of skills found.
 *
 * Which marked document is first — the instructions every agent reads —
 * is the oldest `for_agents_at` (migration 390). The trigger that says who
 * may change what agents read (310) fired on `for_agents` alone, so a
 * write of `for_agents_at` by itself put another document first without
 * anybody being asked. It fires on either now, and asks the same.
 *
 * Rows: none. Locks: SHARE ROW EXCLUSIVE on `file` for the trigger,
 * asked for no longer than three seconds.
 */
set local lock_timeout = '3s';

create or replace function file_for_agents_is_the_runners() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (new.for_agents is distinct from old.for_agents
      or new.for_agents_at is distinct from old.for_agents_at)
     and current_actor() is not null
     and not may_point_agents(old.project_id) then
    raise exception 'Not yours to say what agents read here.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function file_for_agents_is_the_runners() from public;

drop trigger file_for_agents_is_the_runners on file;
create trigger file_for_agents_is_the_runners
  before update of for_agents, for_agents_at on file
  for each row execute function file_for_agents_is_the_runners();
