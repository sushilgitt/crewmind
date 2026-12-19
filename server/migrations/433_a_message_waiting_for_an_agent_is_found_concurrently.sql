/*
 * Which message waits in an agent's queue, as a room's screen reads it
 *  — as 432, for messages; 435 drops
 * 430's `agent_run_message_by_message`.
 *
 * One statement, outside a transaction (`onItsOwn`). Rows: none written.
 * Locks: SHARE UPDATE EXCLUSIVE on `agent_run_message`.
 */
create index concurrently if not exists agent_run_message_of_message on agent_run_message (workspace_id, message_id) where message_id is not null;
