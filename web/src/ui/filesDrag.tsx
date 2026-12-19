import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './glyphs.jsx'
import { folderColor } from './kit/marks.jsx'
import { DOCS as W } from '../words/docs.js'

/**
 * Dragging in Files, made obvious.
 *
 * A row picked up is a small card that follows the pointer, in place of the
 * browser's ghost; every folder row and step of the path that would take it
 * is outlined the moment the drag starts, the one under the pointer fills,
 * and the card says where the drop would put it. Files from the desktop
 * light the same targets and say they would go up into them.
 */

/** A row being dragged onto a folder carries its id under this type. */
export const DRAGGED_FILE = 'application/x-tuff-file'

/** What is in the hand, and where it would land. */
export type Dragging = {
  /** The row picked up — or null for files dragged in from the desktop. */
  /** A folder carries its colour, which its glyph is drawn in. */
  row: { id: string; name: string; kind: string; folder_id: string | null; icon: IconName; tint?: number | null } | null
  /** The folder under the pointer that would take it (`id` null for the top level), or none, and its colour. */
  over: { id: string | null; name: string; tint?: number | null } | null
  /** Where the pointer was when the drag began, so the card is drawn there first. */
  at: { x: number; y: number }
}

/** What a list needs to offer its targets: what is held, and what to do with a drop. */
export type DragKit = {
  held: Dragging | null
  /** Whether what is held may land in this folder (`null`: the top level). */
  takes: (target: string | null) => boolean
  /** The pointer came onto a target, or left them all. */
  hover: (target: { id: string | null; name: string; tint?: number | null } | null) => void
  /** Let go over a target: a row moved, or files uploaded into it. */
  drop: (target: string | null, files: FileList | null) => void
}

/*
 * A one-pixel picture that draws nothing, given to the browser as the drag
 * image so the card below is the only thing in the hand. Made once, ahead,
 * because a picture not yet loaded is ignored by the browser on the drag
 * that first asks for it.
 */
const BLANK: HTMLImageElement | null = (() => {
  if (typeof Image === 'undefined') return null
  const img = new Image()
  img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
  return img
})()

/** Picks a row up: its id for whoever takes the drop, and no ghost of the browser's. */
export function pickUp(e: React.DragEvent, id: string): void {
  e.dataTransfer.setData(DRAGGED_FILE, id)
  e.dataTransfer.effectAllowed = 'move'
  if (BLANK?.complete) e.dataTransfer.setDragImage(BLANK, 0, 0)
}

/** Whether a drag carries one of Files' rows, or files from the desktop. */
export const carries = (e: React.DragEvent) => e.dataTransfer.types.includes(DRAGGED_FILE) || e.dataTransfer.types.includes('Files')

/**
 * What makes something a target — a folder's row, a step of the path. Drawn
 * by `.drop-target` (theme.css): a dashed outline while anything it could
 * take is held, filled while the pointer is on it. Nothing is drawn, and
 * nothing is taken, where the kit says no.
 */
