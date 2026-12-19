/*
 * How far each person has read a room, for Seen by on a message.
 *
 * `last_read_at` is the unread count's, and it is also set without anybody
 * reading: muting a room, hiding it or leaving an open channel makes a row
 * with the moment its person joined the project, so nothing older counts
 * as new to them. Read as "seen", that row says they saw everything said
 * before it. And "Mark unread from here" will move it backwards,
 * while a message somebody read stays read.
 *
 * So a mark of its own, set by `mark_read` and by nothing else, which only
 * rises. Added without a default and given one after, so the rows there
 * already stay null — `last_read_at` stands in for them, the best that was
 * known — and no row is rewritten; a row made from now on by anything but a
 * read starts at minus infinity, having seen nothing.
 */
alter table conversation_member add column seen_up_to timestamptz;
alter table conversation_member alter column seen_up_to set default '-infinity';

create or replace function mark_read(p_conversation uuid, p_actor uuid, p_workspace uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  at timestamptz;
  home uuid;
begin
  if p_actor is distinct from current_actor() or not can_see_conversation(p_conversation) then
    return;
  end if;
  select workspace_id into home from conversation where id = p_conversation;
  select greatest(now(), max(m.created_at)) into at
  from message m
  where m.conversation_id = p_conversation and m.deleted_at is null;

  insert into conversation_member (id, workspace_id, conversation_id, actor_id, last_read_at, seen_up_to)
  values (gen_random_uuid(), home, p_conversation, p_actor, coalesce(at, now()), coalesce(at, now()))
  on conflict (conversation_id, actor_id) where deleted_at is null
  do update set last_read_at = greatest(conversation_member.last_read_at, excluded.last_read_at),
                /* `greatest` passes over a null: a row from before this
                   column takes the read's moment, which is never earlier
                   than its `last_read_at`. */
                seen_up_to = greatest(conversation_member.seen_up_to, excluded.seen_up_to),
                updated_at = now();
end $$;
