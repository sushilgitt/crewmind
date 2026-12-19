/*
 * Whoever wrote a document chooses who can edit it,
 * a decision of 5 December 2026.
 *
 * `file.editors` says who changes a written document: `all` (everyone who
 * can see it, as far as each may edit somebody else's document — what every
 * document was), `author` (its author), or `chosen` (its author and the
 * people in `file_editor`). Under the last two the owner and whoever runs
 * the project may always edit it too, in person — `can()` decides that,
 * with the rest; the database holds who may say who edits.
 *
 * One column rather than a flag beside a list, as `audience` is (migration
 * 278): chosen with nobody left on the list is its author's.
 *
 * And what the independent review of it found, held here too: an agent
 * that wrote a document chooses nothing at this floor; who sees a document
 * kept to some editors is changed only by whoever may choose them
 * (`may_share_file` with its `editors`, which the audience trigger and
 * `file_reader`'s policies now ask); somebody leaving takes their places
 * on its editors with a word to every room open on it; and marking an
 * agent's memory for agents forgets it as the memory.
 *
 * Rows: none rewritten. The column comes with `all` as its default, which
 * is what every file there is was until now. Locks: ACCESS EXCLUSIVE on
 * `file` for the column (a default that is a constant writes no rows) and
 * the check (validated in the same file, so held to its end), SHARE ROW
 * EXCLUSIVE for the triggers, each asked for no longer than three seconds.
 */
set local lock_timeout = '3s';

alter table file add column editors text not null default 'all';
alter table file add constraint file_editors_check
  check (editors in ('all', 'author', 'chosen')) not valid;
alter table file validate constraint file_editors_check;

/* Only a written document is ever kept to some editors: an upload, a link
   and a folder have no words to change here. */
alter table file add constraint file_editors_are_a_documents
  check (editors = 'all' or (body is not null and storage_key is null and url is null)) not valid;
alter table file validate constraint file_editors_are_a_documents;

create table file_editor (
  workspace_id uuid not null references workspace(id),
  file_id uuid not null references file(id) on delete cascade,
  actor_id uuid not null references actor(id),
  created_at timestamptz not null default now(),
  primary key (workspace_id, file_id, actor_id)
);
/* An account's clear-out, and somebody leaving, find their rows by the person. */
create index file_editor_by_actor on file_editor (workspace_id, actor_id);

/* ------------------------------------------------- who may choose */

/*
 * Who may say who edits a document — `file.editors` in `can()`: its author
 * on the project, or a person who is the owner or runs the project
 * (`may_point_agents`, migration 310: never an agent). The author is never
 * an agent either: `file.editors` is no agent's in `can()`, and a document
 * an agent wrote is not one it may open to every agent at this floor.
 * `can()` asks more — never through a token — and the server asks it
 * first; this is the floor.
 */
