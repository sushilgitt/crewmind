/*
 * The Calendar is a tool a project can turn off, and a project's tools are
 * in the order the project says,
 * by decision of 1 December 2026.
 *
 * Its own column rather than a fifth value of `tool_kind`: `project.tools`
 * is decoded by the apps as an array of the four kinds they know, and a
 * fifth value in it would fail every project list on every phone that has
 * not been updated. A flag beside it is a field those apps never read.
 *
 * On for every project, those there already included: a column added with
 * a constant default is the table's default, not a rewrite of its rows.
 */
alter table project add column if not exists calendar boolean not null default true;

/*
 * The order of its five tools in its column, its tab menu and its keys:
 * the project's, the same
 * for everybody on it, set by whoever may change its tools. Null is the
 * product's own order (Tasks, Chat, Calendar, Files, Announcements). Words
 * rather than `tool_kind`, for the same reason as the flag above, and all
 * five or none: a tool turned off keeps its place for when it comes back.
 */
alter table project add column if not exists tool_order text[];
alter table project drop constraint if exists project_tool_order;
alter table project add constraint project_tool_order check (
  tool_order is null
  or (cardinality(tool_order) = 5
      and tool_order @> array['tasks', 'messages', 'calendar', 'files', 'posts']
      and tool_order <@ array['tasks', 'messages', 'calendar', 'files', 'posts']));
