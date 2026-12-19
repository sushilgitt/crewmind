/*
 * Sign-up is open.
 *
 * A server of one's own closes sign-up behind its first account, and its
 * owner opens it in Server settings (migration 202). CrewMind is a service
 * anybody signs up to, so it is open from here on: on this server now, and
 * by default on one made after. The switch in Server settings still closes
 * it, and an unclaimed server is still claimed by its first account.
 */
alter table instance_setting alter column sign_up_open set default true;
update instance_setting set sign_up_open = true, updated_at = now() where not sign_up_open;
