import katex from 'katex'
import 'katex/dist/katex.min.css'

/**
 * A formula typeset, in a chunk of its own.
 *
 * Nothing imports this file but the one `import()` in `formulas.ts`, so
 * KaTeX, its stylesheet and its fonts arrive only when a formula is about
 * to be on screen. KaTeX is synchronous once it is here: every formula
 * after the first is drawn whole in the frame that asks for it.
 *
 * What comes back is markup put into the page, so the words are treated as
 * hostile, as a diagram's are: KaTeX told to trust nothing — no `\href`,
 * `\url`, `\includegraphics` or `\html…` — with its expansion and sizes
 * bounded, and what it writes passed through an allow-list of the elements
 * and attributes KaTeX itself makes before it is handed back.
 */

/** A formula, typeset: its markup. Or why it could not be, in KaTeX's words. */
export type Typeset = { html: string } | { error: string }

/* Longer than a formula anybody writes by hand; past it, the words are shown. */
const LONGEST = 10_000

/* What KaTeX writes, and nothing else: its HTML spans, the SVG of its
   roots, arrows and strikes, and the MathML a screen reader reads. */
const ELEMENTS = new Set([
  'span',
  'br',
  'svg',
  'path',
  'line',
  'rect',
  'g',
  'math',
  'semantics',
  'annotation',
  'mrow',
  'mi',
  'mn',
  'mo',
  'ms',
  'mtext',
  'mspace',
  'msup',
  'msub',
  'msubsup',
  'mfrac',
  'msqrt',
  'mroot',
  'mstyle',
  'mpadded',
  'mphantom',
  'menclose',
  'mover',
  'munder',
  'munderover',
  'mtable',
  'mtr',
  'mtd',
  'mlabeledtr',
  'merror',
])

const ATTRIBUTES = new Set([
  'class',
  'style',
  'aria-hidden',
  'xmlns',
  'encoding',
  'width',
  'height',
  'viewbox',
  'preserveaspectratio',
  'd',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'rx',
  'ry',
  'fill',
  'stroke',
  'stroke-width',
  'display',
  'mathvariant',
  'mathcolor',
  'mathbackground',
  'mathsize',
  'stretchy',
  'fence',
  'separator',
  'lspace',
  'rspace',
  'accent',
  'accentunder',
  'displaystyle',
  'scriptlevel',
  'columnalign',
  'columnlines',
  'columnspacing',
  'rowalign',
  'rowlines',
  'rowspacing',
  'frame',
  'framespacing',
  'equalrows',
  'equalcolumns',
  'side',
  'linethickness',
  'minsize',
  'maxsize',
  'movablelimits',
  'symmetric',
  'largeop',
  'notation',
  'depth',
  'voffset',
  'form',
  'scriptminsize',
])

/* A style that could fetch or run anything: an address, an old expression. */
const ACTING = /url\s*\(|expression\s*\(|@import|javascript:|behavior\s*:/i

/** KaTeX's markup with anything it would not have written taken out. Parsed inert, in a template. */
function scrubbed(html: string): { html: string; error: string | null } {
  const t = document.createElement('template')
  t.innerHTML = html
  let error: string | null = null
  const walk = (el: Element) => {
    for (const kid of [...el.children]) {
      if (!ELEMENTS.has(kid.localName)) {
        kid.remove()
        continue
      }
      for (const a of [...kid.attributes]) {
        const name = a.name.toLowerCase()
        if (name === 'title' && kid.classList.contains('katex-error')) {
          error ??= a.value
          kid.removeAttribute(a.name)
        } else if (!ATTRIBUTES.has(name) || /javascript:/i.test(a.value) || (name === 'style' && ACTING.test(a.value))) {
          kid.removeAttribute(a.name)
        }
      }
      walk(kid)
    }
  }
  walk(t.content as unknown as Element)
  /* KaTeX says a formula it could not read by drawing its words in red with
     the reason as a tooltip; here that is the words and a line under them. */
  if (t.content.querySelector('.katex-error')) return { html: '', error: error ?? '' }
  return { html: t.innerHTML, error: null }
}

/** KaTeX's reason, without its name in front: "Undefined control sequence: \foo at position 3". */
function reason(said: string): string {
  return (
    said
      .replace(/^KaTeX parse error:\s*/i, '')
      .replace(/^ParseError:\s*/i, '')
      .split('\n')[0]
      ?.trim() ?? ''
  )
}

/**
 * A formula as markup: `display` for a block of its own, centred and full
 * size; inline otherwise, in the line's own size.
 */
export function typeset(tex: string, display: boolean): Typeset {
  if (tex.length > LONGEST) return { error: '' }
  try {
    const html = katex.renderToString(tex, {
      displayMode: display,
      output: 'htmlAndMathml',
      /* Nothing in a formula may link, load or set markup of its own. */
      trust: false,
      strict: 'ignore',
      throwOnError: false,
      /* A `\rule` or a space no wider than ten ems, and no macro expanded more than a thousand times. */
      maxSize: 10,
      maxExpand: 1000,
      /* A fresh table each time, so one formula's `\gdef` never reaches another's. */
      macros: {},
      errorColor: 'currentColor',
    })
    const out = scrubbed(html)
    return out.error === null ? { html: out.html } : { error: reason(out.error) }
  } catch (e) {
    return { error: reason(e instanceof Error ? e.message : '') }
  }
}
