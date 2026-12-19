/*
 * Which comment waits in an agent's queue, as a comment's edit asks it
 *  — built `concurrently`, so comments
 * and the queue take writes the whole time; 430 built the same index in
 * its transaction as `agent_run_message_by_comment`, which 434 drops.
 * Under a new name, so a database that ran 430 builds it here too.
 *
 * One statement, outside a transaction (`onItsOwn`,
 * `server/src/db/migrate.ts`). If a build is cut off it leaves an invalid
 * index that `if not exists` takes as done: drop it `concurrently` by
 * hand, delete this file's row from `schema_migration`, and start again.
 *
 * Rows: none written. Locks: SHARE UPDATE EXCLUSIVE on `agent_run_message`.
 */
create index concurrently if not exists agent_run_message_of_comment on agent_run_message (workspace_id, comment_id) where comment_id is not null;
