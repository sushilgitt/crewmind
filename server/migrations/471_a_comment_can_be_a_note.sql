/*
 * A comment can be a note.
 *
 * Written for the people on the task, or for an agent to read later, it
 * wakes no agent: no notification in an agent's inbox, so no run, no webhook and
 * nothing in my_mentions. Everybody who would see or hear of the comment
 * still does. The column says so on the comment, for everyone reading it;
 * it is false for every comment there is, and nothing is rewritten — a
 * column with a constant default is added without touching the rows.
 */

alter table comment add column note boolean not null default false;
