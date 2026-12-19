import { useEffect, useSyncExternalStore } from 'react'
import type { OpenRun, PausedRun } from '@tracker/shared-schema'
import { api } from './api.js'
import { recall, remember } from './memory.js'
import { onRunHeard, readRunAlone } from './runs.js'

/**
 * The runs under way on a project's tasks.
 *
 * The board and the list draw a line under a task an agent reached by
 * runner is working on. The screen reads the project's open runs once
 * (`GET /api/projects/:id/runs?state=open`) and each card or row asks here
 * for its own task, so a row costs no query and a board of ten thousand
 * tasks with one agent at work redraws one card when it says a step, not
 * ten thousand: every drawing listens for its own task alone.
 *
 * Read again when the project's socket says `agent.run` — every change of a
 * task's run and every step says it — at most once in a few hundred
 * milliseconds, since a runner says a step every few seconds and a flurry
 * of them is one question. A run that leaves the list is read once, to
 * learn how it ended: one that failed or was stopped leaves a quiet line
 * for five seconds, as in a room; one that is done goes.
 */
export type { OpenRun, PausedRun }

/** How long a run that failed or was stopped is still said. */
const ENDED_STAYS = 5000

export type EndedRun = { agent_name: string; state: 'failed' | 'stopped'; until: number }

let project: string | null = null
let going = new Map<string, TaskRun>()
/* The tasks an agent is paused on — said *paused* under them. */
let paused = new Map<string, PausedRun>()
const ended = new Map<string, EndedRun>()
const heard = new Map<string, Set<() => void>>()
let clock = Date.now()
let asked = 0
let soon: ReturnType<typeof setTimeout> | null = null
let ticking: ReturnType<typeof setInterval> | null = null
let sweeping: ReturnType<typeof setTimeout> | null = null

const key = (id: string) => `project-runs:${id}`
const pausedKey = (id: string) => `project-paused:${id}`

function tell(tasks: Iterable<string>): void {
  for (const t of tasks) for (const f of heard.get(t) ?? []) f()
}

/* A clock while a running run is drawn, for its minutes; none otherwise —
   an idle window does no work for this. The drawings whose minutes did not
   change are not drawn again: their key is the same. */
function tickOrNot(): void {
  const any = [...going.values()].some((r) => r.state === 'running' && heard.has(r.task_id))
  if (any && !ticking) {
    ticking = setInterval(() => {
      clock = Date.now()
      tell([...going.values()].filter((r) => r.state === 'running').map((r) => r.task_id))
    }, 15_000)
  } else if (!any && ticking) {
    clearInterval(ticking)
    ticking = null
  }
}

/* The next ended line to go, gone when its time comes. */
function sweepSoon(): void {
  if (sweeping) clearTimeout(sweeping)
  sweeping = null
  if (ended.size === 0) return
  const next = Math.min(...[...ended.values()].map((e) => e.until)) - Date.now()
  sweeping = setTimeout(() => {
    const now = Date.now()
    const gone = [...ended].filter(([, e]) => e.until <= now).map(([t]) => t)
    for (const t of gone) ended.delete(t)
    tell(gone)
    sweepSoon()
  }, Math.max(0, next) + 50)
}

/** The run a task's line says, and the other agents going on the same task. */
export type TaskRun = OpenRun & { also: string[] }

/* The one run a task's line says: the one at work before one waiting, the
   newest of each — and, beside it, every other agent going on that task,
   so two agents on one task are both named. */
function byTask(runs: OpenRun[]): Map<string, TaskRun> {
  const out = new Map<string, TaskRun>()
  const agents = new Map<string, Map<string, string>>()
  for (const r of runs) {
    const had = out.get(r.task_id)
    if (!had || (had.state === 'queued' && r.state === 'running')) out.set(r.task_id, { ...r, also: [] })
    let a = agents.get(r.task_id)
    if (!a) agents.set(r.task_id, (a = new Map()))
    if (!a.has(r.agent_id)) a.set(r.agent_id, r.agent_name)
  }
  for (const [t, r] of out) r.also = [...(agents.get(t) ?? [])].filter(([id]) => id !== r.agent_id).map(([, name]) => name)
  return out
}

/* How one that left the list ended: a quiet line if it failed or was stopped. */
async function settle(r: OpenRun, of: string): Promise<void> {
  const read = await readRunAlone(r.run_id).catch(() => null)
  if (project !== of || !read || (read.run.state !== 'failed' && read.run.state !== 'stopped')) return
  /* Paused, not stopped: the line says so already. */
  if (paused.has(r.task_id)) return
  /* Only one that ended just now: a screen opened on what it showed
     yesterday does not announce yesterday's failure. */
  if (going.has(r.task_id) || Date.now() - Date.parse(read.run.finished_at ?? '') > 30_000) return
  ended.set(r.task_id, { agent_name: r.agent_name, state: read.run.state, until: Date.now() + ENDED_STAYS })
  tell([r.task_id])
  sweepSoon()
}

