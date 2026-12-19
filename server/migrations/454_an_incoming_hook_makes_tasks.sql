/*
 * An incoming webhook that makes tasks.
 *
 * A room's hook gets a second mode: instead of a message in its room, a
 * task in one list of the room's project, read from what Sentry, Vercel,
 * GitHub Actions or any JSON sends. The same error makes one task: a row
 * per task a hook made names the hook, the fingerprint and how often it
 * was seen since — and says, to whoever reads the task, that it is a
 * report from an outside tool. A delivery seen again inside three days is
 * taken once.
 *
 * Adds columns, tables, functions and two triggers; changes no row's
 * values: every hook there is stays a room hook (`source` 'slack', no
 * list).
 *
 * Locks: ACCESS EXCLUSIVE on `room_hook` for the `alter table`, and it is
 * rewritten — the stored generated column `signed` is computed for every
 * row, and the new check constraint scans them. A room has twenty hooks at
 * most and the table is small, so the lock is held for a moment.
 */

/*
 * The mode is the source: 'slack' posts in the room, as every hook did;
 * the others make tasks in `list_id`. `signing_enc` is the secret the tool
 * signs with (Sentry's client secret, Vercel's webhook secret, Other's, or
 * the one we made for GitHub), sealed (`auth/seal.ts`, kind 'hook') and
 * never selectable by the application role; `signed` says whether it is in.
 */
alter table room_hook
  /* Cascade: a list is removed for good only with its project's purge,
     which takes the room and its hooks too (`purge.test.ts`). */
  add column list_id uuid references task_list(id) on delete cascade,
  add column source text not null default 'slack'
    check (source in ('slack', 'sentry', 'vercel', 'github', 'generic')),
  add column signing_enc text,
  add column signed boolean generated always as (signing_enc is not null) stored,
  add constraint room_hook_mode_is_its_source check ((source = 'slack') = (list_id is null));
comment on column room_hook.list_id is
  'A task hook''s list, in the room''s project; null for a hook that posts in its room.';
comment on column room_hook.signing_enc is
  'The secret its tool signs with, sealed (kind hook). Read only through room_hook_take_task.';
grant select (list_id, source, signed) on room_hook to tracker_app;
create index room_hook_by_list on room_hook (list_id) where list_id is not null;

/* A hook removed keeps no secret: the signing secret goes with it, by
   whatever path it is removed (the room's settings, its maker leaving). */
create function room_hook_forgets_its_secret() returns trigger
language plpgsql as $$
begin
  new.signing_enc := null;
  return new;
end $$;
create trigger room_hook_forgets_its_secret
  before update of deleted_at on room_hook
  for each row when (new.deleted_at is not null and new.signing_enc is not null)
  execute function room_hook_forgets_its_secret();

/*
 * Whether somebody may make tasks on a project — `task.create` in `can()`,
 * said again for a request with nobody signed in: the owner, or a member
 * on the project holding `task.create` or `manage` there. Keep the two
 * together.
 */
create function may_make_tasks(p_actor uuid, p_workspace uuid, p_project uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from membership m
    where m.workspace_id = p_workspace and m.actor_id = p_actor
      and m.joined_at is not null and m.deleted_at is null
      and (m.role = 'owner'
           or (m.role = 'member'
               and exists (select 1 from project_member pm
                           where pm.project_id = p_project and pm.actor_id = p_actor
                             and pm.deleted_at is null
                             and pm.rights && array['task.create', 'manage']::text[]))))
$$;
revoke execute on function may_make_tasks(uuid, uuid, uuid) from public;

/*
 * A new hook, of either mode: 217's, with the list, the source and the
 * sealed signing secret. A task hook only in a project's channel, its list
 * one of that project's that stands and does not finish work. Who may is
 * `can()`'s to say (`hook.manage`, and `task.create` for a task hook) and
 * the handler asks it first. Answers `made`, `full`, `list` or `no`.
 */
create function room_hook_make(p_id uuid, p_room uuid, p_name text, p_hash text,
                               p_list uuid, p_source text, p_signing text) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_project uuid;
begin
  if current_actor() is null or current_workspace() is null then
    return 'no';
  end if;
  if not can_see_conversation(p_room) then
    return 'no';
  end if;
  select c.project_id into v_project from conversation c
  where c.id = p_room and c.workspace_id = current_workspace()
    and c.deleted_at is null and c.channel for update;
  if not found then
    return 'no';
  end if;
  if p_list is not null then
    if v_project is null or not exists (
      select 1 from task_list l
      where l.id = p_list and l.project_id = v_project and l.deleted_at is null and not l.finishes) then
      return 'list';
    end if;
    if not may_make_tasks(current_actor(), current_workspace(), v_project) then
      return 'no';
    end if;
  end if;
  if (select count(*) from room_hook h where h.conversation_id = p_room and h.deleted_at is null) >= 20 then
    return 'full';
  end if;
  insert into room_hook (id, workspace_id, conversation_id, name, secret_hash, created_by, list_id, source, signing_enc)
  values (p_id, current_workspace(), p_room, p_name, p_hash, current_actor(), p_list,
          coalesce(p_source, 'slack'), p_signing);
  return 'made';
