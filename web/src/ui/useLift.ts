import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * A short list carried into another order — a project's tools, in its
 * column and in Settings.
 *
 * The board's feel: a press that moves past a few pixels lifts the item,
 * which follows the hand with the board's carried shadow, and the others
 * step aside into the places they will have — transform only, on one short
 * curve, so nothing is laid out again while it moves and nothing jerks. Let
 * go, the new order is answered; Escape puts it back. A pointer, not a
 * finger: on a touch screen a press on a tool is a press that opens it.
 * Rows read in either direction — a column, or chips in a line — by the
 * centre nearest the hand.
 */
const THRESHOLD = 6
const LIFTED = '0 4px 12px rgb(0 0 0 / 0.16)'

type Start = {
  id: string
  from: number
  x0: number
  y0: number
  rects: DOMRect[]
  started: boolean
}

/** What one item wears: its handlers, and where it stands while something is carried. */
export type Lift = (
  id: string,
  style?: React.CSSProperties,
) => {
  'data-lift': string
  'data-lifted': true | undefined
  style: React.CSSProperties
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void
  onClickCapture: (e: React.MouseEvent) => void
}

export function useLift(
  ids: readonly string[],
  enabled: boolean,
  onMove: (id: string, to: number) => void,
): { lift: Lift; carrying: string | null } {
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; dx: number; dy: number } | null>(null)
  const start = useRef<Start | null>(null)
  /* The list being carried in: it says so (`data-dragging`) while it is,
     and for one pointer move after (`data-lift-settling`), so no hover
     ground lights or travels under rows that are sliding — theme.css and
     `Fluid`. */
  const list = useRef<HTMLElement | null>(null)
  /* The click a carry ends in is not a press on the row. */
  const carriedNow = useRef(false)
  const idsNow = useRef(ids)
  idsNow.current = ids
  const moveNow = useRef(onMove)
  moveNow.current = onMove

  const dragNow = useRef(drag)
  dragNow.current = drag
  const stop = useCallback((commit: boolean) => {
    const s = start.current
    const d = dragNow.current
    start.current = null
    setDrag(null)
    const el = list.current
    list.current = null
    if (el && s?.started) {
      el.removeAttribute('data-dragging')
      /* Hover comes back on the next move of the hand, not on rows that
         have just been laid down under a pointer that did not move. */
      el.setAttribute('data-lift-settling', '')
      const wake = () => {
        el.removeAttribute('data-lift-settling')
        window.removeEventListener('pointermove', wake, { capture: true })
      }
      window.addEventListener('pointermove', wake, { capture: true })
    }
    if (!s?.started) return
    if (commit && d && d.to !== d.from) moveNow.current(d.id, d.to)
    carriedNow.current = true
    setTimeout(() => {
      carriedNow.current = false
    }, 0)
  }, [])

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const s = start.current
      if (!s) return
      const dx = e.clientX - s.x0
      const dy = e.clientY - s.y0
      if (!s.started) {
        if (Math.hypot(dx, dy) < THRESHOLD) return
        s.started = true
        list.current?.setAttribute('data-dragging', '')
      }
      const own = s.rects[s.from]!
      const cx = own.left + own.width / 2 + dx
      const cy = own.top + own.height / 2 + dy
      let to = s.from
      let best = Number.POSITIVE_INFINITY
      s.rects.forEach((r, i) => {
        const d = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy)
        if (d < best) {
          best = d
          to = i
        }
      })
      setDrag({ id: s.id, from: s.from, to, dx, dy })
    }
    const up = () => stop(true)
    const cancel = () => stop(false)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && start.current?.started) {
        e.preventDefault()
        stop(false)
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key)
    }
  }, [stop])

  const lift: Lift = (id, style = {}) => {
    const s = start.current
    let place: React.CSSProperties = {}
    if (drag && s) {
      const i = idsNow.current.indexOf(id)
      if (id === drag.id) {
        place = {
          transform: `translate(${drag.dx}px, ${drag.dy}px)`,
          boxShadow: LIFTED,
          /* Carried over the others, so on a ground of its own, opaque — the
             selected one's ground laid over it, never a see-through wash
             over the rows it crosses. */
          background: style.background
            ? `linear-gradient(${String(style.background)}, ${String(style.background)}), var(--card)`
            : 'var(--card)',
          zIndex: 2,
          position: 'relative',
          transition: 'none',
          cursor: 'grabbing',
        }
      } else {
        const toward =
          drag.from < drag.to && i > drag.from && i <= drag.to ? i - 1 : drag.to < drag.from && i >= drag.to && i < drag.from ? i + 1 : i
        const here = s.rects[i]
        const there = s.rects[toward]
        place = {
          transform: here && there && toward !== i ? `translate(${there.left - here.left}px, ${there.top - here.top}px)` : 'none',
          transition: 'transform 150ms var(--ease-out)',
        }
      }
    }
    return {
      'data-lift': id,
      'data-lifted': drag?.id === id || undefined,
      style: { ...style, ...place },
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (!enabled || e.button !== 0 || e.pointerType === 'touch') return
        const host = e.currentTarget.closest<HTMLElement>('[data-lift-list]')
        if (!host) return
        list.current = host
        const els = [...host.querySelectorAll<HTMLElement>('[data-lift]')]
        const from = els.findIndex((el) => el.dataset.lift === id)
        if (from === -1) return
        start.current = { id, from, x0: e.clientX, y0: e.clientY, rects: els.map((el) => el.getBoundingClientRect()), started: false }
      },
      onClickCapture: (e: React.MouseEvent) => {
        if (!carriedNow.current) return
        e.preventDefault()
        e.stopPropagation()
      },
    }
  }

  return { lift, carrying: drag?.id ?? null }
}
