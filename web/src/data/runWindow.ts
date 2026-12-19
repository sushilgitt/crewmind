import { isGone } from './api.js'
import { recall, remember } from './memory.js'
import { type Run, type Step, asLine, readRun } from './runs.js'

/**
 * A run's window, without the drawing.
 *
 * What kind of step each one is, what it is called and what it touched,
 * how long it took, which ones a search and a filter keep, and what the run
 * produced. A step from a runner that says `tool`, `act` and `path` is
 * taken at its word; one from an older runner is read from its title, which
 * has always been `Name — what it did`.
 */

export type Filter = 'all' | 'messages' | 'tools' | 'files' | 'commands' | 'errors'
export const FILTERS: readonly Filter[] = ['all', 'messages', 'tools', 'files', 'commands', 'errors']

/** The name a tool step carries: its own, or the title's part before the dash. */
export function toolOf(s: Step): string | null {
  if (s.kind !== 'tool') return null
  if (s.tool) return s.tool
  /* From the title as said, not as read: reading it as Markdown would eat a name's underscores. */
  const t = s.title.trim().split('\n')[0] ?? ''
  const at = t.indexOf(' — ')
  return at > 0 ? t.slice(0, at) : t
}

/** What a tool did — its runner's word, or read from its name. */
export function actOf(s: Step): 'command' | 'edit' | 'read' | null {
  if (s.kind !== 'tool') return null
  if (s.act === 'command' || s.act === 'edit' || s.act === 'read') return s.act
  const name = toolOf(s) ?? ''
  if (/^(Bash|Shell)$/.test(name)) return 'command'
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return 'edit'
  if (/^(Read|NotebookRead)$/.test(name)) return 'read'
  return null
}

/**
 * The one line after a tool's name: what the CLI said it did, or the file it
 * touched. For any other step, its title as one line.
 */
export function gistOf(s: Step): string {
  const t = asLine(s.title)
  if (s.kind !== 'tool') return t
  const name = toolOf(s)
  if (!name) return t || s.path || ''
  /* The title read as one line loses a name's underscores (`mcp__x__y`), so it is matched both ways. */
  for (const n of new Set([name, asLine(name)])) {
    if (t === n) return s.path || ''
    if (t.startsWith(`${n} — `)) return t.slice(n.length + 3) || s.path || ''
  }
  return t || s.path || ''
}

/** Which filter a step answers to, besides All. */
export function inFilter(s: Step, f: Filter): boolean {
  switch (f) {
    case 'all':
      return true
    case 'messages':
      return s.kind === 'text' || s.kind === 'thought'
    case 'tools':
      return s.kind === 'tool'
    case 'files': {
      const a = actOf(s)
      return a === 'edit' || a === 'read'
    }
    case 'commands':
      return actOf(s) === 'command'
    case 'errors':
      return s.kind === 'error'
  }
}

/** Words as they are compared: no case, no accents. */
export const folded = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** Whether a step holds the words: its title, its tool, its file, its detail. */
export function holds(s: Step, words: string): boolean {
  const q = folded(words.trim())
  if (!q) return true
  return [asLine(s.title), s.tool ?? '', s.path ?? '', s.detail ?? ''].some((x) => folded(x).includes(q))
}

/** The steps a filter and the words keep, in order. */
export function narrowed(steps: Step[], f: Filter, words: string): Step[] {
  return steps.filter((s) => inFilter(s, f) && holds(s, words))
}

/** How many steps each filter keeps, for the counts beside them. */
export function countsOf(steps: Step[]): Record<Filter, number> {
  const out = { all: 0, messages: 0, tools: 0, files: 0, commands: 0, errors: 0 } as Record<Filter, number>
  for (const s of steps) for (const f of FILTERS) if (inFilter(s, f)) out[f]++
  return out
}

/** Where the run's time starts: when it was taken, or its first step. */
export function startOf(run: Run, steps: Step[]): number {
  const t = run.started_at ?? steps[0]?.at ?? run.queued_at
  return Date.parse(t)
}

