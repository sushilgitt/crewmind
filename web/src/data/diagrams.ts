import { useEffect, useRef, useState } from 'react'
import type { Drawn } from './diagram.js'
import { looksLikeMermaid } from './mermaidText.js'

export { looksLikeMermaid }

/**
 * A code block in Mermaid, drawn as its diagram.
 *
 * This is what every screen carries: whether a block is a diagram, the
 * pictures drawn so far, and when to ask for one. Mermaid itself is
 * `diagram.ts`, a chunk of its own and a large one, fetched the first time
 * a diagram comes near the screen. A page with no diagram never asks for it;
 * a page with one asks only as it scrolls into reach.
 */

export type { Drawn }

/** Whether a block's language says it is a diagram. */
export function isDiagram(language: unknown): boolean {
  return typeof language === 'string' && /^(mermaid|mmd)$/i.test(language.trim())
}

/**
 * Whether a block is a diagram: its language says so, or it has none —
 * Auto detect — and its words read as Mermaid ("Known without a fence").
 */
export function isDiagramBlock(language: unknown, code: string): boolean {
  if (isDiagram(language)) return true
  return (language === null || language === undefined || language === '') && looksLikeMermaid(code)
}

/** Whether a drawing is a picture, rather than the reason there is none. */
export const isPicture = (d: Drawn | null): d is Extract<Drawn, { src: string }> => !!d && 'src' in d

/* ---------------------------------------------------------- the chunk */

type Chunk = typeof import('./diagram.js')
let coming: Promise<Chunk> | null = null

function loadDiagrams(): Promise<Chunk> {
  coming ??= import('./diagram.js').catch((e: unknown) => {
    /* Asked again next time: offline, or a deploy in between, is not for good. */
    coming = null
    throw e
  })
  return coming
}

/*
 * The pictures drawn, by theme and words — a block opened again, or the
 * same block in the editor and in a comment, is drawn whole from its first
 * frame. Kept for the window's life; a few dozen at most.
 */
const drawn = new Map<string, Drawn>()
const keyOf = (code: string, dark: boolean) => `${dark ? 'd' : 'l'}\u0000${code}`
function remember(key: string, d: Drawn) {
  drawn.delete(key)
  drawn.set(key, d)
  if (drawn.size > 48) drawn.delete(drawn.keys().next().value as string)
}

/**
 * A block's picture, drawn ahead for a surface about to show it — the
 * preview — or the one drawn already. Null when it cannot come: offline.
 */
export function drawAhead(code: string): Promise<Drawn | null> {
  const dark = darkNow()
  const key = keyOf(code, dark)
  const had = drawn.get(key)
  if (had) return Promise.resolve(had)
  return loadDiagrams()
    .then((c) => c.draw(code, dark))
    .then(
      (d) => {
        remember(key, d)
        return d
      },
      () => null,
    )
}

/** Whether a block's picture is drawn already, in the window's theme. */
export const drawnAlready = (code: string): boolean => drawn.has(keyOf(code, darkNow()))

/* --------------------------------------------------------- the theme */

const darkNow = () =>
  document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme: dark)').matches

/** Whether the window is dark now, and again whenever the theme changes. */
function useDark(): boolean {
  const [dark, setDark] = useState(darkNow)
  useEffect(() => {
    const look = () => setDark(darkNow())
    const watch = new MutationObserver(look)
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    look()
    return () => watch.disconnect()
  }, [])
  return dark
}

/* ------------------------------------------------------------ in reach */

/** The nearest box that scrolls an element up and down, or null for the window. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY
    if (y === 'auto' || y === 'scroll') return p
  }
  return null
}

/**
 * Whether an element has come within a screen of the window — and stays
 * so once it has: a diagram is fetched as it is about to be seen, and
 * drawn before it is, not when it is already in view.
 */
export function useNear(el: React.RefObject<HTMLElement | null>, wanted: boolean): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (near || !wanted) return
    const node = el.current
    if (!node || typeof IntersectionObserver === 'undefined') return setNear(true)
    /* Measured against the column that scrolls it, not the window: a
       scroller clips what is outside it, and a margin round the window
       would never see a block a screen down the column. */
    const watch = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && setNear(true), {
      root: scrollerOf(node),
      rootMargin: '100% 0px',
    })
    watch.observe(node)
    return () => watch.disconnect()
  }, [el, near, wanted])
  return near
}

/**
 * A block's diagram, in the window's theme: a picture, the reason there is
 * none, or null while there is neither — the block is its code until then.
 *
 * `wanted` is whether to draw now: the block is near the screen and shown
 * as a diagram. A change of words or of theme keeps the last picture up
 * until the next one is drawn, so nothing goes back to code for a moment.
 * The chunk failing to arrive — offline — leaves the block as its code.
 */
export function useDiagram(code: string, wanted: boolean): Drawn | null {
  const dark = useDark()
  const key = keyOf(code, dark)
  const [shown, setShown] = useState<{ key: string; d: Drawn } | null>(() => {
    const had = drawn.get(key)
    return had ? { key, d: had } : null
  })
  const up = useRef(false)
  up.current = shown !== null
  useEffect(() => {
    const had = drawn.get(key)
    if (had) return setShown({ key, d: had })
    if (!wanted) return
    let gone = false
    /* A diagram already up is being changed — typed into by somebody
       else, or the theme turned — so a burst of changes is drawn once. */
    const wait = up.current ? 120 : 0
    const t = setTimeout(() => {
      loadDiagrams()
        .then((c) => c.draw(code, dark))
        .then(
          (d) => {
            remember(key, d)
            if (!gone) setShown({ key, d })
          },
          () => {},
        )
    }, wait)
    return () => {
      gone = true
      clearTimeout(t)
    }
  }, [key, wanted, code, dark])
  return shown?.d ?? null
}
