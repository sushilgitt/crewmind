import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { asLine } from '../../data/runs.js'
import { type EndedRun, type PausedRun, type TaskRun, useRunOn } from '../../data/taskRuns.js'
import { RUNS as R } from '../../words/runs.js'
import { took } from '../taskDetail/runs.jsx'

/**
 * The line under a task's title on the board and the list while an agent
 * reached by runner works on it.
 *
 * *Claude Code · Editing src/auth.ts · 2 min* while it runs, *Claude Code ·
 * will start soon* while it waits; *Claude Code · stopped* or *couldn't
 * finish* for five seconds after it ends badly, and nothing once it is
 * done. One line, quiet, cut short where it runs out of room, with a dot
 * that breathes while it is at work.
 *
 * **It opens and closes rather than appearing.** A card that gains a line
 * grows by it, and what is under it moves down: the slot opens over 180 ms
 * (the row's height, through the grid's track, the one thing here that is
 * not a transform), the words fade and settle in with it, and closing is
 * the same backwards. A screen that opens on a run already going draws the
 * line in its first frame, with nothing to animate. Reduced motion gets
 * none of it.
 *
 * **And not under the pointer.** A line that opens moves everything below
 * its card in that column, or below its row in the list; with the pointer
 * there, what it was about to press is somewhere else. So the change waits
 * while the pointer is over the card or row or anything under it in its
 * column, and happens the moment it leaves — or after ten seconds, since
 * a pointer resting on a list is not a reason to say nothing for ever.
 */

/** How long a change waits for the pointer before it happens anyway. */
const HOLD_MOST = 10_000

/* --------------------------------------------- where the pointer is, once */

let px = -1
let py = -1
let installed = false
const waiting = new Set<() => void>()
let frame = 0

function ask(): void {
  if (frame || waiting.size === 0) return
  frame = requestAnimationFrame(() => {
    frame = 0
    for (const f of [...waiting]) f()
  })
}

function install(): void {
  if (installed || typeof document === 'undefined') return
  installed = true
  const at = (e: PointerEvent) => {
    /* A finger is nowhere between touches. */
    if (e.pointerType === 'touch') px = py = -1
    else {
      px = e.clientX
      py = e.clientY
    }
    ask()
  }
  const away = () => {
    px = py = -1
    ask()
  }
  document.addEventListener('pointermove', at, { passive: true, capture: true })
  document.addEventListener('pointerdown', at, { passive: true, capture: true })
  document.documentElement.addEventListener('pointerleave', away)
  window.addEventListener('blur', away)
  /* A scroll moves the cards under a still pointer. */
  document.addEventListener('scroll', ask, { passive: true, capture: true })
}

/** Whether the pointer is over the card or row this is in, or below it in its column. */
function underPointer(el: HTMLElement): boolean {
  if (px < 0) return false
  const zone = (el.closest('[data-card],[data-task]') as HTMLElement | null) ?? el
  const z = zone.getBoundingClientRect()
  return px >= z.left && px <= z.right && py >= z.top && py <= window.innerHeight
}

/** Calls `go` once the pointer is not in the way, or after `HOLD_MOST`; returns how to cancel. */
function whenClear(el: HTMLElement | null, go: () => void): () => void {
  install()
  if (!el || !underPointer(el)) {
    go()
    return () => {}
  }
  let done = false
  const finish = () => {
    if (done) return
    done = true
    waiting.delete(check)
    clearTimeout(t)
    go()
  }
  const check = () => {
    if (!underPointer(el)) finish()
  }
  const t = setTimeout(finish, HOLD_MOST)
  waiting.add(check)
  return () => {
    done = true
    waiting.delete(check)
    clearTimeout(t)
  }
}

/* ------------------------------------------------------------- the words */

type Said = { text: string; state: 'queued' | 'running' | 'paused' | 'failed' | 'stopped' }

function goingSaid(r: TaskRun, now: number): Said {
  /* Several agents on it: all named, and no step — one step under two
     names says one of them is doing it. */
  const who =
    r.also.length === 0 ? r.agent_name : r.also.length === 1 ? `${r.agent_name} + ${r.also[0]}` : `${r.agent_name} + ${r.also.length}`
  if (r.state === 'queued') return { text: `${who} · ${R.lineQueued}`, state: 'queued' }
  const step = r.step_title && r.also.length === 0 ? asLine(r.step_title) : ''
  const ms = r.started_at ? now - Date.parse(r.started_at) : 0
  /* Minutes, past the first: a number turning over every second under a
     title is a thing to look at, and this is not. */
  const parts = [who, step || R.lineWorking, ...(ms >= 60_000 ? [took(ms)] : [])]
  return { text: parts.join(' · '), state: 'running' }
}

