/*
 * A sign-in on a new device is told to the person's other devices, `docs/specs/new-sign-in.md`.
 *
 * - `known_device`: a browser's own secret (`x-device-key`), by its hash,
 *   that a sign-in or a live session of this person presented before, with
 *   the browser's id beside it. A sign-in that presents one of these, from
 *   the same browser, is not new. Nothing the client says makes a browser
 *   known: only the hash of a secret the server was handed with the
 *   password, or by a session that already holds it.
 * - `sign_in_notice`: one row a sign-in that was new — the session it made,
 *   the browser it came from, the key it proved, whether it reached
 *   anybody and when it was mailed. The caps count these.
 * - `sign_in_push`: the devices a new sign-in's note is pushed to, copied
 *   when the note is written — a phone's row goes with its last session
 *   (139), so signing everybody else out at once would take them away
 *   before the worker comes. Kept a day at most.
 * - On `refresh_session`, what a session proved and descends from, written
 *   only here, never from what a request says: `key_hash`, the secret its
 *   sign-in showed; `sign_in`, the sign-in it descends from; and
 *   `signed_in_at`, when that was. A refresh and a session made from
 *   another (a workspace entered, an invitation taken) carry them on.
 * - `notification.sign_in`: on a `signed_in` note, the sign-in it tells
 *   about.
 * - `notify_reason` gains `signed_in`. Added here and not used as a literal
 *   anywhere in this file: a value added in a transaction cannot be used in
 *   it, so the bodies below compare the reason as text.
 *
 * What is "this browser" is decided by what a session proved — its key,
 * its line, its sign-in — and never by `x-device` alone, which anybody who
 * has seen it can say: hiding a note from the sign-in it is about, who is
 * told, what is a line in the device list, and what ending one forgets.
 *
 * Every new table is read and written only through the definer functions
 * below: row-level security on, no policies, nothing granted.
 *
 * Rows: none rewritten. Locks: `notification` and `refresh_session` take
 * ACCESS EXCLUSIVE for the moment new columns take to write into the
 * catalogue (`signed_in_at`'s default is evaluated once, not per row); the
 * rest is new or a function replaced.
 */

alter type notify_reason add value if not exists 'signed_in';

alter table notification add column if not exists sign_in uuid;
comment on column notification.sign_in is
  'On a signed_in note, the session (and line) of the sign-in it tells about. Null on every other note. docs/specs/new-sign-in.md.';

alter table refresh_session add column if not exists key_hash text;
alter table refresh_session add column if not exists sign_in uuid;
/* Every session from before this is older than every sign-in after it. */
alter table refresh_session add column if not exists signed_in_at timestamptz not null default now();
comment on column refresh_session.key_hash is
  'The hash of the browser secret (x-device-key) this session proved: shown with its sign-in, or by a refresh of a session that had none. Carried by a refresh and by a session made from it. docs/specs/new-sign-in.md.';
comment on column refresh_session.sign_in is
  'The sign-in this session descends from (its id), carried by a refresh and by a session made from it. Null before 476. docs/specs/new-sign-in.md.';
comment on column refresh_session.signed_in_at is
  'When the sign-in this session descends from happened; the time of 476 for every session older than it. docs/specs/new-sign-in.md.';

create table if not exists known_device (
  actor_id uuid not null references actor (id) on delete cascade,
  key_hash text not null,
  device text not null,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  primary key (actor_id, key_hash)
);
alter table known_device enable row level security;
revoke all on known_device from public, tracker_app, tracker_auth, tracker_worker;

create table if not exists sign_in_notice (
  id uuid primary key,
  actor_id uuid not null references actor (id) on delete cascade,
  device text,
  at timestamptz not null default now(),
  told boolean not null,
  emailed_at timestamptz
);
alter table sign_in_notice add column if not exists key_hash text;
alter table sign_in_notice add column if not exists known_keys text[] not null default '{}';
create index if not exists sign_in_notice_by_actor on sign_in_notice (actor_id, at desc);
alter table sign_in_notice enable row level security;
revoke all on sign_in_notice from public, tracker_app, tracker_auth, tracker_worker;
comment on column sign_in_notice.told is
  'Notes were written for it somewhere: the sign-ins the hourly cap counts. docs/specs/new-sign-in.md.';
