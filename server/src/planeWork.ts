import {
  asset,
  assignedIn,
  attachmentsOf,
  commentsOf,
  download,
  itemsOf,
  peopleOf,
  shapeOf,
  type Attachment,
  type Comment,
  type Got,
  type Item,
  type Person,
  type PlaneKey,
} from './plane.js'
import { Refused } from './importing.js'
import { ASSET, planeHtmlToMarkdown } from './importText.js'
import { cut, fileOf, kitOf, talk, turn, wentThrough, writePage, type Claimed, type Kit } from './importKit.js'

/**
 * A Plane project's turn of an import.
 * The writing, the waits and the endings are every import's
 * (`importKit.ts`); this is how Plane is read.
 *
 * A page is a hundred work items, and each asks Plane for its comments and,
 * with *Bring attachments* on, its attachments: at sixty requests a minute
 * a page is minutes, so a turn is two of them and the worker goes on to
 * anything else waiting between.
 */
const PAGES = 2

/* Plane's state groups, as the import door's kinds (`linearImport.ts`). */
const KIND: Record<string, string> = {
  triage: 'backlog',
  backlog: 'backlog',
  unstarted: 'unstarted',
  started: 'started',
  completed: 'completed',
  cancelled: 'canceled',
}
const PRIORITY: Record<string, number> = { urgent: 1, high: 2, medium: 3, low: 4 }

type Shape = Awaited<ReturnType<typeof shapeOf>>

/**
 * What a run has read once and keeps for its next turns, in this worker's
 * memory: the people, each project's shape (states, labels, cycles,
 * modules and which item is in which — up to two hundred requests a
 * project), and the files already put for the item being read, so a wait
 * part-way through it does not upload them twice. Read again only after a
 * restart of the worker. Kept for a few runs, a day at most.
 */
type Run = { at: number; people?: Map<string, Person>; shapes: Map<string, Shape>; put: Map<string, string> }
const RUNS = new Map<string, Run>()
const DAY = 24 * 3600_000

export function runOf(id: string): Run {
  const now = Date.now()
  for (const [k, r] of RUNS) if (now - r.at > DAY) RUNS.delete(k)
  let run = RUNS.get(id)
  if (!run) {
    if (RUNS.size >= 8) RUNS.delete(RUNS.keys().next().value!)
    run = { at: now, shapes: new Map(), put: new Map() }
    RUNS.set(id, run)
  }
  return run
}

/* One item's comments or attachments that Plane no longer gives — the
   item deleted or moved out of the key's sight since the list was read —
   are nothing for that item, counted; never the end of the import. */
async function orNothing<T>(ask: () => Promise<T[]>, gone: { partial: boolean }): Promise<T[]> {
  try {
    return await ask()
  } catch (e) {
    if (e instanceof Refused && (e.status === 404 || e.status === 403)) {
      gone.partial = true
      return []
    }
    throw e
  }
}

