/*
 * An agent has instructions of its own, and they travel with every task it
 * is given beside the project's instructions and skills,
 * and
 * "What agents are told".
 *
 * 1. `agent.instructions`: how this agent works — a role, plain text with
 *    Markdown, up to 4 000 characters, or none.
 *
 * 2. `agent_instruct(agent, text)`: the one way to write them. Whoever
 *    manages the agent, asked again on the row (`agent_may_be_managed`, as
 *    every other change to an agent), which is never an agent itself: an
 *    agent does not rewrite what it is told.
 *
 * 3. `agent_brief(agent, kind, id)`: what an agent woken about a thing is
 *    told — its own instructions, and the project's first document for
 *    agents and its skills, each with where it opens. Not anybody's to
 *    call: the trigger below asks it, and `my_agent_brief` asks it for the
 *    agent asking, which is how a runner's claim reads it.
 *
 * 4. `agent_delivery_brief`: a wake queued for an agent's own webhook
 *    (`agent.assigned`, `agent.mentioned`) carries that brief in its
 *    payload, added as the row is written — so what is signed is what is
 *    kept and what is sent. A trigger of its own on `webhook_delivery`
 *    rather than one more change to `agent_hears`, which queues the wake
 *    and which other work changes too. Only a delivery to the agent's own
 *    webhook: a workspace's webhook is never told an agent's instructions.
 *
 * Rows: none rewritten — the new column has no default. Locks: ACCESS
 * EXCLUSIVE on `agent` for the column, and SHARE ROW EXCLUSIVE on
 * `webhook_delivery` for the trigger, until this file commits.
 */

set local lock_timeout = '3s';

/* ------------------------------------------------------ 1. instructions */

alter table agent add column instructions text
  check (instructions is null or char_length(instructions) between 1 and 4000);

/* ----------------------------------------------------------- 2. writing */

create function agent_instruct(p_agent uuid, p_text text) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not agent_may_be_managed(p_agent) then
    return false;
  end if;
  update agent set instructions = nullif(btrim(p_text), '') where actor_id = p_agent;
  return true;
end $$;
revoke all on function agent_instruct(uuid, text) from public;
grant execute on function agent_instruct(uuid, text) to tracker_app;

/* ------------------------------------------------------------- 3. brief */

/* The project of the thing, the agent on it, its first document for agents
   and its skills (`agent_docs`, migration 390), and the agent's own words.
   The documents only where the agent is on the project: a room outside
   every project, or a project it has left, tells it its own words alone. */
create function agent_brief(p_agent uuid, p_kind text, p_object uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  project uuid;
  ws text;
  slug text;
  words text;
  docs jsonb := '[]'::jsonb;
begin
  select g.instructions into words from agent g where g.actor_id = p_agent and g.deleted_at is null;
  project := case p_kind
    when 'task' then (select t.project_id from task t where t.id = p_object)
    when 'post' then (select p.project_id from post p where p.id = p_object)
    when 'file' then (select f.project_id from file f where f.id = p_object)
    when 'conversation' then (select c.project_id from conversation c where c.id = p_object)
  end;
  if project is not null and exists (
    select 1 from project_member pm
    where pm.project_id = project and pm.actor_id = p_agent and pm.deleted_at is null) then
    select w.slug::text, pr.slug::text into ws, slug
    from project pr join workspace w on w.id = pr.workspace_id where pr.id = project;
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', d.id, 'number', d.number, 'name', d.name, 'about', d.about, 'main', d.main,
             'path', '/' || ws || '/' || slug || '/files/' || d.number)), '[]'::jsonb)
      into docs
    from agent_docs(project) d;
  end if;
  return jsonb_build_object(
    'instructions', words,
    'for_agents', (select e - 'about' - 'main' from jsonb_array_elements(docs) e where (e->>'main')::boolean limit 1),
    'agent_skills', coalesce((select jsonb_agg(e - 'main') from jsonb_array_elements(docs) e where not (e->>'main')::boolean), '[]'::jsonb));
end $$;
revoke all on function agent_brief(uuid, text, uuid) from public;

/* The same, asked by an agent of itself — the runner's claim. Only ever the
   one asking: nobody reads another agent's brief through this. */
create function my_agent_brief(p_kind text, p_object uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select agent_brief(g.actor_id, p_kind, p_object)
  from agent g
  where g.actor_id = current_actor() and g.workspace_id = current_workspace() and g.deleted_at is null
$$;
revoke all on function my_agent_brief(text, uuid) from public;
grant execute on function my_agent_brief(text, uuid) to tracker_app;

/* -------------------------------------------------- 4. with every wake */

create function agent_delivery_brief() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  said_agent uuid;
  said_object uuid;
begin
  begin
    said_agent := (new.payload->>'agent_id')::uuid;
    said_object := (new.payload->>'object_id')::uuid;
  exception when others then
    return new;
  end;
  if said_agent is null or said_object is null or not exists (
    select 1 from webhook w where w.id = new.webhook_id and w.agent_id = said_agent) then
    return new;
  end if;
  new.payload := new.payload || agent_brief(said_agent, new.payload->>'object_type', said_object);
  return new;
end $$;
revoke all on function agent_delivery_brief() from public;

create trigger agent_delivery_brief
  before insert on webhook_delivery
  for each row when (new.event in ('agent.assigned', 'agent.mentioned'))
  execute function agent_delivery_brief();
