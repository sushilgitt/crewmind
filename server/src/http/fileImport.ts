import { Hono } from 'hono'
import { z } from 'zod'
import { withActor } from '../db.js'
import { allow, type AuthContext } from '../auth/context.js'
import { type FROM_FILE, fromFile } from '../importing.js'
import { inPerson, Options, Pairing, pairingHolds, ReportAdd, reportAdd } from '../importBase.js'
import { forbidden } from './objects.js'
import { spendOn } from './limits.js'
import { used } from './used.js'
import { begin, theImport } from './linearImport.js'

/**
 * What every import shares that is not a reader of one product.
 *
 * An import read from a file (Trello's board, Notion's export) is read in
 * the starter's browser, which writes through the same doors the worker
 * does (`linearImport.ts`), with their own session in place of the
 * import's token. The server never sees the file: only pages of what was
 * read from it, validated as any client's. Started here, told how far it
 * got here, ended here; Stop is every import's.
 *
 * The report is every import's too: the doors count what they write, and
 * whoever reads the source — the worker, or the browser — adds what only
 * it knows (files too big, files the source would not give).
 */
type Vars = { ctx: AuthContext }
export const fileImport = new Hono<{ Variables: Vars }>()

/* The owner, by hand, as every import (`linearImport.ts`); written here
   again so each refusal is in the file that sends it, with its words. */
function mayStart(ctx: AuthContext): string | null {
  if (ctx.viaMcp || ctx.viaGithub || ctx.viaImport || ctx.agent || ctx.board || ctx.feedbackPage) return 'Connected tools can’t import.'
  if (!allow(ctx, 'audit.read')) return 'Only the workspace owner can import.'
  return null
}

/* The file sources whose reader is built: a start for one with none would
   hold the workspace for an import nothing can send. Notion joins here
   when its reader does. */
const READ_IN_BROWSER = ['trello'] as const satisfies readonly (typeof FROM_FILE)[number][]

const tooMany = { error: { code: 'rate_limited', message: 'Too many attempts. Try again in a few minutes.' } }

/* A source's id for what is brought — a board's, an export's — held to a
   plain shape: it becomes `imported_from` and nothing else. */
const Team = z.object({
  id: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9_-]+$/),
  key: z.string().max(10).optional(),
  name: z.string().trim().min(1).max(200),
  issues: z.number().int().min(0).max(1_000_000),
})

/** Started, by the owner in their own session: no key, nothing fetched. */
fileImport.post('/import/file', async (c) => {
  const ctx = c.get('ctx')
  const no = mayStart(ctx)
  if (no) return c.json({ error: { code: 'forbidden', message: no } }, 403)
  /* Its pages come from this person's browser, through a session: a token
     could start one and never be let write a page. */
  if (!inPerson(ctx)) return c.json({ error: { code: 'forbidden', message: 'Imports from a file are started from the web app.' } }, 403)
  if (!(await spendOn(`file:start:${ctx.actorId}`, 10, 3600))) return c.json(tooMany, 429)
  const body = z
    .object({
      source: z.enum(READ_IN_BROWSER),
      teams: z.array(Team).min(1).max(20),
      people: Pairing.default({}),
      options: Options.default({}),
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict()
    .safeParse(await c.req.json().catch(() => ({})))
  if (!body.success) return c.json({ error: { code: 'invalid' } }, 400)
  const { source, teams, people, options, fingerprint } = body.data
  used(c, `import.${source}`)
  /* Who's who names only people who have joined here and are not agents:
     anybody else is refused now, not quietly dropped later. */
  const holds = await withActor(ctx.actorId, ctx.workspaceId, (tx) => pairingHolds(tx, ctx.workspaceId, people))
  if (!holds) return c.json({ error: { code: 'invalid', message: 'Choose people who are in this workspace.' } }, 400)
  const id = await begin(
    ctx,
    source,
    null,
    teams.map((t) => ({ id: t.id, key: t.key ?? '', name: t.name, issues: t.issues })),
    { people, options, fingerprint },
  )
  if (!id) return c.json({ error: { code: 'conflict', message: 'An import is already running.' } }, 409)
  return c.json({ id }, 202)
})

/** How far a file import has got, said by the browser sending it. */
fileImport.post('/import/linear/progress', async (c) => {
  const it = await theImport(c)
  if (!it || !fromFile(it.source)) return c.json(forbidden, 403)
  const body = z
    .object({
      progress: z
        .record(
          z.string().max(100),
          z
            .object({
              project_id: z.uuid().optional(),
              issues: z.number().int().min(0).max(10_000_000).optional(),
              reading: z.number().int().min(0).max(10_000_000).optional(),
              done: z.boolean().optional(),
            })
            .strict(),
        )
        .refine((p) => Object.keys(p).length <= 20),
    })
    .safeParse(await c.req.json().catch(() => ({})))
  if (!body.success) return c.json({ error: { code: 'invalid' } }, 400)
  await withActor(
    it.ctx.actorId,
    it.ctx.workspaceId,
    (tx) => tx`select import_file_touch(${it.id}, ${tx.json(body.data.progress as never)})`,
  )
  return c.json({ ok: true })
})

/** A file import's last page is in. */
fileImport.post('/import/linear/end', async (c) => {
  const it = await theImport(c)
  if (!it || !fromFile(it.source)) return c.json(forbidden, 403)
  const [r] = await withActor(it.ctx.actorId, it.ctx.workspaceId, (tx) => tx<{ ok: boolean }[]>`select import_file_end(${it.id}) as ok`)
  return r?.ok ? c.json({ ok: true }) : c.json(forbidden, 403)
})

/**
 * A paused file import goes on from the file it started with — the same
 * fingerprint, SHA-256 of its size and its first megabyte. Another file is
 * refused in words; the person's own import, running, read from a file.
 */
fileImport.post('/import/linear/:id/resume', async (c) => {
  const ctx = c.get('ctx')
  if (!inPerson(ctx) || mayStart(ctx)) return c.json(forbidden, 403)
  const id = c.req.param('id')
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: { code: 'not_found' } }, 404)
  const body = z.object({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(await c.req.json().catch(() => ({})))
  if (!body.success) return c.json({ error: { code: 'invalid' } }, 400)
  const out = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    /* One past its half hour, not swept yet, has ended: it is not gone on with. */
    await tx`select import_files_lapse()`
    const [row] = await tx<{ fingerprint: string | null }[]>`
      select fingerprint from linear_import
      where id = ${id} and state = 'running' and import_from_file(source) and actor_id = ${ctx.actorId}`
    if (!row) return 'none' as const
    if (row.fingerprint !== body.data.fingerprint) return 'other' as const
    await tx`select import_file_touch(${id}, null)`
    return 'ok' as const
  })
  if (out === 'none') return c.json({ error: { code: 'not_found' } }, 404)
  if (out === 'other') return c.json({ error: { code: 'conflict', message: 'That isn’t the file this import started with.' } }, 409)
  return c.json({ ok: true })
})

/** What only the reader of the source knows, added to the report: files
    too big, files the source would not give, comments past its cap. */
fileImport.post('/import/linear/report', async (c) => {
  const it = await theImport(c)
  if (!it) return c.json(forbidden, 403)
  const body = z.object({ add: ReportAdd }).safeParse(await c.req.json().catch(() => ({})))
  if (!body.success) return c.json({ error: { code: 'invalid' } }, 400)
  await withActor(it.ctx.actorId, it.ctx.workspaceId, (tx) => reportAdd(tx, it.id, body.data.add))
  return c.json({ ok: true })
})
