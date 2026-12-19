import { Extension } from '@tiptap/react'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as Prose } from '@tiptap/pm/model'
import { blockTex, formulas, formulasReady, isFormulaLanguage, isTypeset, loadFormulas, typesetNow } from '../../data/formulas.js'

/**
 * Formulas in a body open in the editor.
 *
 * `$…$` in a line is drawn typeset where the caret is not, and is its words
 * where it is: nothing is stored for it, the words are the formula, as an
 * address stored as words is drawn as a link (`autolink.ts`). A decoration
 * rather than a node, so the words an agent wrote, a paste and the Markdown
 * that comes back are the same words, and a body opened to read is never
 * written back changed.
 *
 * - The typeset formula stands after its words, which are hidden while it
 *   does; the caret going inside them — a press on the formula, an arrow
 *   into it — shows them, and leaving shows the formula again.
 * - From beside it, ← and → step into it rather than over it, and
 *   Backspace chooses it whole first, so nothing invisible is taken out.
 * - `$$` and Return on a line of its own makes a formula block, and a
 *   pasted `$$ … $$` becomes one, drawn at once.
 *
 * KaTeX is asked for the first time this editor holds a formula; until it
 * is here a formula is its words. Not in code, and not inside a link.
 */

type Found = { from: number; to: number; tex: string }
type State = { found: Found[]; focused: boolean; deco: DecorationSet }

const key = new PluginKey<State>('formulas')

function find(doc: Prose): Found[] {
  const out: Found[] = []
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false
    if (!node.isText) return true
    if (node.marks.some((m) => m.type.name === 'link' || m.type.spec.code)) return false
    for (const f of formulas(node.text ?? '')) out.push({ from: pos + f.index, to: pos + f.index + f.text.length, tex: f.tex })
    return false
  })
  return out
}

/** Whether there is a formula block anywhere in the body. */
function hasBlock(doc: Prose): boolean {
  let found = false
  doc.descendants((n) => {
    if (found) return false
    if (n.type.name === 'codeBlock' && isFormulaLanguage(n.attrs.language)) found = true
    return !found && !n.isTextblock
  })
  return found
}

/** Whether the selection is inside a formula's words, or takes in any of them. */
const touching = (state: EditorState, f: Found) => state.selection.from < f.to && state.selection.to > f.from

function draw(state: EditorState, found: Found[], focused: boolean): DecorationSet {
  if (found.length === 0) return DecorationSet.empty
  const out: Decoration[] = []
  for (const f of found) {
    if (focused && touching(state, f)) {
      out.push(Decoration.inline(f.from, f.to, { class: 'formula-words', 'data-formula-words': '' }))
      continue
    }
    const t = formulasReady() ? typesetNow(f.tex, false) : null
    if (!t) continue
    if (!isTypeset(t)) {
      out.push(Decoration.inline(f.from, f.to, { class: 'formula-broken', title: t.error, 'data-formula-broken': '' }))
      continue
    }
    out.push(Decoration.inline(f.from, f.to, { class: 'formula-hidden' }))
    out.push(
      Decoration.widget(
        f.to,
        () => {
          const s = document.createElement('span')
          s.className = 'formula-inline'
          s.contentEditable = 'false'
          s.dataset.formulaInline = ''
          /* KaTeX's markup with trust off, passed through an allow-list — `data/formula.ts`. */
          s.innerHTML = t.html
          return s
        },
        { side: -1, key: `formula\u0000${f.tex}`, ignoreSelection: true, marks: [] },
      ),
    )
  }
  return DecorationSet.create(state.doc, out)
}

/** The formula whose drawing is at a point of the page, by where its widget stands. */
function formulaAt(view: EditorView, target: EventTarget | null): Found | null {
  const el = (target as HTMLElement | null)?.closest?.('[data-formula-inline]')
  if (!el || !view.dom.contains(el)) return null
  const at = view.posAtDOM(el, 0)
  return key.getState(view.state)?.found.find((f) => f.to === at) ?? null
}

/** The formula the caret stands just after, or just before, while it is drawn typeset. */
function beside(state: EditorState, side: 'after' | 'before'): Found | null {
  const { selection } = state
  if (!selection.empty || !formulasReady()) return null
  const at = selection.from
  const f = key.getState(state)?.found.find((f) => (side === 'after' ? f.to === at : f.from === at))
  return f && isTypeset(typesetNow(f.tex, false)) ? f : null
}

