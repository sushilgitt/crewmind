/*
 * A runner says it left.
 *
 * A runner stopped — Ctrl-C on `npx`, or Stop running here in the Mac app —
 * told nobody, so its agent's page said it was connected for ninety seconds
 * after its last hello, and its dot stayed green for five minutes after its
 * last call. Now its way out is `POST /api/runner/bye`, which writes
 * `left_at`: on air is a hello in the last ninety seconds *after* the last
 * goodbye, so a hello after a bye — the runner started again, or another
 * machine's runner on the same agent, which says hello within thirty
 * seconds — is on air again by itself. The same call puts the agent's
 * `seen_at` back past the five minutes, so it reads away at once.
 *
 * Written by the agent about itself under the policies migration 343 gave
 * the table (`arn_say_again`: its own row, while it is reached by runner).
 * And the table's update is narrowed to the columns a hello and a goodbye
 * write, as `agent_run`'s was (344): never whose row it is or where.
 */
alter table agent_runner add column left_at timestamptz;

revoke update on agent_runner from tracker_app;
grant update (machine, version, clis, hello_at, left_at) on agent_runner to tracker_app;
