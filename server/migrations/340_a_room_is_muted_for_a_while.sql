-- A room muted for a while.
--
-- `muted_until`: null for good, else the moment the person's own level for
-- the room stops holding. Nothing wakes at that moment and nothing rewrites
-- the row: every reader of the level asks `room_notify`, which answers
-- `all` once the moment has passed and the stored level before it. So an
-- hour later the room is loud again with nobody doing anything, and no
-- worker can be late or missing for it.
alter table conversation_member add column muted_until timestamptz;

create function room_notify(p_notify text, p_until timestamptz) returns text
language sql stable as $$
  select case when p_until is not null and p_until <= now() then 'all' else coalesce(p_notify, 'all') end
$$;
grant execute on function room_notify(text, timestamptz) to tracker_app;
