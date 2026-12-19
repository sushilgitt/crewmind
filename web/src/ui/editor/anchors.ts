import { Extension } from '@tiptap/react'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import { ySyncPluginKey } from 'y-prosemirror'
import { ANCHORED, BLOCK_ID } from '@tracker/shared-schema'
import { naming } from '../../data/blockLinks.js'

/**
 * A paragraph's and a heading's anchor in a document.
 *
 * The attribute, kept in the body and drawn as `data-block` so the screen
 * finds the block an address points at and offers a link to the one under
 * the hand. Not carried by a split (`keepOnSplit`): the line Enter makes
 * is a line of its own.
 *
 * And the naming, for a page that writes: after every edit made here, a
 * block with no anchor is given one and of two sharing one the newer is
 * given its own (`naming`). Not after an edit that came from the room —
 * every page in it would name the same block at once, each differently —
 * nor after the content was set from outside: a document opened is not a
 * document changed. Blocks that arrive without one from elsewhere are the
 * server's to name (`anchorState`, `mergeInto`), or the next edit here's.
 */
export const Anchors = Extension.create<{ name: boolean }>({
  name: 'anchors',
  addOptions: () => ({ name: false }),
  addGlobalAttributes: () => [
    {
      types: [...ANCHORED],
      attributes: {
        [BLOCK_ID]: {
          default: null,
          keepOnSplit: false,
          parseHTML: (el) => el.getAttribute('data-block'),
          renderHTML: (attrs) => (attrs[BLOCK_ID] ? { 'data-block': attrs[BLOCK_ID] } : {}),
        },
      },
    },
  ],
  addProseMirrorPlugins() {
    if (!this.options.name) return []
    return [
      new Plugin({
        key: new PluginKey('anchors'),
        appendTransaction(trs, was, state) {
          const ours = trs.filter((tr) => tr.docChanged && !tr.getMeta(ySyncPluginKey) && !tr.getMeta('preventUpdate'))
          if (ours.length === 0) return null
          const mapping = new Mapping()
          for (const tr of trs) mapping.appendMapping(tr.mapping)
          const named = naming(was.doc, state.doc, mapping)
          if (named.length === 0) return null
          const tr = state.tr
          for (const n of named) tr.setNodeAttribute(n.pos, BLOCK_ID, n.id)
          /* Not a step of its own to take back: undo takes back the edit, and the anchors made with it go with it. */
          return tr.setMeta('addToHistory', false)
        },
      }),
    ]
  },
})
