import { Hono, type Context } from 'hono'
import { withActor, type Tx } from '../db.js'
import { allowIn, type AuthContext } from '../auth/context.js'
import { faced } from '../storage.js'
import { publishTo } from '../realtime.js'
import { forbidden, missing } from './objects.js'

type Vars = { ctx: AuthContext }
export const seen = new Hono<{ Variables: Vars }>()

/**
 * Seen by, on an announcement and a written document.
 *
 * A mark is the screen's press (`POST …/seen`), sent when the thing is drawn
 * in front of somebody, never a read: the web reads both ahead under the
 * pointer, and MCP and a person's token read them for tools. One per person,
 * the first time; again, it writes nothing and says nothing.
 *
 * The lists are the reader's to see wherever the thing is (the marks'
 * own policy asks for the post or the file under its `o_read`), and every
 * name in them is asked again whether that person may read it —
 * `may_read`, the question a mention asks before it tells anybody — so a
 * document kept to three of a project's twelve counts three.
 */
const KINDS = {
  post: {
    action: 'post.seen',
    table: 'post_seen',
    key: 'post_id',
    find: (tx: Tx, id: string) => tx<Thing[]>`
      select project_id, author_id, audience, true as written
      from post where id = ${id} and deleted_at is null`,
  },
  file: {
    action: 'file.seen',
    table: 'file_seen',
    key: 'file_id',
    /* A written document of a project: no bytes, no address, a body. An
       upload, a link, a folder or a file sent in a room is marked by
       nobody. */
    find: (tx: Tx, id: string) => tx<Thing[]>`
      select project_id, author_id, audience,
             (project_id is not null and conversation_id is null and storage_key is null
              and url is null and body is not null) as written
      from file where id = ${id} and deleted_at is null`,
  },
} as const
export type SeenKind = keyof typeof KINDS

/** What a mark asks of the thing, found as the reader. */
export type Thing = { project_id: string | null; author_id: string; audience: string; written: boolean }

type Person = { actor_id: string; name: string; avatar_url: string | null; seen_at?: string }
export type Seen = { by: Person[]; not_yet: Person[] }

/** Whether anything is marked on it at all: a published written thing of a project. */
const marked = (t: Thing) => t.written && t.audience !== 'author' && t.project_id !== null

/**
 * Who may read it, and which of them have seen it — null where nothing is
 * marked (a draft, an upload). `everyone` is the people asked, for whom a
 * new mark is said; the author is in neither list.
 */
async function people(tx: Tx, ctx: AuthContext, kind: SeenKind, id: string, t: Thing): Promise<{ seen: Seen; everyone: string[] } | null> {
  if (!marked(t)) return null
  const k = KINDS[kind]
  /* The project's people, a document's chosen people (the owner can be one
     without being on the project), and whoever left a mark (the owner,
     again) — each still in the workspace, a person, not its author, and
     allowed to read it now. */
  const rows = await tx<{ actor_id: string; name: string; avatar_key: string | null; seen_at: Date | null }[]>`
    with asked as (
      select pm.actor_id from project_member pm
      where pm.workspace_id = ${ctx.workspaceId} and pm.project_id = ${t.project_id} and pm.deleted_at is null
      union
      select r.actor_id from file_reader r
      where ${kind === 'file'} and r.workspace_id = ${ctx.workspaceId} and r.file_id = ${id}
      union
      select s.actor_id from ${tx(k.table)} s
      where s.workspace_id = ${ctx.workspaceId} and ${tx(`s.${k.key}`)} = ${id}
    )
    select a.id as actor_id, a.name, a.avatar_key, s.seen_at
    from asked q
    join actor a on a.id = q.actor_id
    join membership m on m.workspace_id = ${ctx.workspaceId} and m.actor_id = q.actor_id
      and m.deleted_at is null and m.joined_at is not null
    left join ${tx(k.table)} s on s.workspace_id = ${ctx.workspaceId} and ${tx(`s.${k.key}`)} = ${id}
      and s.actor_id = q.actor_id
    where q.actor_id <> ${t.author_id}
      and not exists (select 1 from agent g where g.actor_id = q.actor_id)
      and may_read(q.actor_id, ${kind}::object_kind, ${id})`
  const face = (r: (typeof rows)[number]): Person => faced({ actor_id: r.actor_id, name: r.name, avatar_key: r.avatar_key })
  /* Ordered here rather than by the database, whose collation is not the
     same on every machine. */
  const by = rows
    .filter((r) => r.seen_at)
    .sort((a, b) => a.seen_at!.getTime() - b.seen_at!.getTime() || a.actor_id.localeCompare(b.actor_id))
    .map((r) => ({ ...face(r), seen_at: r.seen_at!.toISOString() }))
  const not_yet = rows
    .filter((r) => !r.seen_at)
    .sort((a, b) => a.name.localeCompare(b.name) || a.actor_id.localeCompare(b.actor_id))
    .map(face)
  return { seen: { by, not_yet }, everyone: rows.map((r) => r.actor_id) }
}

