/*
 * An agent knows the local time.
 *
 * An agent has no zone of its own and reads UTC, so "today", a due date and
 * "on Friday" were Greenwich's for everybody far from it. A wake sent to its
 * webhook now carries `zone`: the IANA zone its work is given in — a
 * scheduled wake's own (the task's `repeat_at.zone`), or the account's of
 * whoever woke it — or null for not known, which a receiver reads as UTC.
 * The routine's text says the date and the hour in it, worked out when it
 * is sent (`routineText`).
 *
 * Added as the design is (391, 456): a trigger before the delivery is
 * written, on a row whose webhook is that agent's, in the row's own
 * workspace. Who woke it is the newest note to the agent about the thing:
 * `agent_hears` queues the delivery from that note's own insert, in the
 * same transaction. Nothing is rewritten; deliveries already queued go as
 * they are.
 */

create function agent_delivery_zone() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  said_agent uuid;
  said_object uuid;
  zone text;
begin
  begin
    said_agent := (new.payload->>'agent_id')::uuid;
    said_object := (new.payload->>'object_id')::uuid;
  exception when others then
    return new;
  end;
  if said_agent is null or said_object is null or not exists (
    select 1 from webhook w
    where w.id = new.webhook_id and w.workspace_id = new.workspace_id and w.agent_id = said_agent) then
    return new;
  end if;
  if new.payload ? 'scheduled_for' and new.payload->>'object_type' = 'task' then
    select t.repeat_at->>'zone' into zone
    from task t where t.id = said_object and t.workspace_id = new.workspace_id;
  else
    select u.timezone into zone
    from notification n
    join app_user u on u.actor_id = n.by_id
    where n.actor_id = said_agent and n.workspace_id = new.workspace_id and n.object_id = said_object
      and n.reason in ('assigned', 'mentioned')
    order by n.created_at desc, n.id desc
    limit 1;
  end if;
  if zone is not null and not exists (select 1 from pg_timezone_names z where z.name = zone) then
    zone := null;
  end if;
  new.payload := new.payload || jsonb_build_object('zone', zone);
  return new;
end $$;
revoke all on function agent_delivery_zone() from public;

create trigger agent_delivery_zone
  before insert on webhook_delivery
  for each row when (new.event in ('agent.assigned', 'agent.mentioned'))
  execute function agent_delivery_zone();
