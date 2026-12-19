import { Hono } from 'hono'
import { z } from 'zod'
import { withActor } from '../db.js'
import { allow, type AuthContext } from '../auth/context.js'
import { Later, Refused } from '../importing.js'
import { assignedIn, isId, peopleOf as planePeople, projectsOf, slugOf, type PlaneKey } from '../plane.js'
import { inPerson, Options, Pairing, pairedOf, pairingHolds } from '../importBase.js'
import { spendOn } from './limits.js'
import { begin, peopleOf } from './linearImport.js'

/**
 * Work brought across from Plane Cloud.
 *
 * Linear's route: a person lists what an API key can see, chooses, says
 * who is who, and starts. The key is sealed in the import's row for as long
 * as it runs, beside the workspace it reads, and goes to `api.plane.so`
 * and nowhere else (`plane.ts`). Everything after is the worker's, through
 * the doors every import writes by (`linearImport.ts`).
 */
type Vars = { ctx: AuthContext }
export const planeImport = new Hono<{ Variables: Vars }>()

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

/* Plane's keys: `plane_api_` and a token of letters and digits. */
const Key = z
  .string()
  .trim()
  .min(20)
  .max(200)
  .regex(/^plane_api_[A-Za-z0-9_-]+$/)
const Said = z.object({ key: Key, workspace: z.string().trim().min(1).max(200) })
const Chosen = z.array(z.string().refine(isId)).min(1).max(20)

/* What went wrong asking Plane, as a status of ours and in words, each
   written out whole so it has its French (`words.ts`). */
function statusOf(e: unknown): 400 | 429 | 502 {
  if (e instanceof Refused && (e.status === 401 || e.status === 403 || e.status === 404 || e.status === 400)) return 400
  return e instanceof Later ? 429 : 502
}
function planeSays(e: unknown): string {
  if (e instanceof Refused && e.status === 401) return 'Plane didn’t accept that key.'
  if (e instanceof Refused && (e.status === 403 || e.status === 404 || e.status === 400)) return 'Plane couldn’t find that workspace.'
  if (e instanceof Later) return 'Plane asked us to wait. Try again in a minute.'
  return 'Couldn’t reach Plane. Try again.'
}
const failed = (e: unknown) => ({ error: { code: statusOf(e) === 429 ? 'rate_limited' : 'invalid', message: planeSays(e) } })

/** The key and its workspace, or why not. */
function keyOf(raw: unknown): PlaneKey | 'key' | 'workspace' {
  const body = Said.safeParse(raw)
  if (!body.success) return 'key'
  /* The workspace is a slug of Plane's, never an address: Plane Cloud only. */
  const slug = slugOf(body.data.workspace)
  return slug ? { key: body.data.key, slug } : 'workspace'
}
const badKey = { error: { code: 'invalid', message: 'That doesn’t look like a Plane API key.' } }
const badWorkspace = { error: { code: 'invalid', message: 'Enter your Plane workspace, as in app.plane.so/your-workspace.' } }

/** The projects a key can see in the workspace — asked with the key, which is not kept. */
planeImport.post('/import/plane/projects', async (c) => {
  const ctx = c.get('ctx')
  const no = mayStart(ctx)
  if (no) return c.json({ error: { code: 'forbidden', message: no } }, 403)
  if (!(await spendOn(`plane:list:${ctx.actorId}`, 20, 3600))) return c.json(tooMany, 429)
  const raw = await c.req.json().catch(() => ({}))
  const k = keyOf(raw)
  if (k === 'key') return c.json(badKey, 400)
  if (k === 'workspace') return c.json(badWorkspace, 400)
  try {
    return c.json({ teams: await projectsOf(k) })
  } catch (e) {
    return c.json(failed(e), statusOf(e))
  }
})

/**
 * Who's who: the people on the chosen projects' work items, each with how
 * many are theirs, and who they already are here by email. Counted from
 * the first thirty pages of work items, light — ids and people only.
 */
planeImport.post('/import/plane/people', async (c) => {
  const ctx = c.get('ctx')
  const no = mayStart(ctx)
  if (no) return c.json({ error: { code: 'forbidden', message: no } }, 403)
  if (!(await spendOn(`plane:list:${ctx.actorId}`, 20, 3600))) return c.json(tooMany, 429)
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const k = keyOf(raw)
  if (k === 'key') return c.json(badKey, 400)
  if (k === 'workspace') return c.json(badWorkspace, 400)
  const teams = Chosen.safeParse(raw.teams)
  if (!teams.success) return c.json({ error: { code: 'invalid', message: 'Choose at least one project.' } }, 400)
  try {
    const counts = new Map<string, number>()
    let several = false
    let left = 30
    for (const t of teams.data) {
      if (left <= 0) break
      const got = await assignedIn(k, t, left, false)
      several ||= got.several
      for (const [who, n] of got.counts) counts.set(who, (counts.get(who) ?? 0) + n)
      left -= got.pages
    }
    const known = await planePeople(k, teams.data, false)
    const people = [...counts]
      .map(([key, tasks]) => {
        const p = known.get(key)
        return { key, name: p?.name ?? p?.email ?? 'Someone in Plane', email: p?.email ?? null, tasks }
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

/** Started: the key and its workspace sealed for as long as the import runs. */
planeImport.post('/import/plane', async (c) => {
  const ctx = c.get('ctx')
  const no = mayStart(ctx)
  if (no) return c.json({ error: { code: 'forbidden', message: no } }, 403)
  if (!(await spendOn(`plane:start:${ctx.actorId}`, 10, 3600))) return c.json(tooMany, 429)
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const k = keyOf(raw)
  if (k === 'key') return c.json(badKey, 400)
  if (k === 'workspace') return c.json(badWorkspace, 400)
  const rest = z
    .object({ teams: Chosen, people: Pairing.default({}), options: Options.default({}) })
    .safeParse({ teams: raw.teams, people: raw.people, options: raw.options })
  if (!rest.success) return c.json({ error: { code: 'invalid' } }, 400)
  const { people, options } = rest.data
  /* Who's who names only people who have joined here and are not agents. */
  const holds = await withActor(ctx.actorId, ctx.workspaceId, (tx) => pairingHolds(tx, ctx.workspaceId, people))
  if (!holds) return c.json({ error: { code: 'invalid', message: 'Choose people who are in this workspace.' } }, 400)
  /* The projects are asked again with the key, not taken from the
     request: what is brought is what the key can see, named as Plane
     names it. */
  let teams
  try {
    teams = await projectsOf(k, (p) => rest.data.teams.includes(p.id))
  } catch (e) {
    return c.json(failed(e), statusOf(e))
  }
  teams = teams.filter((t) => rest.data.teams.includes(t.id))
  if (!teams.length) return c.json({ error: { code: 'invalid', message: 'Choose at least one project.' } }, 400)
  const id = await begin(ctx, 'plane', JSON.stringify({ key: k.key, slug: k.slug }), teams, { people, options })
  if (!id) return c.json({ error: { code: 'conflict', message: 'An import is already running.' } }, 409)
  return c.json({ id }, 202)
})