comment on column sign_in_notice.known_keys is
  'The browser keys this person had known when the sign-in was told: a session that proved one of them may mark its note read whenever it signed in. docs/specs/new-sign-in.md.';

create table if not exists sign_in_push (
  note_id uuid not null references notification (id) on delete cascade,
  subscription_id uuid not null,
  kind text not null,
  endpoint text not null,
  p256dh text,
  auth text,
  kept_at timestamptz not null default now(),
  primary key (note_id, subscription_id)
);
alter table sign_in_push enable row level security;
revoke all on sign_in_push from public, tracker_app, tracker_auth, tracker_worker;

/*
 * The line a session is drawn in, in Account's list and when it is ended:
 * its browser's id, and what it proved. Two sessions that say the same id
 * but proved different keys are two lines; so are a keyless one that was
 * told as a new sign-in and the keyless ones beside it. A session with no
 * id is its own line. Called only from the definers below.
 */
create or replace function session_line(s refresh_session) returns text
language sql stable set search_path = public, pg_temp as $$
  select coalesce(s.device, s.id::text) || '|' || coalesce(
    'k:' || s.key_hash,
    case when s.sign_in is not null and exists (select 1 from sign_in_notice x where x.id = s.sign_in)
         then 'n:' || s.sign_in::text else '' end)
$$;
revoke execute on function session_line(refresh_session) from public;

/*
 * A session just written, carrying on what the one it came from proved:
 * the refresh it was traded for, or the session it was made from (a
 * workspace entered, an invitation taken, a Join). Only a session of the
 * same person, written in this very transaction and carrying nothing yet —
 * not by its `created_at`, which is backdated to when the credential was
 * checked (`Meta.since`) and so can be minutes old on a slow request.
 */
