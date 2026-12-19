/*
 * Scheduled messages.
 *
 * A message written now that goes out at a moment its author chose. Until
 * then it is its author's alone: a room's messages are read by everybody
 * in the room, so it waits in a table of its own, read by one person. Not
 * a fifth entity — it becomes a message, through the same send, and this
 * row is gone.
 *
 * Whether the room may be written in is the room's own question, asked in
 * every write (`can_see_conversation`, as `msg_write` asks it) and asked
 * again by the worker, as the author, when the moment comes. A row that
 * could not be sent says why (`unsent`) and keeps its words; it may be read
 * and deleted, and put back to waiting only where the room is theirs again.
 */

alter type notify_reason add value if not exists 'unsent';

create table scheduled_message (
  id uuid primary key,
  workspace_id uuid not null references workspace(id),
  conversation_id uuid not null references conversation(id) on delete cascade,
  /* The author. `actor_id`, as every table of one person's own is named,
     so leaving and the clear-outs find it by its column. */
  actor_id uuid not null references actor(id),
  /* A reply, in this thread; gone with the message it answers. */
  parent_id uuid references message(id) on delete cascade,
  also_in_room boolean not null default false,
  body jsonb not null,
  send_at timestamptz not null,
  /* The worker's: how many times it was claimed, and when last — a row
     claimed and not sent within a minute is claimed again. */
  attempts int not null default 0,
  claimed_at timestamptz,
  /* Why it was not sent: the room is not theirs to write in, the message
     it answers is gone, or it failed five times. Null while it waits. */
  unsent text check (unsent in ('room', 'thread', 'error')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index scheduled_message_due on scheduled_message (send_at) where unsent is null;
create index scheduled_message_by_actor on scheduled_message (actor_id, workspace_id, send_at, id);
create index scheduled_message_by_room on scheduled_message (conversation_id);
create index scheduled_message_by_parent on scheduled_message (parent_id) where parent_id is not null;
create trigger touch before update on scheduled_message
  for each row execute function touch_updated_at();

alter table scheduled_message enable row level security;
create policy sm_own on scheduled_message for select
  using (actor_id = current_actor() and is_member(workspace_id));
create policy sm_write on scheduled_message for insert
  with check (actor_id = current_actor() and is_member(workspace_id) and unsent is null
              and exists (select 1 from conversation c where c.id = conversation_id
                            and c.workspace_id = scheduled_message.workspace_id and c.deleted_at is null)
              and can_see_conversation(conversation_id)
              /* Named in full: inside the subquery a bare `parent_id` is
                 the message's own, and every reply was refused. */
              and (scheduled_message.parent_id is null or exists (
                select 1 from message m where m.id = scheduled_message.parent_id
                  and m.conversation_id = scheduled_message.conversation_id
                  and m.parent_id is null and m.deleted_at is null)));
/* Moved, edited, or marked not sent. Waiting again only where the room is
   theirs to write in; marking it not sent needs nothing of the room, which
   is why it is being marked. The room and the thread never change. */
create policy sm_update on scheduled_message for update
  using (actor_id = current_actor() and is_member(workspace_id))
  with check (actor_id = current_actor() and is_member(workspace_id)
              and (unsent is not null or can_see_conversation(conversation_id)));
create policy sm_delete on scheduled_message for delete
  using (actor_id = current_actor() and is_member(workspace_id));
grant select, insert, update, delete on scheduled_message to tracker_app;

/* The room and the thread are fixed once written: an edit is the words and
   the moment, never where it goes. */
create function scheduled_message_stays() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.conversation_id <> old.conversation_id or new.parent_id is distinct from old.parent_id
     or new.actor_id <> old.actor_id or new.workspace_id <> old.workspace_id then
    raise exception 'a scheduled message stays where it was written' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger scheduled_message_stays before update on scheduled_message
  for each row execute function scheduled_message_stays();

/*
 * The scheduled messages whose moment has come, claimed: marked as taken,
 * and not given out again for a minute, so two workers running it at once
 * each skip what the other holds. Sending is done after, as the author, in
 * a transaction that locks the row, writes the message and deletes the row
 * — a worker that dies between leaves it to be claimed again. Nobody who
 * has left the workspace is claimed: leaving takes their rows (below).
 */
create function claim_scheduled_messages(p_limit int) returns table (
  id uuid, workspace_id uuid, actor_id uuid, attempts int
)
language sql volatile security definer set search_path = public, pg_temp as $$
  with due as (
    select s.id from scheduled_message s
    where s.send_at <= now() and s.unsent is null
      and (s.claimed_at is null or s.claimed_at < now() - interval '1 minute')
    order by s.send_at
    limit p_limit
    for update skip locked
  )
  update scheduled_message s set claimed_at = now(), attempts = s.attempts + 1
  from due where s.id = due.id
  returning s.id, s.workspace_id, s.actor_id, s.attempts
$$;
revoke execute on function claim_scheduled_messages(int) from public, tracker_app;
grant execute on function claim_scheduled_messages(int) to tracker_worker;

/* Leaving a workspace takes these too, as it takes reminders (334). */
create or replace function membership_ended_drops_reminders() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from task_reminder where workspace_id = new.workspace_id and actor_id = new.actor_id;
  delete from message_reminder where workspace_id = new.workspace_id and actor_id = new.actor_id;
  delete from post_reminder where workspace_id = new.workspace_id and actor_id = new.actor_id;
  delete from scheduled_message where workspace_id = new.workspace_id and actor_id = new.actor_id;
  return new;
end $$;
revoke execute on function membership_ended_drops_reminders() from public;
