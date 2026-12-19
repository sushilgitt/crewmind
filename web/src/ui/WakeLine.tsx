import { useState } from 'react'
import type { Wakes } from '../data/wakes.js'
import { COMMENTS } from '../words/comments.js'
import { WAKES as W } from '../words/wakes.js'

/** What the line under a field says of a send, or nothing. */
export function wakeSaid(w: Wakes): string {
  if (w.note) return COMMENTS.note
  return [w.wakes.length ? W.wakes(w.wakes) : '', w.untold.length ? W.untold(w.untold) : ''].filter(Boolean).join(' · ')
}

/**
 * The quiet line under a comment's field: who sending it wakes. Always a
 * line tall where an agent could be named, so the field and what is under
 * it never move when it speaks; the words fade in and out in it, as the
 * typing line's do in a room. Its last words stay while it fades.
 */
export function WakeLine({ said, className = '' }: { said: string; className?: string }) {
  const [shown, setShown] = useState('')
  if (said && said !== shown) setShown(said)
  return (
    <div
      data-wake-line
      data-wakes={said ? '' : undefined}
      aria-live="polite"
      className={`flex h-5 shrink-0 items-center text-sm text-ink-3 transition-opacity duration-200 ease-[var(--ease-out)] motion-reduce:transition-none ${className}`}
      style={{ opacity: said ? 1 : 0 }}
    >
      <span data-wake-words className="min-w-px truncate">
        {said || shown}
      </span>
    </div>
  )
}
