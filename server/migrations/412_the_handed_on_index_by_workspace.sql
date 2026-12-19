/*
 * What `task_passes` walks (migration 410): one task's hand-offs, newest
 * first, in its workspace, the review. Built `concurrently`, so
 * `notification`, the busiest table there is, takes writes the whole time;
 * which is why this file holds this one statement and nothing else, and
 * runs outside a transaction (`onItsOwn`, `server/src/db/migrate.ts`).
 *
 * If a build is cut off it leaves an invalid index behind that `if not
 * exists` would take as done: `drop index concurrently
 * notification_handed_on` by hand, delete this file's row from
 * `schema_migration`, and start again.
 *
 * Rows: none written. Locks: SHARE UPDATE EXCLUSIVE on `notification`.
 */
create index concurrently if not exists notification_handed_on on notification (workspace_id, object_id, created_at desc) where reason in ('assigned', 'mentioned') and chain is not null and deleted_at is null;
