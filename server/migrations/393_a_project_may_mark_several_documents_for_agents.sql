/*
 * One document For agents per project no longer: the unique index goes,
 * and the plain one 392 built finds the marked rows instead — migration
 * 390.
 *
 * Rows: none. Locks: ACCESS EXCLUSIVE on `file` to drop an index, a change
 * to the catalogue alone, asked for no longer than three seconds.
 */
set local lock_timeout = '3s';

drop index if exists file_for_agents_one_per_project;
