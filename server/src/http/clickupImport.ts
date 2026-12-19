import { Hono } from 'hono'
import { z } from 'zod'
import { withActor } from '../db.js'
import { allow, type AuthContext } from '../auth/context.js'
import { Later, Refused } from '../importing.js'
import { isNumericId, listsChosen, listsOf, peopleOf as clickupPeople, scan, TOKEN, type List, type Person } from '../clickup.js'
import { inPerson, Options, Pairing, pairedOf, pairingHolds } from '../importBase.js'
import { spendOn } from './limits.js'
import { begin, peopleOf } from './linearImport.js'

/**
 * Work brought across from ClickUp.
 *
 * Linear's route: a person lists what a personal token can see, chooses
 * lists, says who is who, and starts. The token is sealed in the import's
 * row for as long as it runs and goes to `api.clickup.com` and nowhere
 * else (`clickup.ts`). Everything after is the worker's, through the doors
 * every import writes by (`linearImport.ts`).
 */
type Vars = { ctx: AuthContext }
export const clickupImport = new Hono<{ Variables: Vars }>()

/* The owner, by hand, in their own session — never a token of any kind,
   an agent, GitHub or another import. Written here again so each refusal
   is in the file that sends it, with its words. */
function mayStart(ctx: AuthContext): string | null {
  if (ctx.viaMcp || ctx.viaGithub || ctx.viaImport || ctx.agent || ctx.board || ctx.feedbackPage) return 'Connected tools can’t import.'
  if (!allow(ctx, 'audit.read')) return 'Only the workspace owner can import.'
  if (!inPerson(ctx)) return 'Connected tools can’t import.'
  return null
}

const tooMany = { error: { code: 'rate_limited', message: 'Too many attempts. Try again in a few minutes.' } }

const Token = z.string().trim().max(200).regex(TOKEN)
const Chosen = z.array(z.string().refine(isNumericId)).min(1).max(50)

/* What went wrong asking ClickUp, as a status of ours and in words, each
   written out whole so it has its French (`words.ts`). */
function statusOf(e: unknown): 400 | 429 | 502 {
  if (e instanceof Refused && (e.status === 401 || e.status === 403 || e.status === 404 || e.status === 400)) return 400
  return e instanceof Later ? 429 : 502
}
function clickupSays(e: unknown): string {
  if (e instanceof Refused && e.status === 401) return 'ClickUp didn’t accept that token.'
  if (e instanceof Refused && (e.status === 403 || e.status === 404 || e.status === 400)) return 'ClickUp couldn’t find those lists.'
  if (e instanceof Later) return 'ClickUp asked us to wait. Try again in a minute.'
  return 'Couldn’t reach ClickUp. Try again.'
}
const failed = (e: unknown) => ({ error: { code: statusOf(e) === 429 ? 'rate_limited' : 'invalid', message: clickupSays(e) } })
const badToken = { error: { code: 'invalid', message: 'That doesn’t look like a ClickUp API token.' } }
const noLists = { error: { code: 'invalid', message: 'Choose between one and fifty lists.' } }

/** The token, or nothing. */
function tokenOf(raw: unknown): string | null {
  const t = Token.safeParse(raw && typeof raw === 'object' ? (raw as { token?: unknown }).token : undefined)
  return t.success ? t.data : null
}

/** The lists a token can see, under their spaces and folders — asked with the token, which is not kept. */
clickupImport.post('/import/clickup/lists', async (c) => {
  const ctx = c.get('ctx')
  const no = mayStart(ctx)
  if (no) return c.json({ error: { code: 'forbidden', message: no } }, 403)
  if (!(await spendOn(`clickup:list:${ctx.actorId}`, 20, 3600))) return c.json(tooMany, 429)
  const token = tokenOf(await c.req.json().catch(() => ({})))
  if (!token) return c.json(badToken, 400)
  try {
    return c.json({ teams: await listsOf(token) })
  } catch (e) {
    return c.json(failed(e), statusOf(e))
  }
})

/**
 * Who's who: the people on the chosen lists' tasks, each with how many
 * are theirs, and who they already are here by email. Counted from the
 * first thirty pages of tasks.
 */
