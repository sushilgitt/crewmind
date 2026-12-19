/*
 * An approval lets go of what is deleted.
 *
 * Migration 374's trigger refused every change to an approval's run, its
 * standing approval and who closed it, and so refused the database's own
 * `on delete set null` when the run, the standing approval or the person
 * went: a workspace's purge stopped at its first approval. Letting go of a
 * reference grants nothing — `approval_used_at` stays, and it is what says
 * an approval was used — so a change to null is let through; anything else
 * is held as before.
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
    if old.closed_at is not null or old.answered_at is not null
       or current_actor() is distinct from old.author_id
       or new.closed_by is distinct from old.author_id then
      raise exception 'a question is closed once, by whoever asked it, before it is answered'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
