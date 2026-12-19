/*
 * Remind me, on a message and an announcement.
 *
 * The task's reminder, twice more: one moment, chosen by one person, on
 * one message or one announcement, theirs alone. A table each rather than
 * one with a column per kind, so each keeps a foreign key that goes with
 * its row — a message or an announcement cleared out for good takes its
 * reminders with it — and a primary key the setting can conflict on. Not
 * a fifth entity: no address, no body, nothing to open.
 *
 * Whether the thing may be read is the thing's own policies, asked in the
 * `exists` of every write: a message in a room you are not in, or an
 * announcement still somebody's draft, is not there to be reminded of.
 * The worker asks again when the moment comes, as the person.
 */

create table message_reminder (
  workspace_id uuid not null references workspace(id),
  message_id uuid not null references message(id) on delete cascade,
  actor_id uuid not null references actor(id),
  at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (message_id, actor_id)
);
create index message_reminder_due on message_reminder (at);
create index message_reminder_by_actor on message_reminder (actor_id);
create trigger touch before update on message_reminder
  for each row execute function touch_updated_at();

create table post_reminder (
  workspace_id uuid not null references workspace(id),
  post_id uuid not null references post(id) on delete cascade,
  actor_id uuid not null references actor(id),
  at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (post_id, actor_id)
);
create index post_reminder_due on post_reminder (at);
create index post_reminder_by_actor on post_reminder (actor_id);
create trigger touch before update on post_reminder
  for each row execute function touch_updated_at();

alter table message_reminder enable row level security;
create policy mr_own on message_reminder for select
  using (actor_id = current_actor() and is_member(workspace_id));
create policy mr_write on message_reminder for insert
  with check (actor_id = current_actor() and is_member(workspace_id)
              and exists (select 1 from message m where m.id = message_id
                            and m.workspace_id = message_reminder.workspace_id and m.deleted_at is null));
create policy mr_update on message_reminder for update
  using (actor_id = current_actor() and is_member(workspace_id))
  with check (actor_id = current_actor() and is_member(workspace_id)
              and exists (select 1 from message m where m.id = message_id
                            and m.workspace_id = message_reminder.workspace_id and m.deleted_at is null));
create policy mr_delete on message_reminder for delete
  using (actor_id = current_actor() and is_member(workspace_id));
grant select, insert, update, delete on message_reminder to tracker_app;

alter table post_reminder enable row level security;
create policy pr_own on post_reminder for select
  using (actor_id = current_actor() and is_member(workspace_id));
/* A published announcement only: a draft is its author's, in their drafts. */
create policy pr_write on post_reminder for insert
  with check (actor_id = current_actor() and is_member(workspace_id)
              and exists (select 1 from post p where p.id = post_id
                            and p.workspace_id = post_reminder.workspace_id
                            and p.deleted_at is null and p.audience = 'project'));
create policy pr_update on post_reminder for update
  using (actor_id = current_actor() and is_member(workspace_id))
  with check (actor_id = current_actor() and is_member(workspace_id)
              and exists (select 1 from post p where p.id = post_id
                            and p.workspace_id = post_reminder.workspace_id
                            and p.deleted_at is null and p.audience = 'project'));
create policy pr_delete on post_reminder for delete
  using (actor_id = current_actor() and is_member(workspace_id));
grant select, insert, update, delete on post_reminder to tracker_app;

/*
 * The message and announcement reminders whose moment has come, claimed by
 * removing them, as `claim_task_reminders` claims a task's — two workers
 * running it at once each skip what the other holds. Whether each is
 * still worth sending is asked after, as the person (`remindChosen`).
 */
create function claim_item_reminders(p_limit int) returns table (
  workspace_id uuid, actor_id uuid, object_type text, object_id uuid, at timestamptz
)
language sql volatile security definer set search_path = public, pg_temp as $$
  with due_m as (
    select r.message_id, r.actor_id from message_reminder r
    where r.at <= now()
    order by r.at
    limit p_limit
    for update skip locked
  ), gone_m as (
    delete from message_reminder r using due_m
    where r.message_id = due_m.message_id and r.actor_id = due_m.actor_id
    returning r.workspace_id, r.actor_id, 'message'::text as object_type, r.message_id as object_id, r.at
  ), due_p as (
    select r.post_id, r.actor_id from post_reminder r
    where r.at <= now()
    order by r.at
    limit p_limit
    for update skip locked
  ), gone_p as (
    delete from post_reminder r using due_p
    where r.post_id = due_p.post_id and r.actor_id = due_p.actor_id
    returning r.workspace_id, r.actor_id, 'post'::text as object_type, r.post_id as object_id, r.at
  )
  select * from gone_m
  union all
  select * from gone_p
$$;
revoke execute on function claim_item_reminders(int) from public, tracker_app;
grant execute on function claim_item_reminders(int) to tracker_worker;

/* Leaving a workspace takes these too, as it takes a task's (migration 204).
   `pg_temp` last on the path, as every definer's is since migration 298. */
create or replace function membership_ended_drops_reminders() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from task_reminder where workspace_id = new.workspace_id and actor_id = new.actor_id;
  delete from message_reminder where workspace_id = new.workspace_id and actor_id = new.actor_id;
  delete from post_reminder where workspace_id = new.workspace_id and actor_id = new.actor_id;
  return new;
end $$;
revoke execute on function membership_ended_drops_reminders() from public;