create function may_choose_editors(p_author uuid, p_project uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_project is not null and (
    (p_author = current_actor() and in_project(p_project)
     and not exists (select 1 from agent g where g.actor_id = current_actor()))
    or may_point_agents(p_project)
  )
$$;
revoke all on function may_choose_editors(uuid, uuid) from public;
grant execute on function may_choose_editors(uuid, uuid) to tracker_app;

/*
 * Who edits changes only by somebody who may choose. A write with nobody
 * signed in — a migration, the clear-out — is the owner's of the database.
 */
create function file_editors_are_the_choosers() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.editors is distinct from old.editors
     and current_actor() is not null
     and not may_choose_editors(old.author_id, old.project_id) then
    raise exception 'Not yours to say who edits it.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function file_editors_are_the_choosers() from public;
create trigger file_editors_are_the_choosers before update of editors on file
  for each row execute function file_editors_are_the_choosers();

/* ------------------------------------------------- who sees it, narrowed */

/*
 * The share right as the database asks it of a document with its `editors`
 * (`file.share` in `can()`). On everyone who can see it, what it was
 * (migration 279): the author, or whoever may edit somebody else's
 * document there. Kept to some editors, also somebody who may choose them —
 * its author, the owner or whoever runs the project — so `edit.any` and the
 * workspace switch, which the choice narrows, do not widen who reads it
 * either.
 */
create function may_share_file(p_author uuid, p_project uuid, p_editors text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select may_share_file(p_author, p_project)
    and (p_editors = 'all' or may_choose_editors(p_author, p_project))
$$;
revoke all on function may_share_file(uuid, uuid, text) from public;
grant execute on function may_share_file(uuid, uuid, text) to tracker_app;

/* 279's trigger and policies, asking it with the document's `editors`. */
create or replace function file_audience_is_the_sharers() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.audience is distinct from old.audience then
    if new.audience = 'author' then
      raise exception 'A document is not made a draft again.' using errcode = '42501';
    end if;
    if current_actor() is not null and not may_share_file(old.author_id, old.project_id, old.editors) then
      raise exception 'Not yours to say who sees it.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop policy fr_write on file_reader;
create policy fr_write on file_reader for insert with check (
  is_member(workspace_id) and (current_workspace() is null or workspace_id = current_workspace())
  and exists (
    select 1 from file f
    where f.id = file_reader.file_id and f.workspace_id = file_reader.workspace_id
      and f.deleted_at is null and f.body is not null and f.storage_key is null and f.url is null
      and may_share_file(f.author_id, f.project_id, f.editors)
  )
  and chosen_may_be(file_id, actor_id)
);
drop policy fr_delete on file_reader;
create policy fr_delete on file_reader for delete using (
  is_member(workspace_id) and (current_workspace() is null or workspace_id = current_workspace())
  and exists (
    select 1 from file f
    where f.id = file_reader.file_id and f.workspace_id = file_reader.workspace_id
      and may_share_file(f.author_id, f.project_id, f.editors)
  )
);

/* ------------------------------------------------- the list */

/*
 * Read by whoever may read the file, in the workspace of the session; written
 * and taken away only by whoever may choose, and only for somebody who may be
 * one of the document's people (`chosen_may_be`, migration 289). Whether they
 * also see it is the server's to ask before the write, and the read policy's
 * on every edit after: a chosen editor who cannot read the file reaches
 * nothing to edit.
 */
alter table file_editor enable row level security;
create policy fe_read on file_editor for select using (
  is_member(workspace_id) and (current_workspace() is null or workspace_id = current_workspace())
  and exists (select 1 from file f where f.id = file_editor.file_id and f.workspace_id = file_editor.workspace_id)
);
create policy fe_write on file_editor for insert with check (
  is_member(workspace_id) and (current_workspace() is null or workspace_id = current_workspace())
  and exists (
    select 1 from file f
    where f.id = file_editor.file_id and f.workspace_id = file_editor.workspace_id
      and f.deleted_at is null and f.body is not null and f.storage_key is null and f.url is null
      and may_choose_editors(f.author_id, f.project_id)
  )
  and chosen_may_be(file_id, actor_id)
);
create policy fe_delete on file_editor for delete using (
  is_member(workspace_id) and (current_workspace() is null or workspace_id = current_workspace())
  and exists (
    select 1 from file f
    where f.id = file_editor.file_id and f.workspace_id = file_editor.workspace_id
      and may_choose_editors(f.author_id, f.project_id)
  )
);
grant select, insert, delete on file_editor to tracker_app;

/* ------------------------------------------------- leaving */

/*
 * Every room open on a document asked again who may write in it, as the
 * server's `access` is said (`realtime.ts`, `coedit.ts`): a place on its
 * editors taken here, by a trigger, reaches a writer's open socket at once
 * rather than at its next check.
 */
create function file_editor_said_gone(p_file uuid) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  select pg_notify('realtime', json_build_object(
    'topic', 'doc:' || p_file::text, 'kind', 'access', 'payload', json_build_object())::text)
$$;
revoke all on function file_editor_said_gone(uuid) from public;

/*
 * A place on a document's editors goes with the person's place on its
 * project and in the workspace, as a place on its readers does (migration
 * 288's rule, erase included): added back, they are chosen again or not, by
 * somebody, on purpose.
 */
create function file_editor_goes_with_its_person() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_file uuid;
begin
  if tg_op = 'UPDATE' and exists (
    select 1 from workspace w
    where w.id = new.workspace_id and w.deleted_at is not null and w.deleted_at = new.deleted_at) then
    return null;
  end if;
  if tg_table_name = 'membership' then
    for v_file in
      delete from file_editor where workspace_id = old.workspace_id and actor_id = old.actor_id
      returning file_id
    loop
      perform file_editor_said_gone(v_file);
    end loop;
  else
    for v_file in
      delete from file_editor e using file f
      where e.workspace_id = old.workspace_id and e.actor_id = old.actor_id
        and f.id = e.file_id and f.project_id = old.project_id
      returning e.file_id
    loop
      perform file_editor_said_gone(v_file);
    end loop;
  end if;
  return null;
end $$;
revoke all on function file_editor_goes_with_its_person() from public;
create trigger file_editor_goes_with_membership after update of deleted_at on membership
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function file_editor_goes_with_its_person();
create trigger file_editor_goes_with_membership_row after delete on membership
  for each row execute function file_editor_goes_with_its_person();
create trigger file_editor_goes_with_project_member after update of deleted_at on project_member
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function file_editor_goes_with_its_person();
create trigger file_editor_goes_with_project_member_row after delete on project_member
  for each row execute function file_editor_goes_with_its_person();

/*
 * And with their place on its readers: taken off a document of chosen
 * people, somebody no longer sees it, so no longer edits it. Only while
 * the document is chosen — a document published to the project, whose
 * readers' rows are let go with it, keeps its editors.
 */
create function file_editor_goes_with_its_reader() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_file uuid;
begin
  for v_file in
    delete from file_editor e using file f
    where e.workspace_id = old.workspace_id and e.file_id = old.file_id and e.actor_id = old.actor_id
      and f.id = old.file_id and f.audience = 'chosen'
    returning e.file_id
  loop
    perform file_editor_said_gone(v_file);
  end loop;
  return null;
end $$;
revoke all on function file_editor_goes_with_its_reader() from public;
create trigger file_editor_goes_with_its_reader after delete on file_reader
  for each row execute function file_editor_goes_with_its_reader();

/* ------------------------------------------------- an agent's memory */

/*
 * Marked for agents, an agent's memory stops being its memory, as it does
 * when it is narrowed, moved or trashed (migration 421): it is the
 * project's instructions now, which its agent edits only if picked by name,
 * and the next `remember` starts
 * a new one.
 */
drop trigger agent_memory_forgotten on file;
create trigger agent_memory_forgotten
  after update of deleted_at, audience, project_id, for_agents on file
  for each row
  when (new.deleted_at is not null
        or new.audience is distinct from 'project'
        or new.project_id is distinct from old.project_id
        or new.for_agents)
  execute function agent_memory_forgotten();