function keep(of: string, runs: OpenRun[], held: PausedRun[], settleGone: boolean): void {
  const was = going
  const wasPaused = paused
  going = byTask(runs)
  paused = new Map()
  for (const h of held) if (!paused.has(h.task_id)) paused.set(h.task_id, h)
  clock = Date.now()
  const changed = new Set<string>()
  for (const t of new Set([...wasPaused.keys(), ...paused.keys()]))
    if (wasPaused.get(t)?.run_id !== paused.get(t)?.run_id) {
      changed.add(t)
      if (paused.has(t)) ended.delete(t)
    }
  for (const [t, r] of going) {
    const had = was.get(t)
    if (!had || had.run_id !== r.run_id || had.state !== r.state || had.step_title !== r.step_title || had.also.join() !== r.also.join())
      changed.add(t)
    /* Going again: the ended line gives way. */
    if (ended.delete(t)) changed.add(t)
  }
  for (const [t, r] of was) {
    if (going.has(t)) continue
    changed.add(t)
    if (settleGone) void settle(r, of)
  }
  tell(changed)
  tickOrNot()
}

/** The project's open runs and pauses, every page of them — a handful, as a rule. */
async function read(of: string): Promise<void> {
  const n = ++asked
  const runs: OpenRun[] = []
  const held: PausedRun[] = []
  let cursor: string | null | undefined = null
  for (let page = 0; page < 10; page++) {
    type Page = { runs: OpenRun[]; paused?: PausedRun[]; next_cursor?: string | null }
    const r: Page | null = await api<Page>(
      `/projects/${of}/runs?state=open&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    ).catch(() => null)
    if (!r) return
    runs.push(...r.runs)
    /* Pauses come in the same order as the runs, page by page. */
    held.push(...(r.paused ?? []))
    cursor = r.next_cursor
    if (!cursor) break
  }
  /* Only the newest answer, for the project still open: two words close
     together must not land the older one last. */
  if (n !== asked || project !== of) return
  remember(key(of), runs)
  remember(pausedKey(of), held)
  keep(of, runs, held, true)
}

function readSoon(): void {
  const of = project
  if (!of || soon) return
  soon = setTimeout(() => {
    soon = null
    void read(of)
  }, 300)
}

/**
 * The tasks screen's: reads the project's open runs while the line is
 * shown, and again on its socket's word and every half minute while one
 * is going, for a word the socket missed. Opens on what it showed last.
 */
export function useProjectRuns(projectId: string, on: boolean): void {
  useEffect(() => {
    if (!on) return
    project = projectId
    ended.clear()
    keep(projectId, recall<OpenRun[]>(key(projectId)) ?? [], recall<PausedRun[]>(pausedKey(projectId)) ?? [], false)
    void read(projectId)
    const off = onRunHeard(() => readSoon())
    const t = setInterval(() => {
      if (going.size) void read(projectId)
    }, 30_000)
    return () => {
      off()
      clearInterval(t)
      if (soon) clearTimeout(soon)
      soon = null
      if (project === projectId) {
        project = null
        keep(projectId, [], [], false)
        ended.clear()
        sweepSoon()
      }
    }
  }, [projectId, on])
}

function subscribe(task: string) {
  return (f: () => void) => {
    let set = heard.get(task)
    if (!set) heard.set(task, (set = new Set()))
    set.add(f)
    tickOrNot()
    return () => {
      set.delete(f)
      if (set.size === 0) heard.delete(task)
      tickOrNot()
    }
  }
}
const nothing = () => () => {}

/* Whole minutes since it was taken — the line says them past the first. */
const minutes = (r: OpenRun, now: number) => (r.started_at ? Math.floor((now - Date.parse(r.started_at)) / 60_000) : 0)

/* What a drawing shows, as a string: equal strings draw the same, so nothing else is drawn again. */
function snapshot(task: string): string {
  const r = going.get(task)
  if (r) return `${r.run_id}|${r.state}|${r.step_title ?? ''}|${minutes(r, clock)}|${r.also.join()}`
  const h = paused.get(task)
  if (h) return `paused|${h.run_id}|${h.agent_name}`
  const e = ended.get(task)
  return e ? `ended|${e.state}|${e.agent_name}` : ''
}

/** The run under way on one task, or one that just ended badly; nothing when `taskId` is null. */
export function useRunOn(taskId: string | null): { run: TaskRun | null; paused: PausedRun | null; ended: EndedRun | null; now: number } {
  const sub = subOf(taskId)
  useSyncExternalStore(sub, () => (taskId ? snapshot(taskId) : ''))
  if (!taskId) return { run: null, paused: null, ended: null, now: clock }
  const run = going.get(taskId) ?? null
  const held = run ? null : (paused.get(taskId) ?? null)
  return { run, paused: held, ended: run || held ? null : (ended.get(taskId) ?? null), now: clock }
}

/* A stable subscribe per task, so React does not resubscribe on every draw. */
const subs = new Map<string, (f: () => void) => () => void>()
function subOf(taskId: string | null) {
  if (!taskId) return nothing
  let s = subs.get(taskId)
  if (!s) {
    s = subscribe(taskId)
    /* A board's worth, not a lifetime's. */
    if (subs.size > 20_000) subs.clear()
    subs.set(taskId, s)
  }
  return s
}
