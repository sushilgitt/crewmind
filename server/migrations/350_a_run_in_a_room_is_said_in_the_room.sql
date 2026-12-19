/*
 * A run in a room is said in the room.
 *
 * Somebody wrote to an agent reached by runner — a direct conversation
 * with it, or a mention in a channel or a thread — and nothing on the
 * screen said it had taken the message: the run's changes were said only
 * on a task's project (`agent.run`), and a room has no project to hear
 * them on, or not the one its people listen to. Now every change of a
 * run's state, and Stop pressed on one, is said on the room's own topic
 * as `agent.working { conversation_id, agent_id, run_id }` — the word the
 * room already reads its agents at work again for, so a client that knows
 * nothing of runs reads one short list rather than the whole room.
 *
 * A trigger on the row rather than a word in each place that moves it:
 * a run is queued by `agent_hears`, taken and finished by the API, ended
 * by Stop, a reach changed, an agent stopped and the worker's lost runs —
 * six places, three of them definers in migrations. Steps change no row
 * of the run, and are said by the API that writes them.
 *
 * Rows: none changed. Locks: SHARE ROW EXCLUSIVE on `agent_run` for the
 * trigger, until this file commits.
 */

set local lock_timeout = '3s';

create function agent_run_said_in_room() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and old.state = new.state and old.stop_asked_at is not distinct from new.stop_asked_at then
    return null;
  end if;
  perform pg_notify('realtime', json_build_object(
    'topic', 'conversation:' || new.object_id, 'kind', 'agent.working',
    'payload', json_build_object('conversation_id', new.object_id, 'agent_id', new.agent_id, 'run_id', new.id))::text);
  return null;
end $$;
revoke all on function agent_run_said_in_room() from public;

create trigger agent_run_said_in_room
  after insert or update of state, stop_asked_at on agent_run
  for each row
  when (new.object_type = 'conversation')
  execute function agent_run_said_in_room();