export function dropTarget(kit: DragKit | undefined, id: string | null, name: string, tint: number | null = null) {
  const may = Boolean(kit?.held && kit.takes(id))
  const over = may && kit?.held?.over?.id === id && kit.held.over !== null
  return {
    'data-drop': may ? (over ? 'over' : 'ready') : undefined,
    onDragOver: (e: React.DragEvent) => {
      if (!kit || !carries(e) || !(kit.held ? kit.takes(id) : true)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = e.dataTransfer.types.includes('Files') ? 'copy' : 'move'
      if (kit.held?.over?.id !== id || kit.held.over === null) kit.hover({ id, name, tint })
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
      if (kit?.held?.over?.id === id) kit.hover(null)
    },
    onDrop: (e: React.DragEvent) => {
      if (!kit || !carries(e) || (kit.held && !kit.takes(id))) return
      e.preventDefault()
      /* Not the page's too: files dropped on a folder go into it, not
         into the place on the screen as well. */
      e.stopPropagation()
      kit.drop(id, e.dataTransfer.types.includes('Files') ? e.dataTransfer.files : null)
    },
  }
}

/**
 * Six dots at a row's left edge, under the pointer: this can be picked up.
 * The row itself still opens on a press; the dots are the grab cursor's.
 */
export function Grip() {
  return (
    <span
      aria-hidden
      data-grip
      title={W.dragToMove}
      className="absolute top-1/2 left-1 flex h-4 w-2 -translate-y-1/2 cursor-grab items-center justify-center text-ink-3 opacity-0 transition-opacity duration-150 ease-out on-group-hover:opacity-100 max-[1023px]:hidden"
    >
      <svg width="6" height="10" viewBox="0 0 6 10" fill="currentColor" aria-hidden>
        <circle cx="1" cy="1" r="1" />
        <circle cx="5" cy="1" r="1" />
        <circle cx="1" cy="5" r="1" />
        <circle cx="5" cy="5" r="1" />
        <circle cx="1" cy="9" r="1" />
        <circle cx="5" cy="9" r="1" />
      </svg>
    </span>
  )
}

/**
 * The card in the hand. It follows the pointer on transform alone — read
 * from the document's own `dragover`, at most once a frame — and says what
 * the drop would do: the row's name while it is over nothing, "Move to
 * Brand" over a folder, "Upload to Brand" for files from the desktop. It
 * comes in on opacity and a little scale, 150 ms, and not at all under
 * reduced motion (`.drag-card` in theme.css).
 */
export function DragCard({ held }: { held: Dragging }) {
  const box = useRef<HTMLDivElement>(null)
  const start = useRef(held.at)
  useEffect(() => {
    let x = start.current.x
    let y = start.current.y
    let frame = 0
    const place = () => {
      frame = 0
      if (box.current) box.current.style.transform = `translate(${x + 16}px, ${y + 12}px)`
    }
    const follow = (e: DragEvent) => {
      /* Firefox says nought for a drag over nothing: not a place to go. */
      if (!e.clientX && !e.clientY) return
      x = e.clientX
      y = e.clientY
      if (!frame) frame = requestAnimationFrame(place)
    }
    document.addEventListener('dragover', follow, true)
    return () => {
      document.removeEventListener('dragover', follow, true)
      cancelAnimationFrame(frame)
    }
  }, [])
  const files = held.row === null
  /* Files from the desktop bring the system's own picture of them; the card
     says only where they would go, and nothing over nowhere. */
  if (files && !held.over) return null
  const said = held.over ? (files ? W.uploadToName(held.over.name) : W.moveToName(held.over.name)) : (held.row?.name ?? '')
  return createPortal(
    <div
      ref={box}
      data-drag-card
      aria-hidden
      className="pointer-events-none fixed top-0 left-0 z-50"
      style={{ transform: `translate(${start.current.x + 16}px, ${start.current.y + 12}px)` }}
    >
      <div
        className="drag-card flex h-10 max-w-[288px] items-center gap-2 px-3 text-base text-ink"
        style={{ background: 'var(--panel)', borderRadius: 12, boxShadow: 'var(--float-shadow)' }}
      >
        {/* Over a folder, its glyph in the folder's colour — the accent for
            one nobody coloured, and for Files itself; a folder in the hand
            in its own. */}
        <Icon
          name={held.over ? 'folder' : (held.row?.icon ?? 'upload')}
          size={16}
          style={{
            color:
              held.over && held.over.tint != null
                ? folderColor(held.over.tint)
                : held.over
                  ? 'var(--accent)'
                  : held.row?.kind === 'folder'
                    ? folderColor(held.row.tint)
                    : 'var(--ink-2)',
          }}
        />
        <span data-drag-said className="truncate">
          {said}
        </span>
      </div>
    </div>,
    document.body,
  )
}