end $$;
revoke execute on function room_hook_make(uuid, uuid, text, text, uuid, text, text) from public;
grant execute on function room_hook_make(uuid, uuid, text, text, uuid, text, text) to tracker_app;
/* 217's, which nothing calls now. */
drop function if exists room_hook_make(uuid, uuid, text, text);

/*
 * The signing secret of a task hook — pasted from Sentry, Vercel or for
 * Other, or made by us for GitHub on a new URL. Sealed by the server; the
 * column stays unreadable to the application role. Only by somebody who
 * may manage the room's hooks and make tasks on its project, as `can()`
 * says first, and they answer for the hook from now on, as a new URL
 * makes them (`room_hook_turn`): the tasks it makes are made as them.
 */
create function room_hook_sign(p_id uuid, p_sealed text) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  n int;
begin
  if current_actor() is null or p_sealed is null or length(p_sealed) > 1000 then
    return false;
  end if;
  update room_hook h set signing_enc = p_sealed, created_by = current_actor()
  from conversation c
  where h.id = p_id and h.deleted_at is null and h.source <> 'slack'
    and h.workspace_id = current_workspace()
    and c.id = h.conversation_id and c.deleted_at is null and c.project_id is not null
    and can_see_conversation(h.conversation_id)
    and may_manage_hooks(current_actor(), current_workspace(), c.project_id)
    and may_make_tasks(current_actor(), current_workspace(), c.project_id);
  get diagnostics n = row_count;
  return n = 1;
end $$;
revoke execute on function room_hook_sign(uuid, text) from public;
grant execute on function room_hook_sign(uuid, text) to tracker_app;