export function planeTurn(job: Claimed, sealed: string): Promise<number> {
  const kit = kitOf(job)
  const { ours, save } = kit
  let k: PlaneKey
  try {
    k = JSON.parse(sealed) as PlaneKey
  } catch {
    k = { key: '', slug: '' }
  }
  const run = runOf(job.id)
  return turn(job, async (pages) => {
    /* Who Plane's ids are: names for comments and mentions. */
    run.people ??= await peopleOf(
      k,
      job.teams.map((t) => t.id),
    )
    const people = run.people
    for (const team of job.teams) {
      const p = (job.progress[team.id] ??= {})
      if (p.done) continue
      let shape = run.shapes.get(team.id)
      if (!shape) {
        shape = await shapeOf(k, team.id)
        run.shapes.set(team.id, shape)
      }
      const states = shape.states.slice(0, 99).map((s, at) => ({
        id: s.id,
        name: s.name,
        type: KIND[s.group] ?? 'unstarted',
        position: Number.isFinite(s.sequence) ? s.sequence : at,
      }))
      if (!states.length) states.push({ id: 'todo', name: 'Todo', type: 'unstarted', position: 0 })
      if (!p.project_id) {
        /* Whether any work item had several people on it: the project
           lets several when Plane did (`one-assignee.md`). */
        const { several } = await assignedIn(k, team.id, 100)
        const made = await ours<{ project_id: string }>('/import/linear/project', {
          team: { id: team.id, key: team.key.slice(0, 10), name: team.name },
          states,
          cycles: shape.cycles
            .filter((c) => c.start && c.end)
            .slice(0, 500)
            .map((c, at) => ({ id: c.id, number: at + 1, name: c.name, startsAt: c.start!, endsAt: c.end! })),
          several,
        })
        p.project_id = made.project_id
        p.issues = 0
        await save()
      }
      const stateName = new Map(states.map((s) => [s.id, s.name]))
      const cycleOf = new Map(shape.cycles.map((c) => [c.id, c]))
      const said = (who: Person | null, id: string | null) => {
        const known = who ?? (id ? people.get(id) : undefined)
        return known ? { email: known.email, name: known.name, key: known.id } : null
      }
      for (;;) {
        if (pages.n >= PAGES) {
          await save(true)
          return 'later'
        }
        const read = await itemsOf(k, team.id, p.cursor ?? null)
        /* Archived and draft work items are not listed by Plane; held to it. */
        const page = { ...read, items: read.items.filter((i) => !i.archived_at && !i.is_draft) }
        /* What came already is known by Plane's own id, never by its
           number: a task made here by hand in a project taken up again may
           hold the number, and the door says so in the report. */
        const { origins } = page.items.length
          ? await ours<{ origins: string[] }>('/import/linear/have', {
              project_id: p.project_id,
              numbers: [],
              origins: page.items.map((i) => i.id),
            })
          : { origins: [] as string[] }
        const fresh = page.items.filter((x) => !origins.includes(x.id))
        for (const [at, i] of fresh.entries()) {
          p.reading = at
          if (at % 5 === 0) await save()
          const mention = (id: string) => people.get(id)?.name ?? null
          const gone = { partial: false }
          const talked = talk(
            /* Measured as Plane wrote them, before a word is read. */
            (await orNothing<Comment>(() => commentsOf(k, team.id, i.id), gone)).map((c) => ({
              body: c.html,
              createdAt: c.created_at,
              user: said(c.actor, c.actorId),
            })),
            'plane',
          )
          const comments = []
          for (const c of talked.kept) {
            const read = planeHtmlToMarkdown(c.body, mention)
            comments.push({
              body: cut(await pictures(k, kit, run, p.project_id, read), 100_000, 'plane'),
              createdAt: c.createdAt,
              user: c.user,
            })
          }
          const attached = await orNothing<Attachment>(() => attachmentsOf(k, team.id, i.id), gone)
          if (gone.partial) kit.left('items_partial')
          const cycle = shape.cycleOf.get(i.id)
          const span = cycle ? cycleOf.get(cycle) : undefined
          const labels = [
            ...i.labels.map((l) => labelName(shape.labels, l)).filter((n): n is string => Boolean(n)),
            ...(shape.moduleOf.get(i.id) ?? []).map((m) => `Module: ${m}`.slice(0, 200)),
          ]
          await writePage(job, kit, p, [
            {
              number: i.sequence_id,
              origin: i.id,
              title: (i.name || `Work item ${i.sequence_id}`).slice(0, 1000),
              body: cut(
                [await bodyOf(k, kit, run, p.project_id, team.id, i, attached, mention), talked.note].filter(Boolean).join('\n\n'),
                200_000,
                'plane',
              ),
              priority: PRIORITY[i.priority] ?? 0,
              dueDate: i.target_date,
              startDate: i.start_date,
              createdAt: i.created_at,
              completedAt: i.completed_at,
              state: i.state ? (stateName.get(i.state) ?? null) : null,
              assignee: said(i.assignees[0] ?? null, null),
              assignees: i.assignees.map((a) => said(a, null)),
              creator: said(i.created_by, null),
              labels: [...new Set(labels)].slice(0, 60),
              cycle: span ? span.name : null,
              cycleSpan: span?.start && span.end ? { starts: span.start, ends: span.end } : null,
              /* A parent in another project is not here to point at. */
              parent: i.parent && i.parent.project_id === team.id && i.parent.sequence_id >= 1 ? i.parent.sequence_id : null,
              comments,
            },
          ])
          /* Written: what was put for it is the task's now. */
          run.put.clear()
        }
        p.reading = 0
        p.cursor = page.next
        pages.n += 1
        wentThrough(job)
        if (!page.next) {
          await ours('/import/linear/parents', { project_id: p.project_id })
          p.done = true
          await save()
          break
        }
        await save()
      }
    }
    RUNS.delete(job.id)
    return 'done'
  })
}

