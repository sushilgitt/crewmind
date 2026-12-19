/*
 * An agent asks before it does something that cannot be taken back.
 *
 * An approval is a question (migration 254) whose choices are the
 * server's — Approve, Approve always, Deny — with a kind, a line saying
 * what, and optionally what exactly (`ref`). Answered only by whoever
 * connected the agent or runs the project, in person (`answer_approval`).
 * Approve always writes a standing approval (`agent_allow`): this agent,
 * this project, this kind. A run of the agent's runner takes what it may
 * do from the approvals pressed on its task, each used once
 * (`approvals_for_run`).
 *
 * And for every question: the agent that asked may close it, and asking
 * the same kind again on the same task replaces the older one
 * (`closed_at`, `closed_by`, `closed_why`).
 */

/* ------------------------------------------------------------ the columns */

alter table comment add column approval_kind text;
alter table comment add column approval_what text;
alter table comment add column approval_ref text;
alter table comment add column closed_at timestamptz;
alter table comment add column closed_by uuid references actor(id) on delete set null;
alter table comment add column closed_why text;

/* The choices an approval of this kind carries: the server's, in this
   order, none recommended — no Approve always for a push or a merge. */
create function approval_choices(p_kind text) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select case when p_kind in ('git.push', 'github.merge')
    then '[{"label": "Approve", "recommended": false}, {"label": "Deny", "recommended": false}]'::jsonb
    else '[{"label": "Approve", "recommended": false}, {"label": "Approve always", "recommended": false}, {"label": "Deny", "recommended": false}]'::jsonb
  end
$$;
grant execute on function approval_choices(text) to tracker_app;

/* What the answer pressed means: approve, always, deny — or null. */
create function approval_meaning(p_choices jsonb, p_answer int) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case p_choices -> p_answer ->> 'label'
    when 'Approve' then 'approve' when 'Approve always' then 'always' when 'Deny' then 'deny' end
$$;
grant execute on function approval_meaning(jsonb, int) to tracker_app;

alter table comment add constraint comment_approval_shape check (
  (approval_kind is null and approval_what is null and approval_ref is null)
  or (
    choices is not null
    and char_length(approval_kind) <= 60
    and approval_kind ~ '^[a-z][a-z0-9_-]{0,29}(\.[a-z0-9_-]{1,30}){0,3}$'
    and approval_what is not null and char_length(approval_what) between 1 and 200
    and (approval_ref is null or approval_ref ~ '^[A-Za-z0-9._/:@+-]{1,100}$')
    and choices = approval_choices(approval_kind)
  )
);

alter table comment add constraint comment_closed_shape check (
  ((closed_at is null) = (closed_why is null))
  and (closed_why is null or closed_why in ('replaced', 'closed'))
  and (closed_at is null or (choices is not null and answered_at is null))
);

/* ----------------------------------------------- the standing approvals */

create table agent_allow (
  id uuid primary key,
  workspace_id uuid not null references workspace(id) on delete cascade,
  agent_id uuid not null references actor(id) on delete cascade,
  project_id uuid not null references project(id) on delete cascade,
  kind text not null check (
    char_length(kind) <= 60 and kind ~ '^[a-z][a-z0-9_-]{0,29}(\.[a-z0-9_-]{1,30}){0,3}$'
    /* Every push and every merge is a press of its own. */
    and kind not in ('git.push', 'github.merge')),
  made_by uuid references actor(id) on delete set null,
  made_at timestamptz not null default now(),
  /* The question whose Approve always made it. */
  question_id uuid references comment(id) on delete set null,
  taken_back_at timestamptz,
  taken_back_by uuid references actor(id) on delete set null
);
/* One live for an agent, a project and a kind. */
create unique index agent_allow_one on agent_allow (agent_id, project_id, kind) where taken_back_at is null;
create index agent_allow_by_agent on agent_allow (agent_id, made_at desc) where taken_back_at is null;

/* The comment it answered at once, and the run that used it. */
alter table comment add column approval_allow uuid references agent_allow(id) on delete set null;
alter table comment add column approval_used_by uuid references agent_run(id) on delete set null;
alter table comment add column approval_used_at timestamptz;
alter table comment add constraint comment_approval_used check (
  (approval_kind is not null or (approval_allow is null and approval_used_by is null and approval_used_at is null))
  and (approval_used_at is null or answered_at is not null)
);

/*
 * Whether the person asking may answer this agent's approvals in this
 * project: whoever connected it (`agent_may_be_managed`), or whoever runs
 * the project — the owner, `manage` (`manages_project`). Never an agent,
 * never a tool's request. The floor under `approval.answer` in `can()`.
 */
