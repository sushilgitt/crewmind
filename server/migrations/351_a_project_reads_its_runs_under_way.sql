/*
 * A project reads its runs under way.
 *
 * The board and the list draw a line under a task an agent reached by
 * runner is working on, read once for the whole screen through
 * `GET /api/projects/:id/runs?state=open`: the project's runs queued or
 * running. A project of ten thousand tasks has tens of thousands of runs
 * that finished and a handful going, and the indexes `agent_run` has are
 * by the thing and by the agent — neither says which project, so the read
 * walked every run in the workspace to find the few. This one holds only
 * the runs going on tasks, by project, newest first as the read pages
 * them: a run that ends leaves it, so it stays as small as the work under
 * way.
 *
 * Nothing new is said on the socket. Every change of a task's run — queued
 * by `agent_hears`, taken, finished and stopped by the API, ended by a
 * reach changed or an agent stopped, closed by the worker as lost — and
 * every step already says `agent.run { run_id, task_id, agent_id }` on the
 * task's project, which is the topic the tasks screen listens on.
 *
 * Rows: none changed. Locks: SHARE on `agent_run` while the index is
 * built, until this file commits — a table of service records, read by
 * the runner's claim, which waits the moment it takes.
 */

set local lock_timeout = '3s';

create index agent_run_going_in_project on agent_run (project_id, queued_at desc, id desc)
  where state in ('queued', 'running') and object_type = 'task';