clickupImport.post('/import/clickup/people', async (c) => {
  const ctx = c.get('ctx')
  const no = mayStart(ctx)
  if (no) return c.json({ error: { code: 'forbidden', message: no } }, 403)
  if (!(await spendOn(`clickup:list:${ctx.actorId}`, 20, 3600))) return c.json(tooMany, 429)
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const token = tokenOf(raw)
  if (!token) return c.json(badToken, 400)
  const lists = Chosen.safeParse(raw.teams)
  if (!lists.success) return c.json(noLists, 400)
  try {
    const counts = new Map<string, number>()
    const known = new Map<string, Person>()
    let several = false
    let left = 30
    for (const l of lists.data) {
      if (left <= 0) break
      const got = await scan(token, l, left, false)
      several ||= got.several
      for (const [who, n] of got.counts) counts.set(who, (counts.get(who) ?? 0) + n)
      for (const [id, p] of got.people) known.set(id, p)
      left -= got.pages
    }
    /* A task that names its people by id only: who they are, from the workspace's members. */
    if ([...counts.keys()].some((k) => !known.has(k))) {
      for (const [id, p] of await clickupPeople(token, false)) if (!known.has(id)) known.set(id, p)
    }
    const people = [...counts]
      .map(([key, tasks]) => {
        const p = known.get(key)
        return { key, name: p?.name ?? p?.email ?? 'Someone in ClickUp', email: p?.email ?? null, tasks }
      })
      .sort((a, b) => b.tasks - a.tasks || a.name.localeCompare(b.name))
      .slice(0, 500)
    /* Who is somebody here already by email: chosen for them on the
       screen, and only among those Who's who may name. */
    const matched = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
      const here = await peopleOf(tx, ctx.workspaceId)
      const guess: Record<string, string> = {}
      for (const p of people) {
        const actor = p.email ? here.get(p.email.toLowerCase()) : undefined
        if (actor) guess[p.key] = actor
      }
      return Object.fromEntries(await pairedOf(tx, ctx.workspaceId, guess))
    })
    return c.json({ people, matched, several })
  } catch (e) {
    return c.json(failed(e), statusOf(e))
  }
})

/**
 * Each chosen list's name as its project's: the list's own, or *Folder ›
 * List* where two chosen lists share a name.
 */
export function namesOf(lists: List[]): { id: string; key: string; name: string; issues: number }[] {
  const twice = (l: List) => lists.filter((o) => o.name.toLowerCase() === l.name.toLowerCase()).length > 1
  return lists.map((l) => ({
    id: l.id,
    key: '',
    name: (twice(l) ? `${l.folder ?? l.space} › ${l.name}` : l.name).slice(0, 200),
    issues: l.issues,
  }))
}

/** Started: the token sealed for as long as the import runs. */
clickupImport.post('/import/clickup', async (c) => {
  const ctx = c.get('ctx')
  const no = mayStart(ctx)
  if (no) return c.json({ error: { code: 'forbidden', message: no } }, 403)
  if (!(await spendOn(`clickup:start:${ctx.actorId}`, 10, 3600))) return c.json(tooMany, 429)
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const token = tokenOf(raw)
  if (!token) return c.json(badToken, 400)
  const chosen = Chosen.safeParse(raw.teams)
  if (!chosen.success) return c.json(noLists, 400)
  const rest = z
    .object({ people: Pairing.default({}), options: Options.default({}) })
    .safeParse({ people: raw.people, options: raw.options })
  if (!rest.success) return c.json({ error: { code: 'invalid' } }, 400)
  const { people, options } = rest.data
  /* Who's who names only people who have joined here and are not agents. */
  const holds = await withActor(ctx.actorId, ctx.workspaceId, (tx) => pairingHolds(tx, ctx.workspaceId, people))
  if (!holds) return c.json({ error: { code: 'invalid', message: 'Choose people who are in this workspace.' } }, 400)
  /* The lists are asked again with the token, one by one, not taken from
     the request: what is brought is what the token can see, named as
     ClickUp names it (`listsChosen`). */
  let lists: List[]
  try {
    lists = await listsChosen(token, [...new Set(chosen.data)])
  } catch (e) {
    return c.json(failed(e), statusOf(e))
  }
  if (!lists.length) return c.json(noLists, 400)
  const id = await begin(ctx, 'clickup', token, namesOf(lists), { people, options })
  if (!id) return c.json({ error: { code: 'conflict', message: 'An import is already running.' } }, 409)
  return c.json({ id }, 202)
})