create function may_answer_approval(p_agent uuid, p_project uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select current_actor() is not null
    and not via_tool()
    and not exists (select 1 from agent g where g.actor_id = current_actor())
    and (agent_may_be_managed(p_agent) or manages_project(p_project))
$$;
revoke all on function may_answer_approval(uuid, uuid) from public;
grant execute on function may_answer_approval(uuid, uuid) to tracker_app;

alter table agent_allow enable row level security;
/* Read by the agent itself, and by whoever may answer its approvals there. */
create policy aa_read on agent_allow for select to tracker_app using (
  workspace_id = current_workspace() and is_member(workspace_id)
  and (agent_id = current_actor() or may_answer_approval(agent_id, project_id)));
grant select on agent_allow to tracker_app;
/* Written only by the definers below. */

/* ------------------------------------------------- what stays as asked */

/*
 * An approval keeps what it asked — its words, kind, what and ref — and
 * the standing approval that answered it. A run's use of it is written
 * once, by the agent that asked, naming its own run on the same task that
 * is going, and only of one approved. A question is closed once, by the
 * agent that asked, while nobody has answered it.
 */
create function approval_stays_as_asked() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.approval_kind is not null and (
       new.body is distinct from old.body
       or new.approval_kind is distinct from old.approval_kind
       or new.approval_what is distinct from old.approval_what
       or new.approval_ref is distinct from old.approval_ref
       or new.approval_allow is distinct from old.approval_allow) then
    raise exception 'an approval keeps what it asked'
      using errcode = 'check_violation';
  end if;
  if old.approval_kind is null and new.approval_kind is not null then
    raise exception 'a comment does not become an approval'
      using errcode = 'check_violation';
  end if;
  if new.approval_used_by is distinct from old.approval_used_by
     or new.approval_used_at is distinct from old.approval_used_at then
    if old.approval_used_at is not null
       or new.approval_used_by is null or new.approval_used_at is null
       or current_actor() is distinct from old.author_id
       or approval_meaning(old.choices, old.answer) not in ('approve', 'always')
       or old.closed_at is not null
       or not exists (
         select 1 from agent_run r
         where r.id = new.approval_used_by and r.agent_id = old.author_id
           and r.object_type = 'task' and r.object_id = old.object_id and r.state = 'running') then
      raise exception 'an approval is used once, by a run of the agent that asked, on its task'
        using errcode = 'check_violation';
    end if;
  end if;
  if new.closed_at is distinct from old.closed_at
     or new.closed_by is distinct from old.closed_by
     or new.closed_why is distinct from old.closed_why then
    if old.closed_at is not null or old.answered_at is not null
       or current_actor() is distinct from old.author_id
       or new.closed_by is distinct from old.author_id then
      raise exception 'a question is closed once, by whoever asked it, before it is answered'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger approval_stays_as_asked
  before update on comment
  for each row
  when (old.choices is not null or new.approval_kind is not null)
  execute function approval_stays_as_asked();

/*
 * A question is born open — but for an approval a standing approval
 * answers at once: then it names that standing approval, live, of the
 * same agent, project and kind, its answer is Approve, and nobody pressed
 * it. Nothing else is written answered, used or closed.
 */
create function approval_born_answered() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.closed_at is not null or new.approval_used_at is not null or new.approval_used_by is not null then
    raise exception 'a question is born open'
      using errcode = 'check_violation';
  end if;
  if new.answered_at is null and new.answer is null and new.answered_by is null and new.approval_allow is null then
    return new;
  end if;
  if new.approval_kind is null or new.approval_allow is null or new.answered_by is not null
     or approval_meaning(new.choices, new.answer) is distinct from 'approve'
     or not exists (
       select 1 from agent_allow a
       where a.id = new.approval_allow and a.taken_back_at is null
         and a.agent_id = new.author_id and a.project_id = new.project_id
         and a.kind = new.approval_kind and a.workspace_id = new.workspace_id) then
    raise exception 'a question is answered by a press, or at once by a standing approval of its agent, project and kind'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger approval_born_answered
  before insert on comment
  for each row
  when (new.choices is not null)
  execute function approval_born_answered();

/* -------------------------------------------------------------- answering */

/*
 * An ordinary question's answer: not an approval's, and not one closed.
 * As migration 256's, with those two.
 */
create or replace function answer_question(q uuid, pick int) returns text
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  q_row comment%rowtype;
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
  if pick < 0 or pick >= jsonb_array_length(q_row.choices) then
    return 'out_of_range';
  end if;
  update comment set answer = pick, answered_by = current_actor(), answered_at = now()
   where id = q;
  return 'done';
end $$;

/*
 * An approval answered — a person's press, by whoever connected the agent
 * or runs the project. Approve always writes the standing approval in the
 * same statement. The application has asked `can()` first.
 *
 * Answers 'done', 'answered', 'closed', 'out_of_range', 'forbidden' for
 * somebody who may see it and not answer it, and 'missing' for anything
 * else.
 */
create function answer_approval(q uuid, pick int) returns text
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  q_row comment%rowtype;
begin
  if current_actor() is null or via_tool() or exists (select 1 from agent g where g.actor_id = current_actor()) then
    return 'missing';
  end if;
  select c.* into q_row from comment c
   where c.id = q and c.deleted_at is null and c.approval_kind is not null
     and c.object_type = 'task'
     and (current_workspace() is null or c.workspace_id = current_workspace())
     and c.project_id in (select visible_projects())
     and exists (select 1 from task t where t.id = c.object_id and t.deleted_at is null
                   and t.project_id in (select visible_projects()))
   for update;
  if not found then
    return 'missing';
  end if;
  if not may_answer_approval(q_row.author_id, q_row.project_id) then
    return 'forbidden';
  end if;
  if q_row.answered_at is not null then
    return 'answered';
  end if;
  if q_row.closed_at is not null then
    return 'closed';
  end if;
  if pick < 0 or pick >= jsonb_array_length(q_row.choices) then
    return 'out_of_range';
  end if;
  update comment set answer = pick, answered_by = current_actor(), answered_at = now()
   where id = q;
  if approval_meaning(q_row.choices, pick) = 'always' then
    insert into agent_allow (id, workspace_id, agent_id, project_id, kind, made_by, question_id)
    values (gen_random_uuid(), q_row.workspace_id, q_row.author_id, q_row.project_id,
            q_row.approval_kind, current_actor(), q)
    on conflict (agent_id, project_id, kind) where taken_back_at is null do nothing;
  end if;
  return 'done';
end $$;
revoke all on function answer_approval(uuid, int) from public;
grant execute on function answer_approval(uuid, int) to tracker_app;

/* Taking a standing approval back: whoever may answer the agent's
   approvals there, in person. Answers 'done', 'gone' or 'missing'. */
create function take_back_allow(p_id uuid) returns text
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  a_row agent_allow%rowtype;
begin
  select a.* into a_row from agent_allow a
   where a.id = p_id and a.workspace_id = current_workspace()
     and a.project_id in (select visible_projects())
   for update;
  if not found or not may_answer_approval(a_row.agent_id, a_row.project_id) then
    return 'missing';
  end if;
  if a_row.taken_back_at is not null then
    return 'gone';
  end if;
  update agent_allow set taken_back_at = now(), taken_back_by = current_actor() where id = p_id;
  return 'done';
end $$;
revoke all on function take_back_allow(uuid) from public;
grant execute on function take_back_allow(uuid) to tracker_app;

/* ----------------------------------------------------- what a run may do */

/*
 * What a run of the agent's runner may do that the runner otherwise
 * refuses: the kinds of `held` that a person approved on this run's task,
 * asked by this agent, not closed and not used before — used now, by this
 * run — and those a standing approval holds for this agent in the run's
 * project. Asked by the agent, of its own run, while it is going.
 */
create function approvals_for_run(p_run uuid, p_held text[]) returns text[]
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  r_row agent_run%rowtype;
  kinds text[];
begin
  select r.* into r_row from agent_run r
   where r.id = p_run and r.agent_id = current_actor() and r.workspace_id = current_workspace()
     and r.state = 'running' and agent_is_runner(r.agent_id);
  if not found then
    return '{}';
  end if;
  with used as (
    update comment c set approval_used_by = r_row.id, approval_used_at = now()
     where r_row.object_type = 'task'
       and c.object_type = 'task' and c.object_id = r_row.object_id
       and c.workspace_id = r_row.workspace_id
       and c.author_id = r_row.agent_id
       and c.approval_kind = any (p_held)
       and c.answered_at is not null and c.approval_used_at is null
       and c.closed_at is null and c.deleted_at is null
       and approval_meaning(c.choices, c.answer) in ('approve', 'always')
       and exists (select 1 from task t where t.id = c.object_id and t.deleted_at is null)
    returning c.approval_kind
  )
  select coalesce(array_agg(distinct k order by k), '{}') into kinds from (
    select approval_kind as k from used
    union
    select a.kind from agent_allow a
     where r_row.project_id is not null and a.agent_id = r_row.agent_id
       and a.project_id = r_row.project_id and a.workspace_id = r_row.workspace_id
       and a.taken_back_at is null and a.kind = any (p_held)
  ) s;
  return kinds;
end $$;
revoke all on function approvals_for_run(uuid, text[]) from public;
grant execute on function approvals_for_run(uuid, text[]) to tracker_app;

/* An agent's open approvals of a kind on a task — asked again replaces. */
create index comment_open_approvals on comment (object_id, author_id, approval_kind)
  where approval_kind is not null and answered_at is null and closed_at is null and deleted_at is null;

/* Who allowed it, and when — said on every approval a standing one
   answered, to whoever can read the approval: the row itself is read only
   by the agent and whoever may take it back. */
create function allow_made(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('by_name', a.name, 'at', w.made_at)
  from agent_allow w left join actor a on a.id = w.made_by
  where w.id = p_id and w.workspace_id = current_workspace() and is_member(w.workspace_id)
$$;
revoke all on function allow_made(uuid) from public;
grant execute on function allow_made(uuid) to tracker_app;
