import type { RunRow, RunStep } from '@tracker/shared-schema'
import { api } from './api.js'

/**
 * An agent's runs.
 *
 * The task's screen draws them from its own read (`runs` on
 * `GET /api/tasks/:id`), so the block opens whole with the task, and reads
 * them again when its project's socket says `agent.run` about it. The
 * socket is the project's (`useProjectContent`), which says the word here
 * rather than reading the board again for it: a run says a step every few
 * seconds, and none of that is the board's.
 */
export type Run = RunRow
export type Step = RunStep

type Heard = (taskId: string, runId: string) => void
const heard = new Set<Heard>()

/** Said by the project's socket: a run on this task changed or said more. */
export function runHeard(taskId: string, runId: string): void {
  for (const f of heard) f(taskId, runId)
}

export function onRunHeard(f: Heard): () => void {
  heard.add(f)
  return () => heard.delete(f)
}

/** A task's runs, newest first. */
export const readRuns = (taskId: string, cursor?: string) =>
  api<{ runs: Run[]; next_cursor?: string | null }>(
    `/tasks/${taskId}/runs?limit=${cursor ? 20 : 5}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  )

/**
 * A room's runs queued or running — what its line says while an agent
 * works on a message there. Read again when the room's socket says
 * `agent.working`, which a run in the room says on every change of state
 * and, at most every few seconds, on its steps.
 */
export const readRoomRuns = (roomId: string) => api<{ runs: Run[] }>(`/conversations/${roomId}/runs?state=open&limit=20`)

/** One run and its steps — after `after`, the ones since. */
export const readRun = (runId: string, after?: number) =>
  api<{ run: Run; steps: Step[] }>(`/runs/${runId}${after !== undefined ? `?after=${after}` : ''}`)

/**
 * One run without its steps (`steps` is `[]`) — how it ended, for a line
 * that left the list, rather than up to 2 000 steps it does not draw.
 */
export const readRunAlone = (runId: string) => api<{ run: Run; steps: Step[] }>(`/runs/${runId}?steps=0`)

/** Where the next page starts, as the server cuts it. */
export const cursorOf = (r: Run) => `${r.queued_at}_${r.id}`

/** Whether it is still going: waiting for its runner, or at work. */
export const isLive = (r: Pick<Run, 'state'>) => r.state === 'queued' || r.state === 'running'

/**
 * A step's title as one line of words. An agent answers in Markdown, and
 * the line it is drawn on is not a document: `**In Review**` showed its
 * stars. Links keep their words, code its letters; the marks go.
 */
export function asLine(title: string): string {
  /* Underscores mark emphasis only outside a word, as CommonMark has it:
     `mcp__plugin_tuff_tuff__read_task` is a tool's name, and lost its
     underscores in the step list while the run window kept them. */
  return title
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[^\w])__(?=\S)(.+?)__(?!\w)/g, '$1$2')
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Quiet runs. A scheduled run that finished
 * and left no comment on the task: nothing to report. Only a run the
 * task's time started (not Run now, which somebody pressed), only Done
 * (never failed, stopped, skipped or paused), and only when the comments
 * of its time are on the screen — `from` is the moment before which they
 * may not be (null: all of them are). A comment by the agent from its
 * start to a minute after it finished is something said.
 */
export type Said = readonly { by: string | null; at: number }[]
export function quietRun(r: Run, said: Said, from: number | null): boolean {
  if (r.state !== 'done' || !r.scheduled_for || r.run_now || r.via === 'hooks' || r.paused) return false
  if (!r.started_at || !r.finished_at || r.id.startsWith('~')) return false
  const start = Date.parse(r.started_at)
  const end = Date.parse(r.finished_at) + 60_000
  if (from !== null && start < from) return false
  return !said.some((c) => c.by === r.agent_id && c.at >= start && c.at <= end)
}

/** The list of runs with each run of two or more quiet ones in a row as one line. */
export type Folded = { run: Run } | { quiet: Run[] }
export function foldQuiet(runs: readonly Run[], quiet: (r: Run) => boolean): Folded[] {
  const out: Folded[] = []
  let held: Run[] = []
  const letGo = () => {
    if (held.length >= 2) out.push({ quiet: held })
    else for (const run of held) out.push({ run })
    held = []
  }
  for (const r of runs) {
    if (quiet(r)) held.push(r)
    else {
      letGo()
      out.push({ run: r })
    }
  }
  letGo()
  return out
}