create or replace function auth_session_carry(p_session uuid, p_from uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update refresh_session n
  set key_hash = f.key_hash, sign_in = f.sign_in, signed_in_at = f.signed_in_at
  from refresh_session f
  where n.id = p_session and f.id = p_from and f.actor_id = n.actor_id
    and n.xmin = pg_current_xact_id()::xid and n.sign_in is null and n.key_hash is null
$$;

/*
 * A browser a session already holds, kept as known without a word: a
 * refresh presenting the key. The session's refresh token is the proof, so
 * this is no way in for anybody who is not already signed in on it. A
 * session that proved no key takes this one as its own; one that proved
 * another is not taken at its word.
 */
drop function if exists auth_device_remember(uuid, text, text);
create or replace function auth_device_remember(p_actor uuid, p_session uuid, p_key text, p_device text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_actor is null or p_session is null or p_key is null or p_device is null then return; end if;
  update refresh_session set key_hash = p_key
  where id = p_session and actor_id = p_actor and key_hash is null and ended_at is null;
  if exists (select 1 from refresh_session
             where id = p_session and actor_id = p_actor and key_hash = p_key and ended_at is null) then
    insert into known_device (actor_id, key_hash, device) values (p_actor, p_key, p_device)
    on conflict (actor_id, key_hash) do update set device = excluded.device, seen_at = now();
  end if;
end $$;

/*
 * A sign-in just made, decided: known, or new and told.
 *
 * Only for a person (an agent has no device of its own to be told about),
 * and only for a sign-in — the session `p_session` of `p_actor`, written in
 * this same transaction, traded from nothing and carrying no sign-in yet:
 * the sign-in and its record commit together or not at all. Not by
 * `created_at`, which a slow request backdates. The session is marked as
 * its own sign-in, with the key it showed. Known is a row for this person
 * with this key's hash and this browser's id, seen in the last year; the
 * key is remembered either way, so the next sign-in from here is known.
 *
 * New: a row in `sign_in_notice`, with the keys known before it, and back
 * come
 * - `told`, whether notes go out — ten an hour a person, counting only the
 *   sign-ins whose notes reached a workspace; past that the sign-in is
 *   still recorded and flagged in the device list;
 * - `rooms`, the workspaces of the person's other live sessions, where a
 *   note is written — every one but the sign-in's own and those that
 *   proved its key;
 * - `email`, the address to mail, or null: security mail, sent whatever
 *   the day's email says, for an account more than an hour old (a
 *   sign-up's first sign-in is not news), at most three an hour and ten a
 *   day;
 * - `language` and `zone`, for the mail.
 * One sign-in of a person at a time decides, so two at once cannot both
 * pass a cap with one place left.
 */
create or replace function auth_new_sign_in(p_actor uuid, p_session uuid, p_device text, p_key text)
returns table (told boolean, rooms uuid[], email text, language text, zone text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_known boolean := false;
  v_told boolean;
  v_rooms uuid[] := '{}';
  v_mail text;
  v_keys text[];
begin
  if not exists (select 1 from app_user u where u.actor_id = p_actor)
     or exists (select 1 from agent g where g.actor_id = p_actor) then
    return;
  end if;
  if not exists (select 1 from refresh_session s
                 where s.id = p_session and s.actor_id = p_actor and s.traded_from is null
                   and s.sign_in is null and s.xmin = pg_current_xact_id()::xid) then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sign_in:' || p_actor::text, 0));
  update refresh_session s set sign_in = p_session, key_hash = p_key where s.id = p_session;
  delete from known_device k where k.actor_id = p_actor and k.seen_at < now() - interval '1 year';
  delete from sign_in_notice x where x.actor_id = p_actor and x.at < now() - interval '90 days';
  select coalesce(array_agg(k.key_hash), '{}') into v_keys
  from known_device k where k.actor_id = p_actor and k.key_hash is distinct from p_key;

  if p_key is not null and p_device is not null then
    update known_device k set seen_at = now()
    where k.actor_id = p_actor and k.key_hash = p_key and k.device = p_device;
    v_known := found;
    insert into known_device (actor_id, key_hash, device) values (p_actor, p_key, p_device)
    on conflict (actor_id, key_hash) do update set device = excluded.device, seen_at = now();
  end if;
  if v_known then
    return;
  end if;

  select count(*) < 10 into v_told from sign_in_notice x
  where x.actor_id = p_actor and x.told and x.at > now() - interval '1 hour';

  if v_told then
    select coalesce(array_agg(distinct s.workspace_id), '{}') into v_rooms
    from refresh_session s
    join membership m on m.workspace_id = s.workspace_id and m.actor_id = p_actor
      and m.deleted_at is null and m.joined_at is not null
    where s.actor_id = p_actor and s.id <> p_session and s.workspace_id is not null
      and s.revoked_at is null and s.ended_at is null and s.expires_at > now()
      and s.sign_in is distinct from p_session
      and (p_key is null or s.key_hash is distinct from p_key);
  end if;

  select u.email into v_mail
  from app_user u join actor a on a.id = u.actor_id
  where u.actor_id = p_actor and a.deleted_at is null
    and a.created_at < now() - interval '1 hour'
    and (select count(*) from sign_in_notice x
         where x.actor_id = p_actor and x.emailed_at > now() - interval '1 hour') < 3
    and (select count(*) from sign_in_notice x
         where x.actor_id = p_actor and x.emailed_at > now() - interval '1 day') < 10;

  insert into sign_in_notice (id, actor_id, device, key_hash, known_keys, told, emailed_at)
  values (p_session, p_actor, p_device, p_key, v_keys, v_told and cardinality(v_rooms) > 0,
          case when v_mail is not null then now() end)
  on conflict (id) do nothing;
  if not found then
    return;
  end if;

  return query
    select v_told, v_rooms, v_mail, language_said(p_actor),
           (select u.timezone from app_user u where u.actor_id = p_actor);
end $$;

/*
 * The sign-ins the asking session is: its own sign-in or line, or one that
 * proved the same key. A note about one of these is not shown to it — the
 * browser that signed in does not hear about itself.
 */
create or replace function auth_own_sign_ins(p_actor uuid, p_session uuid) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(x.id), '{}')
  from refresh_session s join sign_in_notice x on x.actor_id = s.actor_id
  where s.id = p_session and s.actor_id = p_actor
    and (x.id = s.sign_in or x.id = coalesce(s.family, s.id)
         or (s.key_hash is not null and x.key_hash = s.key_hash))
    and x.at > now() - interval '30 days'
$$;

/*
 * The sign-ins whose notes the asking session may not mark read. A session
 * may, unless
 * - it descends from that very sign-in — its own, its line's, or one that
 *   proved the same key; or
 * - it descends from a later sign-in, unless that one proved a key the
 *   person already had known when the note was written (`known_keys`):
 *   a stranger's browser, or any keyless sign-in after it.
 * So a browser of the person's — older than the sign-in, or one they had
 * signed in on before it, signed in again since — clears it whenever; a
 * keyless session only what was told after it signed in, since leaving the
 * key out is anybody's to do; and nothing after a sign-in that is not a
 * known browser clears it — the first one's note always stays. A token, or
 * no session, marks none.
 */
create or replace function auth_sign_ins_kept(p_actor uuid, p_session uuid) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(x.id), '{}')
  from sign_in_notice x
  where x.actor_id = p_actor and x.at > now() - interval '30 days'
    and not exists (
      select 1 from refresh_session s
      where s.id = p_session and s.actor_id = p_actor
        and x.id is distinct from s.sign_in and x.id <> coalesce(s.family, s.id)
        and (s.key_hash is null or x.key_hash is distinct from s.key_hash)
        and (s.signed_in_at < x.at or s.key_hash = any (x.known_keys)))
$$;

/* The device list, as 018, 109 and 325 left it, one row a line as
   `session_line` draws them: whether each line is a sign-in told as new in
   the last week, and whether it is the asking session's. */
drop function if exists auth_sessions(uuid);
drop function if exists auth_sessions(uuid, uuid);
create function auth_sessions(p_actor uuid, p_session uuid default null)
returns table (id uuid, device text, user_agent text, ip text, created_at timestamptz, last_used_at timestamptz,
               expires_at timestamptz, sessions integer, host text, new_sign_in boolean, current boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  with live as (
    select s.*, session_line(s) as line
    from refresh_session s
    where s.actor_id = p_actor and s.revoked_at is null and s.expires_at > now()
  ),
  newest as (
    select distinct on (line) * from live order by line, created_at desc
  ),
  mine as (
    select session_line(s) as line from refresh_session s where s.id = p_session and s.actor_id = p_actor
  )
  select n.id, n.device, n.user_agent, n.ip, n.created_at, n.last_used_at, n.expires_at,
         (select count(*)::int from live l where l.line = n.line), n.host,
         exists (select 1 from live l join sign_in_notice x
                   on x.id = coalesce(l.sign_in, l.family, l.id) and x.actor_id = p_actor
                 where l.line = n.line and x.at > now() - interval '7 days'),
         exists (select 1 from mine m where m.line = n.line)
  from newest n
  order by n.created_at desc
$$;

/* Ending a line from the list ends that line — never another browser's
   that says the same id — and forgets its key: signed in there again, it
   is new again. As 115 left it, with those added. */
create or replace function auth_revoke_session(p_actor uuid, p_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_device text;
  v_key text;
  v_line text;
  hit int;
begin
  select s.device, s.key_hash, session_line(s) into v_device, v_key, v_line
  from refresh_session s where s.id = p_id and s.actor_id = p_actor;
  with ended as (
    update refresh_session s set revoked_at = coalesce(revoked_at, now()), ended_at = now()
    where s.actor_id = p_actor and s.ended_at is null
      and (s.id = p_id or (v_device is not null and s.device = v_device and session_line(s) = v_line))
    returning s.revoked_at
  )
  select count(*) into hit from ended;
  delete from known_device k
  where k.actor_id = p_actor
    and (k.key_hash = v_key or (v_key is null and v_device is not null and k.device = v_device));
  return hit > 0;
end $$;

/* Signing out ends the line the token is in, as 314 left it — and, of the
   others that say its browser's id, only those in the same line as
   `session_line` draws it: a session that said somebody else's `x-device`
   at its sign-in signs out itself, never them. */
create or replace function auth_end_session(p_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
  v_actor uuid;
  v_device text;
  v_family uuid;
  v_line text;
begin
  /* `for update`, as 314 says: a refresh in flight is waited for. */
  select s.id, s.actor_id, s.device, coalesce(s.family, s.id), session_line(s)
  into v_id, v_actor, v_device, v_family, v_line
  from refresh_session s where s.token_hash = p_hash
  for update;
  if v_id is null then
    return;
  end if;
  update refresh_session s set revoked_at = coalesce(revoked_at, now()), ended_at = now()
  where s.actor_id = v_actor and s.ended_at is null
    and (s.id = v_id
         or coalesce(s.family, s.id) = v_family
         or (v_device is not null and s.device = v_device and session_line(s) = v_line));
end $$;

/* Signing out of the others forgets every key but the one the asking
   session proved, and keeps that one known — after a password changed in
   Account, whose write has just forgotten them all. As 242 left it, with
   that added. */
create or replace function auth_revoke_others(p_actor uuid, p_keep uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_family uuid;
  v_key text;
  n int;
begin
  select coalesce(family, id), key_hash into v_family, v_key from refresh_session where id = p_keep and actor_id = p_actor;
  /* Counted as the list counts them: a browser still signed in, not the
     traded tokens behind it that are ended along with it. */
  select count(distinct coalesce(device, family::text, id::text))::int into n from refresh_session
  where actor_id = p_actor and id <> p_keep and revoked_at is null and expires_at > now()
    and coalesce(family, id) is distinct from v_family;
  update refresh_session set revoked_at = coalesce(revoked_at, now()), ended_at = now()
  where actor_id = p_actor and id <> p_keep and ended_at is null
    and (v_family is null or coalesce(family, id) <> v_family);
  delete from known_device where actor_id = p_actor and (v_key is null or key_hash <> v_key);
  insert into known_device (actor_id, key_hash, device)
  select s.actor_id, s.key_hash, s.device from refresh_session s
  where s.id = p_keep and s.actor_id = p_actor and s.key_hash is not null and s.device is not null
    and s.ended_at is null and s.revoked_at is null
  on conflict (actor_id, key_hash) do update set device = excluded.device, seen_at = now();
  return n;
end $$;

/*
 * A new password, a second factor turned on or off, an address changed,
 * or the account taken back from whoever held it (`sessions_after`): every
 * browser is forgotten, whichever path wrote it. A browser still signed in
 * is known again at its next refresh, by the key its session proved; one
 * whose sessions were ended is new at its next sign-in.
 */
create or replace function app_user_forgets_devices() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from known_device where actor_id = new.actor_id;
  return null;
end $$;
revoke execute on function app_user_forgets_devices() from public;
/* A password written at all, the same one included — a reset to the same
   password still ends every session, and so forgets; the rest only when
   they change. */
drop trigger if exists app_user_forgets_devices on app_user;
drop trigger if exists app_user_password_forgets_devices on app_user;
create trigger app_user_password_forgets_devices
  after update of password_hash on app_user
  for each row
  execute function app_user_forgets_devices();
create trigger app_user_forgets_devices
  after update of totp_enabled, sessions_after, email on app_user
  for each row
  when (old.totp_enabled is distinct from new.totp_enabled
        or old.sessions_after is distinct from new.sessions_after
        or old.email is distinct from new.email)
  execute function app_user_forgets_devices();

/*
 * Where a new sign-in's note is pushed, taken as it is written: the
 * person's devices in its workspace that are live by a session other than
 * the sign-in's own — a browser's subscription as any, a phone or a Mac by
 * a live session of its id that is not that sign-in's and did not prove
 * its key. Copied, so ending every other session a moment later — which
 * deletes a phone's row (139) — does not take them away before the worker
 * comes. Only a `signed_in` note written in this same transaction. The
 * copies go when the note is pushed (`notification_sent`), and the
 * worker's sweep takes any left after a day.
 */
create or replace function sign_in_push_keep(p_note uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into sign_in_push (note_id, subscription_id, kind, endpoint, p256dh, auth)
  select n.id, s.id, s.kind, s.endpoint, s.p256dh, s.auth
  from notification n
  join sign_in_notice x on x.id = n.sign_in and x.actor_id = n.actor_id
  join push_subscription s on s.actor_id = n.actor_id and s.workspace_id = n.workspace_id and s.deleted_at is null
  where n.id = p_note and n.reason::text = 'signed_in' and n.xmin = pg_current_xact_id()::xid
    and case
      when s.device is null then s.kind = 'web'
      else exists (
        select 1 from refresh_session r
        where r.actor_id = n.actor_id and r.device = s.device
          and r.revoked_at is null and r.ended_at is null and r.expires_at > now()
          and r.id <> x.id and r.sign_in is distinct from x.id
          and (x.key_hash is null or r.key_hash is distinct from x.key_hash))
    end
  on conflict do nothing
$$;

/* What the worker pushes a new sign-in's note to: what was copied when it
   was written, whatever has been ended or taken away since. */
create or replace function push_sign_in_targets(p_note uuid)
returns table (id uuid, kind text, endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.subscription_id, p.kind, p.endpoint, p.p256dh, p.auth
  from sign_in_push p
  where p.note_id = p_note and p.kept_at > now() - interval '1 day'
$$;

drop function if exists push_sign_in_skips(uuid);

/* Sent: as 047 left it, and the endpoints copied for it go with it. */
create or replace function notification_sent(p_id uuid) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  update notification set delivered_at = now(), updated_at = now() where id = p_id;
  delete from sign_in_push where note_id = p_id;
$$;

/* The worker's: copies a day old, of a note never pushed. */
create or replace function sign_in_push_sweep() returns int
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n int;
begin
  delete from sign_in_push where kept_at < now() - interval '1 day';
  get diagnostics n = row_count;
  return n;
end $$;

/* What the worker pushes, as it was; and a sign-in's note even once read
   — a note marked read in a browser is no reason for the phone not to hear
   of it — to the devices kept for it. */
create or replace function due_notifications(p_limit integer, p_workspace uuid default null)
returns table (id uuid, workspace_id uuid, actor_id uuid, reason notify_reason, object_type object_kind, object_id uuid, what text)
language sql security definer set search_path = public, pg_temp as $$
  select n.id, n.workspace_id, n.actor_id, n.reason, n.object_type, n.object_id, n.what
  from notification n
  where n.delivered_at is null and n.deleted_at is null
    and (n.read_at is null or n.reason::text = 'signed_in')
    and n.deliver_after <= now()
    and (p_workspace is null or n.workspace_id = p_workspace)
    and (
      exists (
        select 1 from push_subscription s
        where s.actor_id = n.actor_id and s.workspace_id = n.workspace_id
          and s.deleted_at is null)
      or exists (select 1 from sign_in_push p where p.note_id = n.id))
  order by n.deliver_after
  limit p_limit
$$;

revoke execute on function auth_session_carry(uuid, uuid) from public;
revoke execute on function auth_device_remember(uuid, uuid, text, text) from public;
revoke execute on function auth_new_sign_in(uuid, uuid, text, text) from public;
revoke execute on function auth_own_sign_ins(uuid, uuid) from public;
revoke execute on function auth_sign_ins_kept(uuid, uuid) from public;
revoke execute on function auth_sessions(uuid, uuid) from public;
revoke execute on function sign_in_push_keep(uuid) from public;
revoke execute on function push_sign_in_targets(uuid) from public;
revoke execute on function sign_in_push_sweep() from public;
grant execute on function auth_session_carry(uuid, uuid) to tracker_auth;
grant execute on function auth_device_remember(uuid, uuid, text, text) to tracker_auth;
grant execute on function auth_new_sign_in(uuid, uuid, text, text) to tracker_auth;
grant execute on function auth_own_sign_ins(uuid, uuid) to tracker_app;
grant execute on function auth_sign_ins_kept(uuid, uuid) to tracker_app;
grant execute on function auth_sessions(uuid, uuid) to tracker_app;
grant execute on function sign_in_push_keep(uuid) to tracker_app;
grant execute on function push_sign_in_targets(uuid) to tracker_worker;
grant execute on function sign_in_push_sweep() to tracker_worker;

/*
 * What a session proved and descends from is written by the definers
 * above alone: the sign-in role inserts a session's row, column by column,
 * and never these three — so `signed_in_at` is always the moment the row
 * was written, and no request makes a session the heir of a sign-in.
 */
revoke insert on refresh_session from tracker_auth;
grant insert (id, actor_id, token_hash, user_agent, ip, expires_at, revoked_at, last_used_at, created_at,
              workspace_id, device, ended_at, family, traded_from, host)
  on refresh_session to tracker_auth;