/** A label by its name, under its parent's as `Parent: child`. */
function labelName(labels: Map<string, { name: string; parent: string | null }>, id: string): string | null {
  const l = labels.get(id)
  if (!l?.name) return null
  const up = l.parent ? labels.get(l.parent)?.name : null
  return (up ? `${up}: ${l.name}` : l.name).slice(0, 200)
}

/**
 * What the work item said, with what has no field here said first, its
 * pictures and attachments brought as files of the project — or, with
 * *Bring attachments* off or a file Plane would not give, named.
 */
async function bodyOf(
  k: PlaneKey,
  kit: Kit,
  run: Run,
  projectId: string,
  project: string,
  i: Item,
  attached: Attachment[],
  mention: (id: string) => string | null,
): Promise<string> {
  const facts = [i.estimate ? `Estimate: ${i.estimate}` : null].filter(Boolean).join(' · ')
  const words = await pictures(k, kit, run, projectId, planeHtmlToMarkdown(i.description_html, mention))
  const files: string[] = []
  const named: string[] = []
  for (const a of attached) {
    const name = a.name.replace(/[[\]()]/g, '')
    if (!kit.files) {
      named.push(name)
      kit.left('files_named')
      continue
    }
    const id = await once(run, `file:${a.id}`, async () => keep(kit, projectId, await download(k, project, i.id, a), name))
    if (id) files.push(`![${name}](file:${id})`)
    else named.push(name)
    await kit.save()
  }
  if (named.length) files.push(`Attached in Plane: ${named.join(', ')}.`)
  return [facts, words, ...files].filter(Boolean).join('\n\n')
}

/** Plane's pictures in some words, each a file of the project or said as a picture that stayed. */
async function pictures(k: PlaneKey, kit: Kit, run: Run, projectId: string, read: { markdown: string; assets: string[] }): Promise<string> {
  let out = read.markdown
  for (const [n, id] of read.assets.entries()) {
    let instead = '(A picture in Plane, not brought.)'
    if (!kit.files) kit.left('files_named')
    else {
      const file = await once(run, `asset:${id}`, async () => keep(kit, projectId, await asset(k, id), 'Picture'))
      if (file) instead = `![Picture](file:${file})`
    }
    out = out.replace(ASSET(n), () => instead)
  }
  return out
}

/* A file put once for the item being read: asked again after a wait, the
   one already uploaded is the one used. */
async function once(run: Run, key: string, put: () => Promise<string | null>): Promise<string | null> {
  const had = run.put.get(key)
  if (had) return had
  const id = await put()
  if (id) run.put.set(key, id)
  return id
}

/** A file fetched, kept through the upload door; or why not, for the report. */
async function keep(kit: Kit, projectId: string, got: Got, name: string): Promise<string | null> {
  if (got === 'big') {
    kit.left('files_big')
    return null
  }
  if (got === 'withheld') {
    kit.left('files_withheld')
    return null
  }
  return kit.put(projectId, fileOf(got.bytes, got.type, name))
}
