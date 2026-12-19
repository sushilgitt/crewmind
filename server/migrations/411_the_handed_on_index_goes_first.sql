/*
 * `notification_handed_on` as migration 400 first built it — without the
 * workspace first, and in a transaction, which holds every insert into
 * `notification` for as long as the build takes. It was built so on a
 * development database only, before review; on any other this finds
 * nothing to drop. 412 builds it again, `concurrently`, workspace first.
 *
 * One statement, outside a transaction (`onItsOwn`,
 * `server/src/db/migrate.ts`). Rows: none. Locks: SHARE UPDATE EXCLUSIVE on
 * `notification`, which refuses nothing a request does.
 */
drop index concurrently if exists notification_handed_on;
