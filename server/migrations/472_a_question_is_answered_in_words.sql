/*
 * A question is answered in words when none of its choices fits.
 *
 * The same answer on the same row: beside `answer`, the index of a choice,
 * `answer_text`, what the person wrote. An answered question has exactly
 * one of the two; an approval never has words, its choices are what the
 * runner reads. Written once, by the person asking, through
 * `answer_question` — the trigger that keeps an answer once and a
 * person's own now watches the words too.
 *
 * Rows: none rewritten — the column is added empty. Locks: ACCESS
 * EXCLUSIVE on `comment` for the column and the constraint, asked for no
 * longer than three seconds.
 */
set local lock_timeout = '3s';

alter table comment add column answer_text text;

/* 254's shape, with an answer that is a choice or words, never both.
   Checked against every row there is: added unchecked, then validated. */
alter table comment drop constraint comment_question_shape;
alter table comment add constraint comment_question_shape check (
  (choices is null and asked is null and answer is null and answer_text is null
   and answered_by is null and answered_at is null)
  or (
    object_type = 'task' and parent_id is null
    and jsonb_typeof(choices) = 'array'
    and jsonb_array_length(choices) between 2 and 4
    and asked is not null and cardinality(asked) between 1 and 10
    and ((answer is null and answer_text is null and answered_at is null)
         or (answered_at is not null and (answer is null) <> (answer_text is null)
             and (answer is null or (answer >= 0 and answer < jsonb_array_length(choices)))))
  )
) not valid;
alter table comment validate constraint comment_question_shape;

alter table comment add constraint comment_answer_text_shape check (
  answer_text is null or (approval_kind is null and char_length(answer_text) between 1 and 500)
) not valid;
alter table comment validate constraint comment_answer_text_shape;

/*
 * Answering, with a choice or with words — exactly one of `pick` and
 * `said`. Everything else as 374 wrote it: never an agent, a question the
 * asker can read, not an approval, not closed, once. Answers 'done',
 * 'answered', 'closed', 'out_of_range' for a choice that is not one or
 * words that are empty or too long, and 'missing' for anything else.
 */
create function answer_question(q uuid, pick int, said text) returns text
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  q_row comment%rowtype;
  words text := nullif(btrim(said), '');
begin
  if current_actor() is null or exists (select 1 from agent g where g.actor_id = current_actor()) then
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
  update comment set answer = pick, answer_text = words, answered_by = current_actor(), answered_at = now()
   where id = q;
  return 'done';
end $$;
revoke all on function answer_question(uuid, int, text) from public;
grant execute on function answer_question(uuid, int, text) to tracker_app;

/* The press as it was called before, kept for a server still running the
   last build while this one starts: the same function, with a choice. */
create or replace function answer_question(q uuid, pick int) returns text
  language sql security definer set search_path = public, pg_temp
  as $$ select answer_question(q, pick, null::text) $$;

/* 256's trigger, with the words among what is written once. */
create or replace function question_stays_as_asked() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.choices is distinct from old.choices or new.asked is distinct from old.asked
     or new.stops_chain is distinct from old.stops_chain then
    raise exception 'a question keeps its choices and who it asked'
      using errcode = 'check_violation';
  end if;
  if old.answered_at is not null and (
       new.answer is distinct from old.answer
       or new.answer_text is distinct from old.answer_text
       or new.answered_by is distinct from old.answered_by
       or new.answered_at is distinct from old.answered_at) then
    raise exception 'a question is answered once'
      using errcode = 'check_violation';
  end if;
  if old.answered_at is null and new.answered_at is not null and (
       new.answered_by is distinct from current_actor()
       or exists (select 1 from agent g where g.actor_id = current_actor())) then
    raise exception 'a question is answered by the person pressing, never an agent'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger question_stays_as_asked on comment;
create trigger question_stays_as_asked
  before update of choices, asked, answer, answer_text, answered_by, answered_at, stops_chain on comment
  for each row execute function question_stays_as_asked();
