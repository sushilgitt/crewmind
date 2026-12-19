/*
 * A task kept as a template.
 *
 * Not a sixth entity: a row of `task` that carries `template_at`, when it
 * was saved as one, as a document template carries its own (migration
 * 229). Its parts carry it too. It is the plan only: nobody on it, no
 * dates, no repeat, no sprint — so nothing that starts from those (a wake,
 * a repeat's next run, a reminder, the digest, My Tasks) can reach one.
 *
 * Out of sight by the policies themselves: `o_read` and `o_update` on
 * `task` pass a template only to a transaction that asked for templates
 * (`app.templates`, `templates_shown()`). Every query the product already
 * has keeps reading tasks as it did and never meets one; the endpoints
 * that manage templates ask. The two definer reads that run past the
 * policies over any task — `search_tasks` and `may_read` — say it again.
 *
 * And the definers that find a task by its number or by an id somebody
 * else handed them, past the policies: a template takes a number, so a
 * link to `/tasks/<its number>` posted in the project's Slack channel
 * would preview it (`slack_preview`), and an agent's hook could bind its
 * session to one by id (`agent_hook_heard`). Both leave templates out.
 *
 * Rows: none rewritten — the column is added empty. Locks: the whole file
 * is one transaction, and adding the column takes `task`'s access-exclusive
 * lock, held until it commits — so reads and writes of tasks wait for all
 * of it: the constraint's validation and the index's build, each one scan
 * of `task`, and the policies replaced. The constraint's `not valid` then
 * `validate` gains nothing inside that lock; it is a fraction of a second
 * at the service's size, and a deploy's pause for whoever writes a task
 * at that moment.
 */

alter table task add column template_at timestamptz;

/* The plan and nothing that belongs to the next piece of work. */
alter table task add constraint task_template_is_a_plan check (
  template_at is null or (
    cardinality(assignee_ids) = 0
    and due_on is null and starts_on is null
    and starts_at is null and ends_at is null
    and repeat is null and repeat_at is null and repeat_run_at is null
    and cycle_id is null
  )
) not valid;
alter table task validate constraint task_template_is_a_plan;

/* A project's templates, newest first: a handful, read when the new-task
   window opens for it. */
create index task_templates on task (project_id, template_at desc)
  where template_at is not null and deleted_at is null and parent_id is null;

/* Whether this transaction asked to see templates — set by the server's
   `seeTemplates`, unset everywhere else. */
create function templates_shown() returns boolean
language sql stable as $$
  select coalesce(current_setting('app.templates', true), '') = 'on'
$$;
grant execute on function templates_shown() to tracker_app;

drop policy o_read on task;
create policy o_read on task for select using (
  project_id in (select visible_projects())
  and (template_at is null or templates_shown())
);

drop policy o_update on task;
create policy o_update on task for update using (
  project_id in (select visible_projects())
  and (template_at is null or templates_shown())
) with check (true);

/*
 * What holds for every writer, the importer and the seed included:
 *
 * - a row is never made a template, nor a template a task, after it is
 *   written — saving one is a copy, and the original stays as it was;
 * - a template's parts are templates and a task's parts are tasks, so a
 *   step added under the wrong one is refused rather than hidden or shown;
 * - a scratch board's project keeps none: the board's own reads run past
 *   the policies and would draw it as a card.
 */
create function task_template_holds() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  parent_template timestamptz;
begin
  if tg_op = 'UPDATE' and new.template_at is distinct from old.template_at then
    raise exception 'a task is not made a template, nor a template a task' using errcode = '42501';
  end if;
  if new.parent_id is not null then
    select t.template_at into parent_template from task t where t.id = new.parent_id;
    if (parent_template is null) <> (new.template_at is null) then
      raise exception 'a template''s parts are templates, and a task''s parts are tasks' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'INSERT' and new.template_at is not null
     and exists (select 1 from scratch_board b where b.project_id = new.project_id) then
    raise exception 'a board keeps no templates' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger task_template_holds
  before insert or update of template_at, parent_id on task
  for each row execute function task_template_holds();