/* Paused on it: still, and said until Continue or Stop. */
const pausedSaid = (h: PausedRun): Said => ({ text: `${h.agent_name} · ${R.linePaused}`, state: 'paused' })

const endedSaid = (e: EndedRun): Said => ({
  text: `${e.agent_name} · ${e.state === 'failed' ? R.lineFailed : R.lineStopped}`,
  state: e.state,
})

/* ------------------------------------------------------------- the line */

const EASE = 'cubic-bezier(0.23, 1, 0.32, 1)'
const MOVE_MS = 180

/* The dot: breathing while at work, still while waiting, a ring once ended. */
const DOT: Record<Said['state'], CSSProperties> = {
  running: { background: 'var(--accent)' },
  queued: { background: 'var(--ink-3)' },
  paused: { background: 'var(--ink-3)' },
  failed: { boxShadow: 'inset 0 0 0 1px var(--ink-3)' },
  stopped: { boxShadow: 'inset 0 0 0 1px var(--ink-3)' },
}

export function RunLine({ taskId, on, card = false, className = '' }: { taskId: string; on: boolean; card?: boolean; className?: string }) {
  const { run, paused, ended, now } = useRunOn(on ? taskId : null)
  const said = run ? goingSaid(run, now) : paused ? pausedSaid(paused) : ended ? endedSaid(ended) : null
  const want = said !== null
  const ref = useRef<HTMLDivElement>(null)
  /* Drawn whole in the first frame: a run already going is simply there. */
  const [open, setOpen] = useState(want)
  /* In the document: open, opening, or closing until its slot has shut. */
  const [here, setHere] = useState(want)
  /* What it last said, kept while it closes. */
  const [shown, setShown] = useState<Said | null>(said)
  const [moving, setMoving] = useState(false)

  if (said && (said.text !== shown?.text || said.state !== shown?.state)) setShown(said)

  /* Opening is put in the document shut first, so the browser has a shut
     slot to open from; then, once the pointer is clear, opened or closed. */
  useEffect(() => {
    if (want === open) return
    if (want && !here) {
      setHere(true)
      return
    }
    return whenClear(ref.current, () => {
      /* Its shut size read before it changes, or a slot that has only
         just gone in has no size to move from. */
      ref.current?.getBoundingClientRect()
      setMoving(true)
      setOpen(want)
    })
  }, [want, open, here])

  /* Shut: out of the document once the slot has closed. */
  useEffect(() => {
    if (open || want || !here) return
    const t = setTimeout(() => setHere(false), MOVE_MS + 40)
    return () => clearTimeout(t)
  }, [open, want, here])

  if (!here || !shown) return null
  return (
    <div
      ref={ref}
      data-run-line={open ? 'open' : 'shut'}
      data-run-state={shown.state}
      className={`grid motion-reduce:!transition-none ${className}`}
      style={{
        gridTemplateRows: open ? '1fr' : '0fr',
        transition: moving ? `grid-template-rows ${MOVE_MS}ms ${EASE}` : 'none',
      }}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={`flex h-5 min-w-px items-center gap-2 text-sm text-ink-3 motion-reduce:!transition-none ${card ? 'mt-1' : ''}`}
          style={{
            letterSpacing: 'var(--track-body)',
            /* Faded while it waits to close, so a line about a run that is
               over does not go on saying it while the pointer holds it. */
            opacity: open && want ? 1 : 0,
            transform: open ? 'none' : 'translateY(-4px)',
            transition: moving ? `opacity ${MOVE_MS}ms ${EASE}, transform ${MOVE_MS}ms ${EASE}` : 'none',
          }}
        >
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${shown.state === 'running' ? 'animate-pulse motion-reduce:animate-none' : ''}`}
            style={DOT[shown.state]}
          />
          <span data-run-line-said className="min-w-px truncate tabular-nums">
            {shown.text}
          </span>
        </div>
      </div>
    </div>
  )
}
