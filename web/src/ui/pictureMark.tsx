import { type ImgHTMLAttributes, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from './glyphs.jsx'

/**
 * A picture that will not load, said as its mark and its name on the
 * ground kept for it.
 *
 * A phone's HEIC this browser does not read, or bytes a rebuilt disk lost:
 * the browser drew its broken frame there, or a grey box with nothing in
 * it. It lies over the picture's own place, which keeps its size, so
 * nothing around it moves when the picture gives up. The same in a room's
 * message, its gallery, what was shared in it, and a document.
 */
export function PictureMark({ name, video = false }: { name: string; video?: boolean }) {
  return (
    <span
      data-picture-mark
      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center text-ink-2"
    >
      <Icon name={video ? 'camera' : 'image'} size={20} />
      <span className="w-full truncate text-xs">{name}</span>
    </span>
  )
}

/**
 * A picture already given up on before anybody listened: the same address
 * failed a moment earlier elsewhere on the screen — the room's Media tile
 * and the message hold one — and the browser answered the second from
 * what it knew, its `error` gone by before the element was on the page.
 * Asked after drawing: complete, no size, and a decode that fails. The
 * decode is the answer, so an SVG with no size of its own is not taken for
 * a lost one.
 */
export function whenLost(img: HTMLImageElement | null | undefined, then: () => void): void {
  if (!img?.getAttribute('src') || !img.complete || img.naturalWidth > 0) return
  img.decode().catch(then)
}

/**
 * A picture that gives up on an address that failed, and tries the next
 * one it is handed.
 *
 * Every picture's address is signed for the hour, and a screen opens on
 * the answer this device kept from last time (`data/memory.ts`), so
 * opened the next morning every picture on it asks with a signature that
 * has run out: refused, 403, a moment before the server's new answer
 * brings a new address for each. The rows hid the picture on that first
 * refusal by writing `display: none` onto the element itself — which
 * nothing took off again when the new address came, so every picture in
 * view when the page opened stayed hidden for the visit. Lost
 * is now an address, kept as state: a new one is drawn afresh, and `lost`
 * (or nothing) stands in only for the one that failed.
 */
export function Picture({
  src,
  lost = null,
  ...img
}: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onError' | 'alt'> & { src: string; lost?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null)
  const ref = useRef<HTMLImageElement>(null)
  /* Drawn with an address that had already failed — `whenLost`. */
  useLayoutEffect(() => whenLost(ref.current, () => setFailed(src)), [src])
  if (failed === src) return lost
  return <img ref={ref} src={src} alt="" {...img} onError={(e) => setFailed(e.currentTarget.getAttribute('src'))} />
}
