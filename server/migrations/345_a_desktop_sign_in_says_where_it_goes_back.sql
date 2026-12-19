/*
 * The desktop app's sign-in.
 *
 * The Mac app opens a provider's start in the person's own browser, with
 * the challenge of a secret it keeps, exactly as the phone apps' sheets do.
 * The difference is where the browser lands
 * afterwards: a phone's sheet closes on its own, and a desktop browser is
 * left on `/signin` with the ticket in its address. That page must never
 * trade it — a page that brings an app's ticket burns it — and instead
 * offers one press back to the app. So the start says which app began it,
 * `app_client=desktop`, and the callback sends the browser to
 * `/signin?handoff=…&app_client=desktop`.
 *
 * It is kept beside the challenge, in the row that makes the start good
 * once, and set only there: a start the challenge does not count for (no
 * `Sec-Fetch-Site: none`, or no valid challenge) writes no row, so a page's
 * link cannot set it. It decides only what the page in the browser shows;
 * the ticket stays bound to the challenge and good only with the secret.
 *
 * The one-argument function stays, for a container still running the code
 * from before this while the deploy rolls over: it writes no client. The
 * new one takes the client as a second argument with no default, so the
 * two never make a call ambiguous. Both are the sign-in role's by name,
 * and nobody else's, as 308 and 311 left the old one.
 */

alter table auth_app_start add column if not exists client text;
alter table auth_app_start drop constraint if exists auth_app_start_client_known;
alter table auth_app_start add constraint auth_app_start_client_known check (client is null or client = 'desktop');

/* As 185 wrote it, in case an earlier draft of this took it away. */
create or replace function auth_app_start_once(p_challenge text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into auth_app_start (challenge) values (p_challenge)
  on conflict (challenge) do update set created_at = now(), client = null
    where auth_app_start.created_at < now() - interval '1 hour';
  return found;
end $$;

create or replace function auth_app_start_once(p_challenge text, p_client text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  /* One left from more than an hour ago is as good as gone. */
  insert into auth_app_start (challenge, client) values (p_challenge, p_client)
  on conflict (challenge) do update set created_at = now(), client = excluded.client
    where auth_app_start.created_at < now() - interval '1 hour';
  return found;
end $$;

/* Which app began the start this challenge was made for: `desktop`, or
   null for the phone apps and for a challenge kept no longer. */
create or replace function auth_app_start_client(p_challenge text) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select client from auth_app_start
  where challenge = p_challenge and created_at > now() - interval '1 hour'
$$;

revoke execute on function auth_app_start_once(text) from public, tracker_app;
grant execute on function auth_app_start_once(text) to tracker_auth;
revoke execute on function auth_app_start_once(text, text) from public;
revoke execute on function auth_app_start_client(text) from public;
grant execute on function auth_app_start_once(text, text) to tracker_auth;
grant execute on function auth_app_start_client(text) to tracker_auth;