/** Where it ends: when it finished, or now while it goes. */
export function endOf(run: Run, now: number): number {
  return run.finished_at ? Date.parse(run.finished_at) : now
}

/**
 * Each step's length: to the next step, and the last to the run's end. Never
 * below nothing — a step said late can be dated before the one ahead of it.
 */
export function lengthsOf(steps: Step[], end: number): number[] {
  return steps.map((s, i) => {
    const next = steps[i + 1]
    return Math.max(0, (next ? Date.parse(next.at) : end) - Date.parse(s.at))
  })
}

/** `+02:14`, `+1:02:14` — a moment as time since the run started. */
export function offsetSaid(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const two = (n: number) => String(n).padStart(2, '0')
  return h ? `+${h}:${two(m)}:${two(s % 60)}` : `+${two(m)}:${two(s % 60)}`
}

/** What the run produced: the files it changed, by path, and the commands it ran. */
export function producedOf(steps: Step[]): { files: string[]; unnamed: number; commands: number } {
  const files: string[] = []
  let unnamed = 0
  let commands = 0
  for (const s of steps) {
    const a = actOf(s)
    if (a === 'command') commands++
    if (a !== 'edit') continue
    if (!s.path) unnamed++
    else if (!files.includes(s.path)) files.push(s.path)
  }
  return { files, unnamed, commands }
}

/**
 * The strip's two lanes: the model's steps and the tools', each a bar from
 * its start to its length as a share of the span drawn — the run's length,
 * or for a run going its time so far rounded up to the next five minutes,
 * so the scale moves every five minutes and not every second.
 */
export type Bar = { left: number; width: number; error: boolean }
export function stripOf(
  steps: Step[],
  start: number,
  end: number,
  going: boolean,
): { span: number; model: Bar[]; tools: Bar[]; modelMs: number; toolsMs: number } {
  const lengths = lengthsOf(steps, end)
  const took = Math.max(1, end - start)
  const span = going ? Math.ceil(took / 300_000) * 300_000 : took
  const model: Bar[] = []
  const tools: Bar[] = []
  let modelMs = 0
  let toolsMs = 0
  steps.forEach((s, i) => {
    const len = lengths[i] ?? 0
    const bar = { left: (Date.parse(s.at) - start) / span, width: len / span, error: s.kind === 'error' }
    if (s.kind === 'text' || s.kind === 'thought') {
      model.push(bar)
      modelMs += len
    } else {
      tools.push(bar)
      if (s.kind === 'tool') toolsMs += len
    }
  })
  return { span, model, tools, modelMs, toolsMs }
}

/** What the window keeps of a run between opens — `data/memory.ts`. */
export type Kept = { run: Run; steps: Step[] }
export const keptKey = (runId: string) => `run-window:${runId}`
export const keptRun = (runId: string) => recall<Kept>(keptKey(runId))

const reading = new Map<string, Promise<Kept | 'gone' | null>>()

/**
 * The run and every step it kept, read and kept — or read on from the last
 * step kept, with `after`. One question at a time per run: a pointer over
 * the head and then a press ask once. `gone` when the server says there is
 * no such run for this reader; null when it could not be asked.
 */
export function readKept(runId: string, after?: number): Promise<Kept | 'gone' | null> {
  const key = `${runId}:${after ?? ''}`
  const going = reading.get(key)
  if (going) return going
  const p = readRun(runId, after)
    .then((r) => {
      const had = after !== undefined ? (keptRun(runId)?.steps ?? []) : []
      const steps = [...had.filter((s) => !r.steps.some((n) => n.seq === s.seq)), ...r.steps].sort((a, b) => a.seq - b.seq)
      return remember(keptKey(runId), { run: r.run, steps })
    })
    .catch((e) => (isGone(e) ? ('gone' as const) : null))
    .finally(() => reading.delete(key))
  reading.set(key, p)
  return p
}

/** Read ahead on the pointer and the press, so the window opens whole. */
export function readAhead(runId: string): void {
  if (!keptRun(runId)) void readKept(runId)
}
