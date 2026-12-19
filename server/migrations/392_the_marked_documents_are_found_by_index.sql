/*
 * The documents of a project marked For agents, found by an index of their
 * own — migration 390. Built `concurrently`, so `file` takes
 * writes the whole time it reads the table; which is why this file holds
 * this one statement and nothing else, and runs outside a transaction
 * (`onItsOwn`, `server/src/db/migrate.ts`).
 *
 * If a build is cut off it leaves an invalid index behind that `if not
 * exists` would take as done: `drop index concurrently
 * file_for_agents_of_project` by hand, delete this file's row from
 * `schema_migration`, and start again.
 *
 * Rows: none written. Locks: SHARE UPDATE EXCLUSIVE on `file`, which
 * refuses nothing a request does.
 */
create index concurrently if not exists file_for_agents_of_project on file (project_id) where for_agents;
