import { useEffect, useState } from 'react'
import { formulas, isFormulaLanguage } from '@tracker/shared-schema'
import type { Typeset } from './formula.js'

/**
 * Formulas, typeset by KaTeX.
 *
 * This is what every screen carries: which words are a formula, the
 * formulas typeset so far, and when to ask. KaTeX itself — its code, its
 * stylesheet and its fonts — is `formula.ts`, a chunk of its own under
 * `assets/later/`, fetched the first time a formula is about to be on
 * screen. A page with no formula never asks for it.
 *
 * KaTeX is synchronous: once the chunk is here, a formula is typeset in
 * the frame that draws it, so a block or a line opened again is whole from
 * its first frame. Until it is, a formula is the words it is written in.
 */

export type { Typeset }
export { formulas, isFormulaLanguage }

/** Whether a typesetting is markup, rather than the reason there is none. */
export const isTypeset = (t: Typeset | null): t is Extract<Typeset, { html: string }> => !!t && 'html' in t

/**
 * A block's LaTeX, without the `$$` or `\[ \]` somebody pasted round it —
 * the block says it is a formula already.
 */
export function blockTex(code: string): string {
  const t = code.trim()
  if (t.length > 4 && t.startsWith('$$') && t.endsWith('$$')) return t.slice(2, -2).trim()
  if (t.length > 4 && t.startsWith('\\[') && t.endsWith('\\]')) return t.slice(2, -2).trim()
  return t
}

/* ---------------------------------------------------------- the chunk */

type Chunk = typeof import('./formula.js')
let chunk: Chunk | null = null
let coming: Promise<Chunk> | null = null
const waiting = new Set<() => void>()

/**
 * KaTeX, fetched once — and its two faces most formulas are set in,
 * so the first formula is not drawn in a stand-in font and drawn again a
 * moment later at another width. A second and a half at most for those.
 */
export function loadFormulas(): Promise<Chunk> {
  coming ??= import('./formula.js').then(
    async (m) => {
      try {
        await Promise.race([
          Promise.all([document.fonts.load('1em KaTeX_Main'), document.fonts.load('italic 1em KaTeX_Math')]),
          new Promise((r) => setTimeout(r, 1500)),
        ])
      } catch {
        /* A font refused is a formula drawn in the next face, not none. */
      }
      chunk = m
      for (const tell of waiting) tell()
      waiting.clear()
      return m
    },
    (e: unknown) => {
      /* Asked again next time: offline, or a deploy in between, is not for good. */
      coming = null
      throw e
    },
  )
  return coming
}

/** Whether KaTeX is here, so a formula can be typeset in this frame. */
export const formulasReady = (): boolean => chunk !== null

/*
 * Formulas typeset, by kind and words. KaTeX is quick, but a document of
 * two hundred formulas typeset again on every keystroke is not.
 */
const kept = new Map<string, Typeset>()

/** A formula typeset now, from what is kept or by KaTeX — null while KaTeX is not here. */
export function typesetNow(tex: string, display: boolean): Typeset | null {
  if (!chunk) return null
  const key = `${display ? 'd' : 'i'}\u0000${tex}`
  const had = kept.get(key)
  if (had) {
    kept.delete(key)
    kept.set(key, had)
    return had
  }
  const made = chunk.typeset(tex, display)
  kept.set(key, made)
  if (kept.size > 500) kept.delete(kept.keys().next().value as string)
  return made
}

/**
 * A formula, typeset — or null while KaTeX is not here, when it is the
 * words it is written in. `wanted` is whether to ask for KaTeX now: the
 * formula is near the screen and shown as one. The chunk failing to arrive
 * — offline — leaves it as its words.
 */
export function useFormula(tex: string, display: boolean, wanted: boolean): Typeset | null {
  const [, arrived] = useState(0)
  useEffect(() => {
    if (chunk || !wanted) return
    let gone = false
    const tell = () => !gone && arrived((n) => n + 1)
    waiting.add(tell)
    loadFormulas().catch(() => {})
    return () => {
      gone = true
      waiting.delete(tell)
    }
  }, [wanted])
  return chunk ? typesetNow(tex, display) : null
}
