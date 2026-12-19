/*
 * An emoji on a comment.
 *
 * The chat's reaction and not a second kind of one: the same table, one row
 * per person per emoji, no `deleted_at`, nobody told. A row is on a message
 * or on a comment, never both and never neither. Still not an entity:
 * nothing is filed under a reaction, and it goes with the comment it is on
 * when the clear-out finally deletes it.
 *
 * Nothing already here is rewritten: the column is added empty, and the
 * message's rows keep their index and their policies as they were. The new
 * policies sit beside the old ones, and Postgres lets a row through when any
 * of them does — a message's row by the message's, a comment's by the
 * comment's.
 */
alter table message_reaction alter column message_id drop not null;
alter table message_reaction add column comment_id uuid references comment(id) on delete cascade;
alter table message_reaction add constraint message_reaction_on_one
  check ((message_id is null) <> (comment_id is null));

create unique index message_reaction_once_on_comment on message_reaction (comment_id, actor_id, emoji)
  where comment_id is not null;

/* Visible exactly when the comment is: `cmt_read` decides, inside this
   subquery, as it decides reading the comment — its project, and for a
   file the file's own policies (migration 238). */
create policy mr_read_comment on message_reaction for select to tracker_app
  using (
    comment_id is not null
    and (current_workspace() is null or workspace_id = current_workspace())
    and exists (select 1 from comment c
                where c.id = message_reaction.comment_id and c.deleted_at is null)
  );
/* Your own, on a comment you can read. Taking it back is `mr_delete`'s, which
   already asks only that it is yours. */
create policy mr_write_comment on message_reaction for insert to tracker_app
  with check (
    comment_id is not null
    and actor_id = current_actor()
    and (current_workspace() is null or workspace_id = current_workspace())
    and exists (select 1 from comment c
                where c.id = message_reaction.comment_id and c.deleted_at is null)
  );