/* A room hook's post takes only a room hook (317's, and `list_id is null`). */
create or replace function room_hook_take(p_id uuid, p_hash text)
returns table (workspace_id uuid, conversation_id uuid, created_by uuid, name text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
    select h.workspace_id, h.conversation_id, h.created_by, h.name
    from room_hook h
    join conversation c on c.id = h.conversation_id
    where h.id = p_id and h.secret_hash = p_hash and h.deleted_at is null and h.stopped_at is null
      and h.list_id is null
      and c.deleted_at is null and c.channel
      and may_manage_hooks(h.created_by, h.workspace_id, c.project_id);
end $$;

/*
 * A task hook's post, with nobody signed in: the hook, when the hash is its
 * own, it is a task hook neither removed nor stopped, its room stands and
 * is a project's channel, and whoever answers for it may still manage the
 * room's hooks and make tasks on the project. Nothing otherwise — an
 * unknown id and a wrong secret are the same answer. `list_ok` says
 * whether its list still stands in that project and finishes nothing; the
 * sealed signing secret comes back for the server to check the tool's
 * signature with. The task is then written as the maker, under their own
 * policies.
 */
create function room_hook_take_task(p_id uuid, p_hash text)
returns table (workspace_id uuid, conversation_id uuid, project_id uuid, list_id uuid, list_ok boolean,
               created_by uuid, name text, source text, signing_enc text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
    select h.workspace_id, h.conversation_id, c.project_id, h.list_id,
           exists (select 1 from task_list l
                   where l.id = h.list_id and l.project_id = c.project_id
                     and l.deleted_at is null and not l.finishes),
           h.created_by, h.name, h.source, h.signing_enc
    from room_hook h
    join conversation c on c.id = h.conversation_id
    where h.id = p_id and h.secret_hash = p_hash and h.deleted_at is null and h.stopped_at is null
      and h.list_id is not null
      and c.deleted_at is null and c.channel and c.project_id is not null
      and may_manage_hooks(h.created_by, h.workspace_id, c.project_id)
      and may_make_tasks(h.created_by, h.workspace_id, c.project_id);
end $$;
revoke execute on function room_hook_take_task(uuid, text) from public;
grant execute on function room_hook_take_task(uuid, text) to tracker_app;

/*
 * The tasks a hook made
 * and "Where a task came from". One row per task: the
 * hook, the fingerprint (the SHA-256 of the source and its key), the
 * hook's name and source as they were, the comment it keeps up to date on
 * repeats, how many times it was seen and when last. The open task of a
 * hook and fingerprint is found under a lock on the two
 * (`pg_advisory_xact_lock`), so two arrivals at once make one.
 *
 * Read by whoever can see the task — it is what says the task is a report
 * from an outside tool — and written only by the hook's own post, as the
 * person who answers for the hook. Goes with the task and the workspace;
 * a hook purged leaves it, with its name and source as they were, so the
 * task still says where it came from (the second review of).
 */
create table hook_task (
  workspace_id uuid not null references workspace(id) on delete cascade,
  task_id uuid not null references task(id) on delete cascade,
  hook_id uuid references room_hook(id) on delete set null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  name text not null check (length(name) between 1 and 200),
  source text not null check (source in ('sentry', 'vercel', 'github', 'generic')),
  comment_id uuid references comment(id) on delete set null,
  seen int not null default 1 check (seen >= 1),
  made_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  primary key (workspace_id, task_id)
);
create index hook_task_by_error on hook_task (workspace_id, hook_id, fingerprint, made_at desc);

alter table hook_task enable row level security;
create policy ht_read on hook_task for select to tracker_app
  using (workspace_id = current_workspace()
         and exists (select 1 from task t where t.id = task_id));
create policy ht_write on hook_task for insert to tracker_app
  with check (workspace_id = current_workspace()
              and exists (select 1 from room_hook h where h.id = hook_id and h.created_by = current_actor()));
create policy ht_count on hook_task for update to tracker_app
  using (workspace_id = current_workspace()
         and exists (select 1 from room_hook h where h.id = hook_id and h.created_by = current_actor()))
  with check (workspace_id = current_workspace()
              and exists (select 1 from room_hook h where h.id = hook_id and h.created_by = current_actor()));
grant select, insert, update on hook_task to tracker_app;

/*
 * The same delivery twice. Each delivery's
 * own identity inside the signed body (Sentry's event, Vercel's id,
 * GitHub's run and attempt), as a SHA-256, kept three days per hook: a
 * delivery seen again inside them is a replay or the tool's own retry,
 * and is taken once. Read and written only through `hook_delivery_new`,
 * and cleared by the worker (`hook_deliveries_clear`).
 *
 * Neither Sentry, Vercel nor GitHub signs a time, so a signed delivery
 * somebody captured is taken again once its three days are past: a
 * residual risk accepted in `hook-tasks.md`, "Security review".
 */
create table hook_delivery (
  workspace_id uuid not null references workspace(id) on delete cascade,
  hook_id uuid not null references room_hook(id) on delete cascade,
  delivery text not null check (delivery ~ '^[0-9a-f]{64}$'),
  seen_at timestamptz not null default now(),
  primary key (workspace_id, hook_id, delivery)
);
create index hook_delivery_by_age on hook_delivery (seen_at);
alter table hook_delivery enable row level security;

/*
 * Whether this delivery is new to the hook, kept if it is: as the person
 * who answers for the hook, inside the transaction that makes its task, so
 * a delivery whose task was not made is not kept. A row past three days
 * the worker has not cleared yet is new again, and starts its three days
 * over; nothing is deleted here, on the delivery's way in.
 */
create function hook_delivery_new(p_hook uuid, p_delivery text) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  n int;
begin
  if current_actor() is null or current_workspace() is null or p_delivery !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  if not exists (select 1 from room_hook h
                 where h.id = p_hook and h.workspace_id = current_workspace()
                   and h.created_by = current_actor() and h.deleted_at is null) then
    return false;
  end if;
  insert into hook_delivery as d (workspace_id, hook_id, delivery)
  values (current_workspace(), p_hook, p_delivery)
  on conflict (workspace_id, hook_id, delivery) do update set seen_at = now()
    where d.seen_at < now() - interval '3 days';
  get diagnostics n = row_count;
  return n = 1;
end $$;
revoke execute on function hook_delivery_new(uuid, text) from public;
grant execute on function hook_delivery_new(uuid, text) to tracker_app;

/* The worker's clear-out: deliveries past their three days, and every one
   of a removed hook, which takes nothing more. */
create function hook_deliveries_clear() returns int
language sql volatile security definer set search_path = public, pg_temp as $$
  with gone as (
    delete from hook_delivery d
    where d.seen_at < now() - interval '3 days'
       or exists (select 1 from room_hook h
                  where h.workspace_id = d.workspace_id and h.id = d.hook_id and h.deleted_at is not null)
    returning 1)
  select count(*)::int from gone
$$;
revoke all on function hook_deliveries_clear() from public;
grant execute on function hook_deliveries_clear() to tracker_worker;

/*
 * Where a task came from, with every wake for it.
 * A task a hook made carries `from_hook` — the
 * hook's name, its source and who answers for it — in the event an agent's
 * webhook or routine is sent, beside 391's brief, so its prompt says the
 * task is a report from an outside tool and not that person's request.
 */
create function agent_delivery_from_hook() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  said_object uuid;
  said_hook jsonb;
begin
  if new.payload->>'object_type' is distinct from 'task' then
    return new;
  end if;
  begin
    said_object := (new.payload->>'object_id')::uuid;
  exception when others then
    return new;
  end;
  select jsonb_build_object('name', h.name, 'source', h.source, 'for_name', a.name) into said_hook
  from hook_task h join task t on t.id = h.task_id join actor a on a.id = t.author_id
  where h.workspace_id = new.workspace_id and h.task_id = said_object;
  if said_hook is not null then
    new.payload := new.payload || jsonb_build_object('from_hook', said_hook);
  end if;
  return new;
end $$;
revoke all on function agent_delivery_from_hook() from public;

create trigger agent_delivery_from_hook
  before insert on webhook_delivery
  for each row when (new.event in ('agent.assigned', 'agent.mentioned'))
  execute function agent_delivery_from_hook();