/* Search: as 120 had it, and no template. */
create or replace function search_tasks(p_q text, p_project uuid)
returns table (id uuid, number int, project_id uuid, title text, created_at timestamptz, snippet text)
language sql stable security definer set search_path = public, pg_temp as $$
  with q as (select '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%' as l)
  select t.id, t.number, t.project_id, t.title, t.created_at,
         case when t.title ilike q.l then null
              else substr(t.said, greatest(1, strpos(lower(t.said), lower(p_q)) - 32), 96) end
  from task t, q
  where t.workspace_id = current_workspace()
    and t.project_id in (select visible_projects())
    and t.deleted_at is null
    and t.template_at is null
    and (t.title ilike q.l or (length(p_q) >= 3 and t.said ilike q.l))
    and (p_project is null or t.project_id = p_project)
  order by t.title ilike q.l desc, t.created_at desc
  limit 20
$$;

/*
 * Whether this person may read the thing — who a note, a mention or a
 * link may reach. As 360 had it, and a template is nobody's to be told
 * about.
 */
create or replace function may_read(p_actor uuid, p_kind object_kind, p_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  asker text := current_setting('app.actor_id', true);
  ws uuid;
  ok boolean := false;
begin
  select coalesce(
    (select workspace_id from task where p_kind = 'task' and id = p_id),
    (select workspace_id from post where p_kind = 'post' and id = p_id),
    (select workspace_id from file where p_kind = 'file' and id = p_id),
    (select workspace_id from event where p_kind = 'event' and id = p_id)
  ) into ws;
  if ws is null or not is_member(ws) or (current_workspace() is not null and ws <> current_workspace()) then
    return false;
  end if;
  perform set_config('app.actor_id', p_actor::text, true);
  begin
    if p_kind = 'task' then
      select exists (
        select 1 from task t
        where t.id = p_id and t.deleted_at is null
          and t.template_at is null
          and t.project_id in (select visible_projects())
      ) into ok;
    elsif p_kind = 'post' then
      select exists (
        select 1 from post x
        where x.id = p_id and x.deleted_at is null
          and x.project_id in (select visible_projects())
          and (x.audience = 'project' or x.author_id = p_actor)
      ) into ok;
    elsif p_kind = 'file' then
      select exists (
        select 1 from file f
        where f.id = p_id and f.deleted_at is null
          and (f.project_id is null or f.project_id in (select visible_projects()))
          and (f.conversation_id is null or f.conversation_id in (select visible_conversations()))
          and (f.audience = 'project' or f.author_id = p_actor
               or (f.audience = 'chosen' and chosen_for(f.id, f.workspace_id)))
          and (f.held_by is null or f.author_id = p_actor or file_held_open(f.held_by))
      ) into ok;
    elsif p_kind = 'event' then
      select exists (
        select 1 from event e
        where e.id = p_id and e.deleted_at is null
          and e.workspace_id = ws
          and e.project_id in (select visible_projects())
      ) into ok;
    end if;
    ok := ok and exists (select 1 from membership m where m.workspace_id = ws
                           and m.actor_id = p_actor and m.deleted_at is null and m.joined_at is not null);
  exception when others then
    perform set_config('app.actor_id', coalesce(asker, ''), true);
    raise;
  end;
  perform set_config('app.actor_id', coalesce(asker, ''), true);
  return ok;
end
$$;

/*
 * A Tuff link posted in a project's Slack channel, previewed there: as 285
 * had it, and a template is no task to preview — it holds a number, and
 * `/tasks/<that number>` would have shown its title, list and words to the
 * whole channel. And `pg_temp` last, as every definer says.
 */
create or replace function slack_preview(p_unfurl uuid, p_ws text, p_project text, p_kind text, p_number int)
returns table (
  kind text, workspace_slug text, project_slug text, project_name text, project_key text,
  number int, title text, list_name text, list_icon text, done boolean, people text, due_on date,
  at timestamptz, said text, file_kind text, content_type text, size_bytes bigint, address text
)
language sql stable security definer set search_path = public, pg_temp as $$
  with here as (
    select p.id, p.name, p.key, p.slug::text as pslug, w.slug::text as wslug, p.description
    from slack_unfurl u
    join slack_connection sc on sc.id = u.connection_id and sc.deleted_at is null and sc.broken_at is null
    join slack_link sl on sl.connection_id = sc.id and sl.workspace_id = sc.workspace_id
      and sl.channel_id = u.channel_id and sl.deleted_at is null and sl.stopped_at is null
    join project p on p.id = sl.project_id and p.workspace_id = sc.workspace_id and p.deleted_at is null
    join workspace w on w.id = sc.workspace_id and w.deleted_at is null
    where u.id = p_unfurl
      and lower(w.slug::text) = lower(p_ws) and lower(p.slug::text) = lower(p_project)
  )
  select 'project', h.wslug, h.pslug, h.name, h.key, null::int, h.name, null, null, false, null, null::date,
         null::timestamptz, h.description, null, null, null::bigint, null
  from here h where p_kind = 'project'
  union all
  select 'task', h.wslug, h.pslug, h.name, h.key, t.number, t.title, tl.name, tl.icon, t.completed_at is not null,
         (select string_agg(a.name, ', ' order by a.name) from actor a where a.id = any(t.assignee_ids) or a.id = t.assignee_id),
         t.due_on, null, t.said, null, null, null, null
  from here h
  join task t on t.project_id = h.id and t.number = p_number and t.parent_id is null and t.deleted_at is null
    and t.template_at is null
  left join task_list tl on tl.id = t.list_id and tl.deleted_at is null
  where p_kind = 'task'
  union all
  select 'post', h.wslug, h.pslug, h.name, h.key, po.number, po.title, null, null, false, a.name, null,
         po.published_at, po.said, null, null, null, null
  from here h
  join post po on po.project_id = h.id and po.number = p_number and po.deleted_at is null
    and po.published_at is not null and po.published_at <= now()
  join actor a on a.id = po.author_id
  where p_kind = 'post'
  union all
  select 'file', h.wslug, h.pslug, h.name, h.key, f.number, f.name, null, null, false, a.name, null,
         coalesce(f.updated_at, f.created_at), f.said,
         case when f.url is not null then 'link' when f.storage_key is not null then 'upload' else 'doc' end,
         f.content_type, f.size_bytes,
         substring(f.url from '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/?#:@]+)')
  from here h
  join file f on f.project_id = h.id and f.number = p_number and f.deleted_at is null and f.conversation_id is null
    and f.audience = 'project'
    and (f.held_by is null or exists (select 1 from file o where o.id = f.held_by and o.audience = 'project'))
    and (f.storage_key is null or f.uploaded_at is not null)
    and (f.body is not null or f.url is not null or f.storage_key is not null)
  join actor a on a.id = f.author_id
  where p_kind = 'file'
$$;

/*
 * An agent's hook, as 451 had it: the task it binds its session to is one
 * it can see and never a template, whose id it could have been handed.
 */
create or replace function agent_hook_heard(
  p_session text, p_machine text, p_cli text, p_cli_version text, p_model text,
  p_bind uuid, p_steps jsonb, p_usage jsonb, p_end boolean, p_kept int)
returns table (task_id uuid, run_id uuid, changed uuid[], counted uuid)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  ws uuid := current_workspace();
  me uuid := current_actor();
  v_by uuid;
  s record;
  v_run uuid;
  v_run_task uuid;
  v_last uuid;
  v_last_task uuid;
  v_last_done timestamptz;
  v_task uuid;
  v_parent_task uuid;
  v_changed uuid[] := '{}';
  v_counted uuid;
  v_spent uuid;
  t record;
  v_held boolean;
  v_stopper uuid;
  v_from timestamptz;
begin
  if ws is null or me is null or not is_member(ws) then
    return;
  end if;
  /* An agent of this workspace, connected, not stopped, and not reached by
     runner — a runner's work already has its window. */
  select g.created_by into v_by from agent g
  where g.actor_id = me and g.workspace_id = ws and g.deleted_at is null and g.stopped_at is null
    and g.reach <> 'runner';
  if not found then
    return;
  end if;
  /* One call of an agent's at a time: its sessions, caps and runs — and a
     person's Stop of it (`agent_stop_work`, `agent_run_stop`) takes the
     same lock, so a run never opens across a Stop being written. */
  perform pg_advisory_xact_lock(hashtext('agent_hook:' || me::text));

  select * into s from agent_hook_session x
  where x.agent_id = me and x.workspace_id = ws and x.session = p_session
  for update;
  if not found then
    /* A hundred sessions an agent at most. Past them the quietest goes —
       one quiet for over an hour, with no run going, no person's stop on
       its task and no subagent of its own heard within the hour: a run, a
       Stop or a parent whose subagents still work, lost with it. A session
       heard within the hour is somebody's terminal, and fifty people's
       worth of new ones must not push it out. With none like that, nothing
       opens. A subagent's key is its parent's and a colon, compared as
       text — `like` would read the `_` a session id may hold as any
       character. */
    if (select count(*) from agent_hook_session x where x.agent_id = me) >= 100 then
      delete from agent_hook_session x
      where x.id = (
        select q.id from agent_hook_session q
        where q.agent_id = me
          and q.heard_at < now() - interval '1 hour'
          and not exists (select 1 from agent_run r where r.id = q.run_id and r.state = 'running')
          and not exists (select 1 from agent_stop a where a.agent_id = me and a.object_id = q.task_id)
          and not exists (
            select 1 from agent_hook_session k
            where k.agent_id = me and starts_with(k.session, q.session || ':')
              and k.heard_at >= now() - interval '1 hour')
        order by q.heard_at, q.id
        limit 1);
      if not found then
        return query select null::uuid, null::uuid, '{}'::uuid[], null::uuid;
        return;
      end if;
    end if;
    insert into agent_hook_session (id, workspace_id, agent_id, session, machine, cli, cli_version, model)
    values (gen_random_uuid(), ws, me, p_session, p_machine, p_cli, p_cli_version, p_model)
    returning * into s;
  else
    update agent_hook_session x
    set machine = p_machine, cli = p_cli, cli_version = coalesce(p_cli_version, x.cli_version),
        model = coalesce(p_model, x.model), heard_at = now()
    where x.id = s.id;
  end if;
  v_task := s.task_id;

  /* A subagent's session is `<session>:<agent>`: a Stop on its parent's
     task holds it as well as one on its own. */
  if strpos(p_session, ':') > 0 then
    select x.task_id into v_parent_task from agent_hook_session x
    where x.agent_id = me and x.workspace_id = ws and x.session = split_part(p_session, ':', 1);
  end if;

  /* Its last run, going or closed since; and its run, while still going. */
  select r.id, r.object_id, r.finished_at into v_last, v_last_task, v_last_done from agent_run r
  where r.id = s.run_id and r.agent_id = me and r.via = 'hooks';
  select r.id, r.object_id into v_run, v_run_task from agent_run r
  where r.id = v_last and r.state = 'running';

  /* A run going where it may no longer be: a person's stop written there
     ends it stopped, with who — and for a subagent a stop on its parent's
     task as well, with whoever stopped the parent, since the Stop holds
     the subagent from then on and a run left going would say it still
     works; the agent taken off the project, or the task out of its sight,
     ends it done. */
  if v_run is not null then
    select a.stopped_by into v_stopper from agent_stop a
    where a.agent_id = me and a.object_id in (v_run_task, v_parent_task)
    order by (a.object_id = v_run_task) desc
    limit 1;
    if found then
      update agent_run set state = 'stopped', finished_at = now(), stopped_by = v_stopper, stop_asked_at = now()
      where id = v_run and state = 'running';
      v_changed := v_changed || v_run;
      v_run := null;
    elsif not exists (
      select 1 from task tk
      where tk.id = v_run_task and tk.workspace_id = ws and tk.deleted_at is null
        and tk.project_id in (select visible_projects())
        and exists (select 1 from project_member pm
                    where pm.project_id = tk.project_id and pm.actor_id = me and pm.deleted_at is null)) then
      update agent_run set state = 'done', finished_at = now() where id = v_run and state = 'running';
      v_changed := v_changed || v_run;
      v_run := null;
    end if;
  end if;

  /* Which task: one it can see, on one of its projects, not in the bin. */
  if p_bind is not null then
    select tk.id, tk.project_id, tk.title, tk.number, pr.key, pr.slug, w.slug::text as ws_slug into t
    from task tk join project pr on pr.id = tk.project_id join workspace w on w.id = tk.workspace_id
    where tk.id = p_bind and tk.workspace_id = ws and tk.deleted_at is null
      and tk.template_at is null
      and tk.project_id in (select visible_projects())
      and exists (select 1 from project_member pm
                  where pm.project_id = tk.project_id and pm.actor_id = me and pm.deleted_at is null);
    /* Stopped on its task, it stays there: another task's bind moves
       nothing, and the Stop goes on being its answer. */
    if found and (v_task is null or v_task = t.id
                  or not exists (select 1 from agent_stop a where a.agent_id = me and a.object_id = v_task)) then
      /* At another task now: the run on the last one is done. */
      if v_run is not null and v_run_task <> t.id then
        update agent_run set state = 'done', finished_at = now() where id = v_run and state = 'running';
        v_changed := v_changed || v_run;
        v_run := null;
      end if;
      v_task := t.id;
      v_held := exists (select 1 from agent_stop a where a.agent_id = me and a.object_id in (t.id, v_parent_task));
      /* A run opens unless a person stopped it there, and within its caps:
         twenty going at once and sixty opened an hour an agent. */
      if v_run is null and not v_held
         and (select count(*) from agent_run r where r.agent_id = me and r.via = 'hooks' and r.state = 'running') < 20
         and (select count(*) from agent_run r
              where r.agent_id = me and r.via = 'hooks' and r.queued_at > now() - interval '1 hour') < 60 then
        /* Started when its first step kept was taken: reading the task
           before saying so is the start of the work. And what its turns
           spent before it, waiting on the session, is the run's. */
        select least(now(), min(h.at)) into v_from from agent_hook_step h
        where h.session_id = s.id and agent_hook_kept(h.came_at);
        insert into agent_run (id, workspace_id, agent_id, project_id, object_type, object_id, reason, via,
                               by_id, handle, title, path, state, queued_at, started_at,
                               machine, cli, cli_version, model,
                               tokens_input, tokens_output, tokens_cache_read, tokens_cache_write, cost_usd)
        values (gen_random_uuid(), ws, me, t.project_id, 'task', t.id, 'self', 'hooks',
                v_by, t.key || '-' || t.number, t.title, '/' || t.ws_slug || '/' || t.slug || '/tasks/' || t.number,
                'running', coalesce(v_from, now()), coalesce(v_from, now()),
                p_machine, p_cli, coalesce(p_cli_version, s.cli_version), coalesce(p_model, s.model),
                nullif(s.tokens_input, 0), nullif(s.tokens_output, 0), nullif(s.tokens_cache_read, 0),
                nullif(s.tokens_cache_write, 0), s.cost_usd)
        returning id into v_run;
        v_changed := v_changed || v_run;
        if s.tokens_input + s.tokens_output + s.tokens_cache_read + s.tokens_cache_write > 0 or s.cost_usd > 0 then
          v_counted := v_run;
        end if;
        update agent_hook_session x
        set tokens_input = 0, tokens_output = 0, tokens_cache_read = 0, tokens_cache_write = 0, cost_usd = null
        where x.id = s.id;
        /* Numbered from one in the run, in the order they came. */
        insert into agent_run_step (run_id, workspace_id, seq, kind, title, detail, at, tool, act, path)
        select v_run, ws, (row_number() over (order by h.seq))::int, h.kind, h.title, h.detail, h.at, h.tool, h.act, h.path
        from agent_hook_step h
        where h.session_id = s.id and agent_hook_kept(h.came_at);
        delete from agent_hook_step h where h.session_id = s.id;
      end if;
    end if;
  end if;

  /* The steps: to the run going, numbered after its last; dropped while a
     person's stop holds on its task (or its parent's); kept for five
     minutes otherwise, under the session alone. */
  if jsonb_array_length(coalesce(p_steps, '[]'::jsonb)) > 0 then
    if v_run is not null then
      insert into agent_run_step (run_id, workspace_id, seq, kind, title, detail, at, tool, act, path)
      select v_run, ws,
             coalesce((select max(z.seq) from agent_run_step z where z.run_id = v_run), 0) + e.n::int,
             x.kind, x.title, x.detail,
             greatest(r.started_at, least(coalesce(x.at, now()), now())), x.tool, x.act, x.path
      from jsonb_array_elements(p_steps) with ordinality as e(v, n)
      cross join lateral jsonb_to_record(e.v)
        as x(kind text, title text, detail text, at timestamptz, tool text, act text, path text)
      join agent_run r on r.id = v_run;
      delete from agent_run_step
      where agent_run_step.run_id = v_run and seq < (
        select z.seq from agent_run_step z where z.run_id = v_run order by z.seq desc offset p_kept - 1 limit 1);
    elsif not exists (select 1 from agent_stop a where a.agent_id = me and a.object_id in (v_task, v_parent_task)) then
      insert into agent_hook_step (session_id, workspace_id, seq, kind, title, detail, at, tool, act, path)
      select s.id, ws,
             coalesce((select max(z.seq) from agent_hook_step z where z.session_id = s.id), 0) + e.n::int,
             x.kind, x.title, x.detail,
             greatest(now() - interval '5 minutes', least(coalesce(x.at, now()), now())), x.tool, x.act, x.path
      from jsonb_array_elements(p_steps) with ordinality as e(v, n)
      cross join lateral jsonb_to_record(e.v)
        as x(kind text, title text, detail text, at timestamptz, tool text, act text, path text);
      delete from agent_hook_step
      where session_id = s.id and seq < (
        select z.seq from agent_hook_step z where z.session_id = s.id order by z.seq desc offset p_kept - 1 limit 1);
    end if;
  end if;

  /* What the turn spent: to the run going; or to its last run on the task
     it is still at when that closed within ten minutes — a Stop, three
     quiet minutes, or this very call, which read it still going — since
     the turn was spent there; or else kept on the session for the run its
     next bind opens. A
     run closed long ago is somebody's finished account, read and perhaps
     paid for: a turn an hour on is new work, not more of it. And the model
     it said. */
  v_spent := coalesce(v_run, case when v_last_task = v_task and coalesce(v_last_done, now()) > now() - interval '10 minutes' then v_last end);
  if p_usage is not null and v_spent is null then
    update agent_hook_session x set
      tokens_input = x.tokens_input + coalesce((p_usage->>'input')::bigint, 0),
      tokens_output = x.tokens_output + coalesce((p_usage->>'output')::bigint, 0),
      tokens_cache_read = x.tokens_cache_read + coalesce((p_usage->>'cache_read')::bigint, 0),
      tokens_cache_write = x.tokens_cache_write + coalesce((p_usage->>'cache_write')::bigint, 0),
      cost_usd = case when p_usage->>'cost_usd' is null then x.cost_usd
                      else least(coalesce(x.cost_usd, 0) + (p_usage->>'cost_usd')::numeric, 99999999) end
    where x.id = s.id;
  elsif v_spent is not null and (p_usage is not null or (p_model is not null and v_spent = v_run)) then
    update agent_run r set
      model = case when r.id = v_run then coalesce(p_model, r.model) else r.model end,
      tokens_input = case when p_usage is null then r.tokens_input
                          else coalesce(r.tokens_input, 0) + coalesce((p_usage->>'input')::bigint, 0) end,
      tokens_output = case when p_usage is null then r.tokens_output
                           else coalesce(r.tokens_output, 0) + coalesce((p_usage->>'output')::bigint, 0) end,
      tokens_cache_read = case when p_usage is null then r.tokens_cache_read
                               else coalesce(r.tokens_cache_read, 0) + coalesce((p_usage->>'cache_read')::bigint, 0) end,
      tokens_cache_write = case when p_usage is null then r.tokens_cache_write
                                else coalesce(r.tokens_cache_write, 0) + coalesce((p_usage->>'cache_write')::bigint, 0) end,
      cost_usd = case when p_usage is null or p_usage->>'cost_usd' is null then r.cost_usd
                      else least(coalesce(r.cost_usd, 0) + (p_usage->>'cost_usd')::numeric, 99999999) end
    where r.id = v_spent;
    if p_usage is not null then
      v_counted := v_spent;
    end if;
  end if;

  /* The session ended: its run is done. */
  if p_end and v_run is not null then
    update agent_run set state = 'done', finished_at = now() where id = v_run and state = 'running';
    v_changed := v_changed || v_run;
  end if;

  /* Its last run on its task stays named, going or not, for the usage of
     the turn that ends after it closed. */
  update agent_hook_session x
  set task_id = v_task, run_id = coalesce(v_run, case when v_last_task = v_task then v_last end)
  where x.id = s.id;
  return query select v_task, case when p_end then null else v_run end, v_changed, v_counted;
end $$;