/** Seen by for a read that carries it — `post.seen`, `file.seen`. */
export async function seenOf(tx: Tx, ctx: AuthContext, kind: SeenKind, id: string, t: Thing): Promise<Seen | null> {
  return (await people(tx, ctx, kind, id, t))?.seen ?? null
}

async function read(c: Context<{ Variables: Vars }>, kind: SeenKind) {
  const ctx = c.get('ctx')
  const id = c.req.param('id') ?? ''
  const out = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [t] = await KINDS[kind].find(tx, id)
    if (!t) return 'missing' as const
    return { seen: await seenOf(tx, ctx, kind, id, t) }
  })
  if (out === 'missing') return c.json(missing, 404)
  return c.json(out)
}

/*
 * Shown it. The person themselves, in person: never an agent, never a
 * token (`post.seen`, `file.seen`), and under that the table's policy
 * says the same. Its author leaves no mark — they wrote it.
 */
async function mark(c: Context<{ Variables: Vars }>, kind: SeenKind) {
  const ctx = c.get('ctx')
  const id = c.req.param('id') ?? ''
  const k = KINDS[kind]
  const out = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [t] = await k.find(tx, id)
    if (!t) return 'missing' as const
    if (!allowIn(ctx, k.action, t.project_id)) return 'forbidden' as const
    if (!t.written || t.project_id === null) return 'not_a_document' as const
    if (t.audience === 'author') return 'not_published' as const
    const made =
      t.author_id === ctx.actorId
        ? []
        : await tx`
            insert into ${tx(k.table)} (workspace_id, ${tx(k.key)}, actor_id)
            values (${ctx.workspaceId}, ${id}, ${ctx.actorId})
            on conflict do nothing
            returning seen_at`
    const now = await people(tx, ctx, kind, id, t)
    /* A new mark is said to each person who may read it, and its author —
       on their own socket, not the project's: a document kept to chosen
       people is not the rest of the project's to hear about. Ids, not
       names: the screen reads the lists again. */
    if (made.length > 0 && now) {
      /* The author too, asked as everybody else is: one taken off the
         project, or gone from the workspace, hears nothing of it. */
      const [author] = await tx<{ ok: boolean }[]>`
        select may_read(${t.author_id}, ${kind}::object_kind, ${id}) as ok`
      const to = [...new Set([...now.everyone, ...(author?.ok ? [t.author_id] : [])])].filter((a) => a !== ctx.actorId)
      await publishTo(
        tx,
        to.map((a) => `actor:${a}`),
        'seen',
        { object_type: kind, object_id: id, project_id: t.project_id, workspace_id: ctx.workspaceId },
      )
    }
    return { seen: now?.seen ?? null }
  })
  if (out === 'missing') return c.json(missing, 404)
  if (out === 'forbidden') return c.json(forbidden, 403)
  if (out === 'not_a_document')
    return c.json({ error: { code: 'not_a_document', message: 'Only a written document says who saw it.' } }, 400)
  if (out === 'not_published') return c.json({ error: { code: 'not_published', message: 'A draft isn’t seen by anyone yet.' } }, 409)
  return c.json({ ok: true, ...out })
}

/*
 * Seen by on a chat message.
 *
 * Its author's question alone (`message.seen`, which asks `isAuthor`), in
 * person, through their token, or an agent about its own: reading it
 * changes nothing, and it says only how far the room's people have read
 * past our own words. Worked out from the room's read marks —
 * `seen_up_to`, which only a read sets and which only rises (migration
 * 339), and `last_read_at` for a row from before it.
 *
 * Counted: everybody who can see the room now, asked as that person
 * (`sees_conversation`) — its people, a project's people for an open
 * channel, and whoever has a mark there — never its author, never a
 * feedback page. Somebody who left an open channel is counted: they still
 * see it, and leaving is theirs alone to know (`leaving.md`). Agents too. Both counts exact, the first hundred
 * names of each.
 */
