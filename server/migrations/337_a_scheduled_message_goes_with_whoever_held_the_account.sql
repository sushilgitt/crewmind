-- A scheduled message is the account's own press, and goes with the account
-- when whoever held it is put out — the security review of.
--
-- Put out, a membership is held, not
-- ended, so 336's trigger on leaving never fired: the messages stayed, and
-- the worker would have sent them as the real owner once they pressed Join.
-- `put_out` deletes them now, with everything else the account left running.
--
-- And the table says what `can()` says: never an agent, as `post_seen` and
-- `file_seen` do (335).

create or replace function put_out(p_actor uuid, p_row boolean) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if p_actor is null then
    return;
  end if;
  /* First (each caller has already, before writing the row): every
     transaction of the holder's still running — a request, a refresh, a
     sign-in — finishes before anything below reads, and none starts until
     this one has committed (`auth_still_in`). */
  perform account_hold(p_actor, true);

  delete from recovery_code where actor_id = p_actor;
  update refresh_session set revoked_at = coalesce(revoked_at, now()), ended_at = now()
  where actor_id = p_actor and ended_at is null;
  update api_token set revoked_at = now(), refresh_hash = null, updated_at = now()
  where actor_id = p_actor and revoked_at is null;
  delete from push_subscription where actor_id = p_actor;
  delete from auth_identity where actor_id = p_actor;
  delete from github_person where actor_id = p_actor;
  update auth_ticket set used_at = now() where actor_id = p_actor and used_at is null;
  /* An agent's or its own OAuth code, given to the account and not yet
     exchanged, would become a token after this. */
  update oauth_code set used_at = now() where actor_id = p_actor and used_at is null;

  /* The agents it connected: stopped, every token of theirs revoked. */
  update agent set stopped_at = now()
  where created_by = p_actor and deleted_at is null and stopped_at is null;
  update api_token t set revoked_at = now(), refresh_hash = null, updated_at = now()
  from agent g
  where g.created_by = p_actor and g.deleted_at is null
    and t.actor_id = g.actor_id and t.workspace_id = g.workspace_id and t.revoked_at is null;
  /* The webhooks it made, off and marked, without the receiver's key it
     gave; an agent's without its secret either — only its reach set again
     sends anything, with a new one. The address is kept, to be shown. */
  update webhook set enabled = false, stopped_at = now(), authorization_enc = null,
                     secret_enc = case when agent_id is not null then '' else secret_enc end,
                     updated_at = now()
  where created_by = p_actor and deleted_at is null and stopped_at is null;
  /* Its room hooks: stopped, kept. */
  update room_hook set stopped_at = now()
  where created_by = p_actor and stopped_at is null and deleted_at is null;
  /* The messages it scheduled: gone. Kept, the real owner would send them,
     as themselves, the moment they joined again (336). */
  delete from scheduled_message where actor_id = p_actor;

  perform before_proof_held(p_actor);

  /* Last, so it is later than everything above began. */
  if p_row then
    update app_user
    set totp_enabled = false, totp_secret_enc = null, totp_enabled_at = null, totp_begun_at = null,
        sessions_after = clock_timestamp(), updated_at = now()
    where actor_id = p_actor;
  end if;
end $$;

alter policy sm_write on scheduled_message
  with check (actor_id = current_actor() and is_member(workspace_id) and unsent is null
              and not acts_as_agent()
              and exists (select 1 from conversation c where c.id = conversation_id
                            and c.workspace_id = scheduled_message.workspace_id and c.deleted_at is null)
              and can_see_conversation(conversation_id)
              /* Named in full: inside the subquery a bare `parent_id` is
                 the message's own, and every reply was refused. */
              and (scheduled_message.parent_id is null or exists (
                select 1 from message m where m.id = scheduled_message.parent_id
                  and m.conversation_id = scheduled_message.conversation_id
                  and m.parent_id is null and m.deleted_at is null)));
