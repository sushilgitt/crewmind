/*
 * Seen by, on an announcement and a document,
 *
 * One mark per person per thing, the first time they were shown it: the
 * screen's press (`POST …/seen`), never a read. A table each, as the
 * reminders are (migration 334), so each keeps a foreign key that goes
 * with its row — an announcement or a document cleared out for good takes
 * its marks — and a primary key the mark can conflict on. Not a fifth
 * entity: no address, no body, nothing to open.
 *
 * Read by whoever may read the thing: the `exists` in the read policy asks
 * the post or the file under its own policy (`o_read`), so a draft, or a
 * document kept to chosen people, shows its marks to nobody it is kept
 * from. Written only by the person themselves, only on a published
 * announcement or a published written document of a project they can
 * read, never as an agent and never through a tool — the floor under
 * `post.seen` and `file.seen` in `can()`.
 */

create table post_seen (
  workspace_id uuid not null references workspace(id),
  post_id uuid not null references post(id) on delete cascade,
  actor_id uuid not null references actor(id),
  seen_at timestamptz not null default now(),
  primary key (workspace_id, post_id, actor_id)
);
/* An account's clear-out finds its rows by the person. */
create index post_seen_by_actor on post_seen (workspace_id, actor_id);

create table file_seen (
  workspace_id uuid not null references workspace(id),
  file_id uuid not null references file(id) on delete cascade,
  actor_id uuid not null references actor(id),
  seen_at timestamptz not null default now(),
  primary key (workspace_id, file_id, actor_id)
);
create index file_seen_by_actor on file_seen (workspace_id, actor_id);

alter table post_seen enable row level security;
create policy ps_read on post_seen for select
  using (is_member(workspace_id)
         and exists (select 1 from post p where p.id = post_id
                       and p.workspace_id = post_seen.workspace_id
                       and p.deleted_at is null and p.audience = 'project'));
create policy ps_write on post_seen for insert
  with check (actor_id = current_actor() and is_member(workspace_id)
              and not via_tool()
              and not acts_as_agent()
              and exists (select 1 from post p where p.id = post_id
                            and p.workspace_id = post_seen.workspace_id
                            and p.deleted_at is null and p.audience = 'project'));
/* Nobody changes a mark or takes one away: the first view is the first
   view. The rows go with their post, or with the workspace. */
grant select, insert on post_seen to tracker_app;

alter table file_seen enable row level security;
create policy fs_read on file_seen for select
  using (is_member(workspace_id)
         and exists (select 1 from file f where f.id = file_id
                       and f.workspace_id = file_seen.workspace_id
                       and f.deleted_at is null and f.audience <> 'author'));
/* A written document of a project: no bytes, no address, a body. */
create policy fs_write on file_seen for insert
  with check (actor_id = current_actor() and is_member(workspace_id)
              and not via_tool()
              and not acts_as_agent()
              and exists (select 1 from file f where f.id = file_id
                            and f.workspace_id = file_seen.workspace_id
                            and f.deleted_at is null and f.audience <> 'author'
                            and f.project_id is not null and f.conversation_id is null
                            and f.storage_key is null and f.url is null and f.body is not null));
grant select, insert on file_seen to tracker_app;