const SEEN_NAMES = 100
type Reader = { actor_id: string; name: string; avatar_url: string | null; agent: boolean }

seen.get('/messages/:id/seen', async (c) => {
  const ctx = c.get('ctx')
  const id = c.req.param('id')
  const out = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [m] = await tx<
      { conversation_id: string; author_id: string; said_as: string | null; created_at: Date; project_id: string | null }[]
    >`
      select m.conversation_id, m.author_id, m.said_as, m.created_at, cv.project_id
      from message m join conversation cv on cv.id = m.conversation_id and cv.deleted_at is null
      where m.id = ${id} and m.workspace_id = ${ctx.workspaceId} and m.deleted_at is null`
    if (!m) return 'missing' as const
    /* Brought across by name from Slack, it is nobody's here — not the
       words of whoever ran the import. */
    const isAuthor = m.author_id === ctx.actorId && m.said_as === null
    if (!allowIn(ctx, 'message.seen', m.project_id, { isAuthor })) return 'forbidden' as const
    /*
     * Who can see the room, worked out for all of them at once — the rule
     * `sees_conversation` asks one person at a time, written set-wise, as
     * `channel_members` does. Asked per row it was a definer call each, and
     * 2.4 s in a channel of a thousand (the review of). The asker's
     * own right to see the room was proved when the message was found.
     */
    const rows = await tx<{ actor_id: string; name: string; avatar_key: string | null; agent: boolean; seen: boolean }[]>`
      with asked as (
        select cm.actor_id from conversation_member cm
        where cm.workspace_id = ${ctx.workspaceId} and cm.conversation_id = ${m.conversation_id} and cm.deleted_at is null
        union
        select pm.actor_id from project_member pm
        where ${m.project_id !== null} and pm.workspace_id = ${ctx.workspaceId}
          and pm.project_id = ${m.project_id} and pm.deleted_at is null
      )
      select a.id as actor_id, a.name, a.avatar_key,
             exists (select 1 from agent g where g.actor_id = q.actor_id) as agent,
             coalesce(coalesce(cm.seen_up_to, cm.last_read_at) >= ${m.created_at}, false) as seen
      from asked q
      join actor a on a.id = q.actor_id
      join conversation cv on cv.id = ${m.conversation_id} and cv.deleted_at is null
      join membership mb on mb.workspace_id = ${ctx.workspaceId} and mb.actor_id = q.actor_id
        and mb.deleted_at is null and mb.joined_at is not null
      left join conversation_member cm on cm.conversation_id = ${m.conversation_id}
        and cm.actor_id = q.actor_id and cm.deleted_at is null
      where q.actor_id <> ${m.author_id}
        /* A feedback page's actor is nobody to wait for, as every other list of people has it. */
        and not page_actor(q.actor_id)
        and (cv.project_id is null or mb.role = 'owner' or exists (
          select 1 from project_member pm
          where pm.project_id = cv.project_id and pm.actor_id = q.actor_id and pm.deleted_at is null))
        and (cm.joined_at is not null or (cv.project_id is not null and not cv.chosen))`
    /* By name, ordered here rather than by the database, whose collation is
       not the same on every machine. */
    const sorted = rows.sort((a, b) => a.name.localeCompare(b.name) || a.actor_id.localeCompare(b.actor_id))
    const face = (r: (typeof rows)[number]): Reader => ({
      ...faced({ actor_id: r.actor_id, name: r.name, avatar_key: r.avatar_key }),
      agent: r.agent,
    })
    const seenBy = sorted.filter((r) => r.seen)
    const notYet = sorted.filter((r) => !r.seen)
    return {
      seen: seenBy.slice(0, SEEN_NAMES).map(face),
      seen_count: seenBy.length,
      not_yet: notYet.slice(0, SEEN_NAMES).map(face),
      not_yet_count: notYet.length,
    }
  })
  if (out === 'missing') return c.json(missing, 404)
  if (out === 'forbidden') return c.json(forbidden, 403)
  return c.json(out)
})

seen.get('/posts/:id/seen', (c) => read(c, 'post'))
seen.post('/posts/:id/seen', (c) => mark(c, 'post'))
seen.get('/files/:id/seen', (c) => read(c, 'file'))
seen.post('/files/:id/seen', (c) => mark(c, 'file'))
