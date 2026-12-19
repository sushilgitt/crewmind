/*
 * What the independent review of answers in words found.
 * Migration 472 is applied where it runs, so what changes in it is
 * changed here.
 *
 * - An answer in words is the person's own words, not one of the agent's
 *   choices, so it reaches the agent as work does: only from somebody it
 *   takes work from (`agent_takes_from`).
 *   Anybody else who may answer still presses a choice. 'not_taking'.
 * - Never a tool's request (`via_tool()`), as `answer_approval` asks: the
 *   endpoint already refuses every token, and this says it again under it.
 *
 * Rows: none. Locks: none beyond replacing the function.
 */
create or replace function answer_question(q uuid, pick int, said text) returns text
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  q_row comment%rowtype;
  words text := nullif(btrim(said), '');
begin
  if current_actor() is null or via_tool() or exists (select 1 from agent g where g.actor_id = current_actor()) then
    return 'missing';
  end if;
  select c.* into q_row from comment c
   where c.id = q and c.deleted_at is null and c.choices is not null
     and c.approval_kind is null
     and c.object_type = 'task'
     and (current_workspace() is null or c.workspace_id = current_workspace())
     and c.project_id in (select visible_projects())
     and exists (select 1 from task t where t.id = c.object_id and t.deleted_at is null
                   and t.project_id in (select visible_projects()))
   for update;
  if not found then
    return 'missing';
  end if;
  if q_row.answered_at is not null then
    return 'answered';
  end if;
  if q_row.closed_at is not null then
    return 'closed';
  end if;
  if (pick is null) = (words is null) then
    return 'out_of_range';
  end if;
  if pick is not null and (pick < 0 or pick >= jsonb_array_length(q_row.choices)) then
    return 'out_of_range';
  end if;
  if words is not null and char_length(words) > 500 then
    return 'out_of_range';
  end if;
  if words is not null and not agent_takes_from(q_row.author_id, current_actor()) then
    return 'not_taking';
  end if;
  update comment set answer = pick, answer_text = words, answered_by = current_actor(), answered_at = now()
   where id = q;
  return 'done';
end $$;
