/*
 * Folders come back to a project's Files.
 *
 * A folder was always a row of `file` with nothing to read from, and
 * `folder_id` was always there; what was missing is what keeps a tree a
 * tree. Asked here, for every path that writes — the API, an import, the
 * seed — rather than in one endpoint:
 *
 * 1. What a row is put in is a standing folder of its own project
 *    (`file_stays_in_its_project`, which already asked the project): not a
 *    document, not a deleted folder, not itself or anything inside it, and
 *    no deeper than four levels. A folder at the top is level one; a folder
 *    moved in brings the levels under it with it, counted with what is in
 *    the bin, so putting something back can never make a fifth. Each is a
 *    `check_violation` with its own words, which the API answers as
 *    `409 folder_cycle` and `409 too_deep`.
 *    Moves of folders in one project are taken one at a time — an advisory
 *    lock on the project, held to the end of the transaction — so two
 *    people moving two folders into each other at once cannot make a loop
 *    that each alone would have been refused.
 *
 * 2. No standing row is ever left inside a deleted folder
 *    (`file_leaves_a_deleted_folder`, a trigger deferred to the commit, so
 *    it sees the transaction's last word). A folder deleted with something
 *    in it its deleter could not delete — somebody else's, or a document
 *    kept from them that they cannot see — leaves that row standing, and
 *    it climbs to the nearest standing folder above, or the top level. A
 *    row restored into a folder that is gone climbs the same way. It takes
 *    the same lock, so a move into a folder and the folder's delete, at
 *    once, end with the row in the bin's folder's place either way.
 *
 * 3. One folder's contents are read as the screen draws them — its folders
 *    first, then pinned, then the latest change — from an index in that
 *    order (`file_in_folder`), by project and folder, the top level being
 *    the null folder.
 *
 * Rows: none changed. Locks: SHARE on `file` while the index is built,
 * until this file commits.
 */

set local lock_timeout = '3s';

/* ------------------------------------------------------------------ 1 */

create or replace function file_stays_in_its_project() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_project uuid;
  v_dir boolean;
  v_gone boolean;
  v_depth int;
  v_loop boolean;
  v_height int := 0;
begin
  if new.folder_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.folder_id is not distinct from old.folder_id
     and new.project_id is not distinct from old.project_id then
    return new;
  end if;
  select project_id, (body is null and url is null and storage_key is null)
    into v_project, v_dir
  from file where id = new.folder_id and workspace_id = new.workspace_id;
  if not found or new.project_id is null or v_project is distinct from new.project_id then
    raise exception 'a folder from another project' using errcode = 'check_violation';
  end if;
  if not v_dir then
    raise exception 'not a folder' using errcode = 'check_violation';
  end if;

  /* One project's folders move one at a time; what follows is read after
     the lock, each statement on what the last move committed. */
  perform pg_advisory_xact_lock(hashtextextended('tracker:folders:' || new.project_id::text, 0));

  select deleted_at is not null into v_gone from file where id = new.folder_id;
  if v_gone then
    raise exception 'a deleted folder' using errcode = 'check_violation';
  end if;

  /* The folders above the one it goes into, itself first: how deep that
     is, and whether the row is one of them. Sixty-four is a guard against
     a loop written before this, not a depth anything reaches. */
  with recursive up(id, parent, n) as (
    select f.id, f.folder_id, 1 from file f where f.id = new.folder_id
    union all
    select f.id, f.folder_id, up.n + 1 from file f join up on f.id = up.parent
    where up.n < 64
  )
  select count(*)::int, coalesce(bool_or(up.id = new.id), false) into v_depth, v_loop from up;
  if v_loop then
    raise exception 'a folder inside itself' using errcode = 'check_violation';
  end if;

  /* A folder brings the levels under it, the bin's included. */
  if new.body is null and new.url is null and new.storage_key is null then
    with recursive down(id, n) as (
      select new.id, 1
      union all
      select f.id, down.n + 1 from file f join down on f.folder_id = down.id
      where f.project_id = new.project_id
        and f.body is null and f.url is null and f.storage_key is null
        and down.n < 64
    )
    select max(n) into v_height from down;
  end if;
  if v_depth + v_height > 4 then
    raise exception 'folders nested too deep' using errcode = 'check_violation';
  end if;
  return new;
end $$;

/* Its trigger stays as it was: before insert, or an update of `folder_id`
   or `project_id`. A folder is never given a body, an address or bytes —
   the API refuses it — so a row does not stop being a folder under what
   it holds. */

/* ------------------------------------------------------------------ 2 */

create or replace function file_leaves_a_deleted_folder() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_to uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('tracker:folders:' || new.project_id::text, 0));
  /* As it is now, at the commit — not as the event saw it. */
  select f.id, f.project_id, f.workspace_id, f.folder_id, f.deleted_at,
         (f.body is null and f.url is null and f.storage_key is null) as dir
    into r
  from file f where f.id = new.id;
  if not found then
    return null;
  end if;

  if r.deleted_at is not null and r.dir then
    /* A folder gone: what still stands in it climbs. */
    if not exists (select 1 from file c
                   where c.project_id = r.project_id and c.folder_id = r.id and c.deleted_at is null) then
      return null;
    end if;
    v_to := r.folder_id;
  elsif r.deleted_at is null and r.folder_id is not null then
    /* A row standing again in a folder that is gone climbs out of it. */
    if not exists (select 1 from file p where p.id = r.folder_id and p.deleted_at is not null) then
      return null;
    end if;
    v_to := r.folder_id;
  else
    return null;
  end if;

  /* The nearest standing folder at or above where it was, or the top. */
  with recursive up(id, parent, gone, n) as (
    select f.id, f.folder_id, f.deleted_at is not null, 1 from file f where f.id = v_to
    union all
    select f.id, f.folder_id, f.deleted_at is not null, up.n + 1 from file f join up on f.id = up.parent
    where up.gone and up.n < 64
  )
  select up.id into v_to from up where not up.gone order by up.n limit 1;
  if not found then
    v_to := null;
  end if;

  if r.deleted_at is not null then
    update file set folder_id = v_to
    where project_id = r.project_id and folder_id = r.id and deleted_at is null;
  else
    update file set folder_id = v_to where id = r.id;
  end if;
  return null;
end $$;

create constraint trigger file_leaves_a_deleted_folder
  after update of deleted_at on file
  deferrable initially deferred
  for each row
  when (old.deleted_at is distinct from new.deleted_at and new.project_id is not null)
  execute function file_leaves_a_deleted_folder();

/* ------------------------------------------------------------------ 3 */

create index file_in_folder on file (
  project_id, folder_id,
  ((body is null and url is null and storage_key is null)) desc,
  pinned_at desc nulls last, updated_at desc, id desc
) where deleted_at is null;
