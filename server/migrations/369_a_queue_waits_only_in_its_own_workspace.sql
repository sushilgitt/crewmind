-- Working events out again waits only on its own workspace.
--
-- 368 took one advisory lock round every queueing, so two transactions that
-- queue more than once never cross each other's rows. One lock for the whole
-- instance: a project of tens of thousands of events archived in one
-- workspace held every other workspace's archive, Calendar switch, zone
-- change and accepted invitation behind it, up to the requests' fifteen
-- seconds and past them (the review of 130be6b4). Now the lock is the
-- workspace's, each workspace the events are in taken in the order of its
-- id, so a zone change that reaches several takes them in one order.
create or replace function event_next_queue(p_ids uuid[]) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  w uuid;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    return;
  end if;
  for w in
    select distinct e.workspace_id from event e where e.id = any(p_ids) order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended('tracker:event_next_queue:' || w::text, 0));
  end loop;
  perform 1 from event_next q where q.event_id = any(p_ids) order by q.event_id for update;
  update event_next n set remind_at = now(), generation = n.generation + 1
  where n.event_id = any(p_ids);
end $$;
revoke all on function event_next_queue(uuid[]) from public, tracker_app;
