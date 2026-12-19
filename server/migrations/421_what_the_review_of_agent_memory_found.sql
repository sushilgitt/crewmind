/*
 * What the independent review of found.
 *
 * - A memory forgotten stays forgotten. `agent_memory_file` read a trashed,
 *   narrowed or moved document as no memory, and the same document
 *   restored, published to the project again or moved back read as the
 *   memory once more — its row was still there. Now the row goes the moment
 *   the document stops being one: a trigger on the file's `deleted_at`,
 *   `audience` and `project_id`. The next `remember` makes a new document,
 *   and the old one is an ordinary document of the project.
 * - `agent_memory_here` answers only somebody on the project, as the
 *   table's own policy does: the workspace and membership alone let anybody
 *   in it learn which document is which agent's memory on a project they
 *   are not on.
 *
 * Rows: none rewritten. Locks: a trigger on `file` (SHARE ROW EXCLUSIVE for
 * the moment it takes to add); `agent_memory_here` replaced in place (its
 * grant stays).
 */

set local lock_timeout = '3s';

/* ---------------------------------------------- forgotten stays forgotten */

/* A definer: nobody but `agent_memory_keep` writes the table, and whoever
   trashes, narrows or moves the document may be anybody who can. */
create function agent_memory_forgotten() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agent_memory m
  where m.workspace_id = new.workspace_id and m.file_id = new.id;
  return null;
end $$;
revoke all on function agent_memory_forgotten() from public;

create trigger agent_memory_forgotten
  after update of deleted_at, audience, project_id on file
  for each row
  when (new.deleted_at is not null
        or new.audience is distinct from 'project'
        or new.project_id is distinct from old.project_id)
  execute function agent_memory_forgotten();

/* ---------------------------------------------------- on the project only */

create or replace function agent_memory_here(p_agent uuid, p_project uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select agent_memory_file(p_agent, p_project)
  where is_member(current_workspace())
    and exists (select 1 from project p where p.id = p_project and p.workspace_id = current_workspace())
    and in_project(p_project)
$$;
