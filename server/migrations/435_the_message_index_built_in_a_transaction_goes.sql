/*
 * 430's `agent_run_message_by_message`, built in its transaction; 433's
 * index is the same, built `concurrently`.
 *
 * One statement, outside a transaction (`onItsOwn`). Rows: none. Locks:
 * SHARE UPDATE EXCLUSIVE on `agent_run_message`.
 */
drop index concurrently if exists agent_run_message_by_message;