/** Mermaid's paste, for `$$ … $$`: a block in math, the caret on the line after it. */
function pasted(view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData
  if (!view.editable || !data || data.files.length > 0) return false
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n').trim()
  if (!(text.length > 4 && text.startsWith('$$') && text.endsWith('$$'))) return false
  const tex = blockTex(text)
  if (!tex || tex.includes('$$')) return false
  const { state } = view
  if (state.selection.$from.parent.type.spec.code) return false
  const type = state.schema.nodes.codeBlock
  const paragraph = state.schema.nodes.paragraph
  if (!type) return false
  const block = type.create({ language: 'math' }, state.schema.text(tex))
  const tr = state.tr.replaceSelectionWith(block, false)
  let at = -1
  tr.doc.descendants((n, pos) => {
    if (at >= 0) return false
    if (n === block) at = pos
    return at < 0
  })
  if (at >= 0) {
    const after = at + block.nodeSize
    const next = tr.doc.nodeAt(after)
    if (!(next?.isTextblock && !next.type.spec.code) && paragraph) tr.insert(after, paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, after + 1))
  }
  view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
  return true
}

export const Formulas = Extension.create({
  name: 'formulas',
  /* Ahead of the kit's keys: Return on `$$`, and the arrows beside a formula. */
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      /* `$$` alone on a line, and Return: a formula block with the caret in it. */
      Enter: ({ editor }) => {
        const { state } = editor
        const { $from, empty } = state.selection
        const type = state.schema.nodes.codeBlock
        if (!empty || !type || $from.parent.type.name !== 'paragraph' || $from.parent.textContent !== '$$') return false
        if ($from.parentOffset !== 2) return false
        const index = $from.index(-1)
        if (!$from.node(-1).canReplaceWith(index, index + 1, type)) return false
        const start = $from.start()
        const tr = state.tr.delete(start, start + 2).setBlockType(start, start, type, { language: 'math' })
        editor.view.dispatch(tr)
        return true
      },
      ArrowLeft: ({ editor }) => {
        const f = beside(editor.state, 'after')
        if (!f) return false
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, f.to - 1)))
        return true
      },
      ArrowRight: ({ editor }) => {
        const f = beside(editor.state, 'before')
        if (!f) return false
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, f.from + 1)))
        return true
      },
      /* Chosen whole first, so the words a drawing stands for are not taken out unseen. */
      Backspace: ({ editor }) => {
        const f = beside(editor.state, 'after')
        if (!f) return false
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, f.from, f.to)))
        return true
      },
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<State>({
        key,
        state: {
          init: (_, state) => {
            const found = find(state.doc)
            return { found, focused: false, deco: draw(state, found, false) }
          },
          apply: (tr, old, _before, after) => {
            const meta = tr.getMeta(key) as { focused?: boolean; ready?: boolean } | undefined
            if (!tr.docChanged && !tr.selectionSet && !meta) return old
            const found = tr.docChanged ? find(after.doc) : old.found
            const focused = meta?.focused ?? old.focused
            return { found, focused, deco: draw(after, found, focused) }
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.deco ?? null,
          handlePaste: (view, event) => pasted(view, event),
          handleDOMEvents: {
            /* A press on a formula puts the caret in its words, at their end. */
            mousedown: (view, event) => {
              if (!view.editable || event.button !== 0) return false
              const f = formulaAt(view, event.target)
              if (!f) return false
              event.preventDefault()
              view.focus()
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, f.to - 1)))
              return true
            },
            focus: (view) => {
              view.dispatch(view.state.tr.setMeta(key, { focused: true }).setMeta('addToHistory', false))
              return false
            },
            blur: (view) => {
              view.dispatch(view.state.tr.setMeta(key, { focused: false }).setMeta('addToHistory', false))
              return false
            },
          },
        },
        view: (view) => {
          let gone = false
          let asked = false
          const want = (state: EditorState) => {
            if (asked || formulasReady()) return
            if (!key.getState(state)?.found.length && !hasBlock(state.doc)) return
            asked = true
            void loadFormulas().then(
              () => {
                if (!gone) view.dispatch(view.state.tr.setMeta(key, { ready: true }).setMeta('addToHistory', false))
              },
              () => {
                asked = false
              },
            )
          }
          want(view.state)
          /* Opened with the caret already in it: the formula under the caret is its words. */
          const frame = requestAnimationFrame(() => {
            if (!gone && view.hasFocus() && !key.getState(view.state)?.focused)
              view.dispatch(view.state.tr.setMeta(key, { focused: true }).setMeta('addToHistory', false))
          })
          return {
            update: (v, before) => {
              if (v.state.doc !== before.doc) want(v.state)
            },
            destroy: () => {
              gone = true
              cancelAnimationFrame(frame)
            },
          }
        },
      }),
    ]
  },
})
