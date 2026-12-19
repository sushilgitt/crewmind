/*
 * A run counts its steps once.
 *
 * A run's `steps_count` was `count(*)` over its steps as the reader, and a
 * step is seen as its run is (`ars_read`, migration 343): every one of them
 * asked the run's own policy again, which for a room's run is
 * `can_see_conversation` — 0.8 ms a step. A run under way in a room with two
 * hundred steps cost 160 ms of the room's runs on every open, and a run keeps
 * two thousand.
 *
 * Asked once now: a definer that answers only about a run the caller could
 * read under `ar_read` (migration 343), and then counts its steps by their
 * key. Null for a run the caller cannot see. A function and nothing else: no
 * row is written or moved.
 *
 * `ar_read` sees a run as its thing is seen — the agent its own; a task, an
 * announcement or a file through `exists` over that table under the reader's
 * own policies; a room by `can_see_conversation`. A definer reads those
 * tables past their policies, so each is said here as the policy says it,
 * from the policies as they stand:
 *
 *   task  `o_read`: its project among `visible_projects()`;
 *   post  `o_read` (migration 320): the same, and a draft (`audience`
 *         'author') its author's alone;
 *   file  `o_read` (migration 288): its project visible if it has one, its
 *         room visible if it is in one, its audience — the project, its
 *         author, or the chosen — and a picture held by a document kept
 *         from the reader not seen; and `tok_bound`, restrictive, which
 *         keeps a token bound to projects off a file with no project.
 *
 * Not `visible_projects()` for all three, as `agent_run_place` (migration
 * 399) has it: that was wider than a draft's run and a held file's, and
 * narrower than a run on a room's file, which has no project and was counted
 * as nothing for a reader who sees it. A change to one of those policies is
 * a change here too; `runner.test.ts` holds the cases that differ.
 */
create function agent_run_steps_count(p_run uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select (select count(*)::int from agent_run_step s where s.run_id = r.id)
  from agent_run r
  where r.id = p_run and r.workspace_id = current_workspace() and is_member(r.workspace_id)
    and (r.agent_id = current_actor()
         or case r.object_type::text
              when 'task' then exists (
                select 1 from task t
                where t.id = r.object_id and t.project_id in (select visible_projects()))
              when 'post' then exists (
                select 1 from post p
                where p.id = r.object_id and p.project_id in (select visible_projects())
                  and (p.audience = 'project' or p.author_id = current_actor()))
              when 'file' then exists (
                select 1 from file f
                where f.id = r.object_id
                  and (f.project_id is null or f.project_id in (select visible_projects()))
                  and (f.conversation_id is null or f.conversation_id in (select visible_conversations()))
                  and (f.audience = 'project' or f.author_id = current_actor()
                       or (f.audience = 'chosen' and chosen_for(f.id, f.workspace_id)))
                  and (f.held_by is null or f.author_id = current_actor()
                       or (current_workspace() is not null
                           and not (f.held_by in (select documents_kept_from_me()))))
                  and ((select token_projects()) is null or f.project_id is not null))
              when 'conversation' then can_see_conversation(r.object_id)
              else false
            end)
$$;
revoke all on function agent_run_steps_count(uuid) from public;
grant execute on function agent_run_steps_count(uuid) to tracker_app;
