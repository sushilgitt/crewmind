/**
 * A formula written into words.
 *
 * `$E = mc^2$` in a line of text is LaTeX, as GitHub, Pandoc and every
 * Markdown editor a team has used read it. Nothing is stored for it: the
 * words are the formula, and three readers agree on where one starts and
 * stops by this one rule — the server reading an agent's Markdown
 * (`server/src/mcp/markdown.ts`), which keeps the words inside it as they
 * are rather than reading `_` and `*` in them as marks; a body drawn
 * read-only (`web/src/ui/Doc.tsx`); and a body open in the editor
 * (`web/src/ui/editor/formulas.ts`).
 *
 * Careful on purpose, because a dollar is money far more often than it is
 * mathematics. Pandoc's rule, and one more on each side:
 *
 * - the opening `$` has something other than a space after it, and no
 *   letter or digit before it — `US$5` is a price;
 * - the closing `$` has something other than a space before it, and no
 *   letter or digit after it — `$5 and $10`, `$5-$10` and `$HOME/$USER` are
 *   not formulas;
 * - both on one line, and not `$$`, which is a block of its own;
 * - a `$` after a backslash is a dollar sign, inside a formula and out.
 */

export type Formula = {
  /** Where it starts in the text: its opening `$`. */
  index: number
  /** The words as written, both dollars included. */
  text: string
  /** What is between them: the LaTeX. */
  tex: string
}

/* Longer than this is not one formula in a line but two dollars far apart. */
const MOST = 2000

const WORD = /[A-Za-z0-9]/
const SPACE = /\s/

/**
 * Every formula in a run of text, in order. Linear in its length: the
 * places a formula could close are found in one pass, and each opening is
 * matched against the next of them, so a line of ten thousand dollars is
 * read once and not ten thousand times.
 */
export function formulas(text: string): Formula[] {
  if (text.indexOf('$') === -1) return []
  const n = text.length
  /* Whether each `$` is a dollar sign: after an odd run of backslashes. */
  const opens: number[] = []
  const closes: number[] = []
  let slashes = 0
  for (let i = 0; i < n; i++) {
    const c = text[i]!
    if (c === '\\') {
      slashes++
      continue
    }
    const escaped = slashes % 2 === 1
    slashes = 0
    if (c !== '$' || escaped) continue
    const before = i > 0 ? text[i - 1]! : ''
    const after = i + 1 < n ? text[i + 1]! : ''
    /* `$$` is neither: a block's, or nothing. */
    if (before === '$' || after === '$') continue
    if (after && !SPACE.test(after) && !(before && WORD.test(before))) opens.push(i)
    if (before && !SPACE.test(before) && !(after && WORD.test(after))) closes.push(i)
  }
  const out: Formula[] = []
  let c = 0
  let line = -1
  let from = -1
  for (const o of opens) {
    if (o <= from) continue
    while (c < closes.length && closes[c]! < o + 2) c++
    if (c >= closes.length) break
    const close = closes[c]!
    if (close - o > MOST) continue
    /* The next line's end after the opening — found once per stretch. */
    if (line < o) {
      line = text.indexOf('\n', o)
      if (line === -1) line = n
    }
    if (close > line) continue
    out.push({ index: o, text: text.slice(o, close + 1), tex: text.slice(o + 1, close) })
    from = close
  }
  return out
}

/** Whether a code block's language makes it a formula: GitHub's ```` ```math ````. */
export function isFormulaLanguage(language: unknown): boolean {
  return typeof language === 'string' && /^(math|katex)$/i.test(language.trim())
}
