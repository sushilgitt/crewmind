import type { Node as PmNode } from '@tiptap/pm/model'
import type { Mappable } from '@tiptap/pm/transform'
import { ANCHORED, BLOCK_ID, isBlockId, newBlockId } from '@tracker/shared-schema'

/*
 * A link to a paragraph of a document.
 * What the editor and the screen need of it, apart from both so the tests
 * can ask it without either.
 */

/** The anchor an address points at, from its `#…`; null for none or one that is not an anchor. */
export function anchorOfHash(hash: string): string | null {
  let said = hash.startsWith('#') ? hash.slice(1) : hash
  try {
    said = decodeURIComponent(said)
  } catch {
    return null
  }
  return isBlockId(said) ? said : null
}

/** The address of a block: the document's own, the block's anchor after `#`. */
export function linkTo(href: string, id: string): string {
  const u = new URL(href)
  u.hash = id
  return u.href
}

const anchoredHere = (n: PmNode) => ANCHORED.includes(n.type.name)

/** Each anchored block of a document, with where it stands: in document order. */
function blocksOf(doc: PmNode): { pos: number; node: PmNode }[] {
  const out: { pos: number; node: PmNode }[] = []
  doc.descendants((node, pos) => {
    if (anchoredHere(node)) {
      out.push({ pos, node })
      return false
    }
    /* Nothing that holds no blocks holds one that is anchored. */
    return !node.isTextblock && !node.isAtom
  })
  return out
}

/**
 * Which blocks of `doc` need an anchor after an edit made here, and which
 * one each is given: those with none — a line just made — and every block
 * but one of those that share one.
 *
 * Of blocks sharing an anchor — a block cut in two copies its attributes
 * into both halves, a block pasted from elsewhere in the document brings
 * its own — the one that keeps it is the one that stood where the anchor
 * stood before the edit (`was`, through the edit's `mapping`): the first
 * half of a split, the original of a copy. Unless that one is now empty
 * and another is not: Enter at the start of a paragraph leaves an empty
 * line where it began, and the words a link pointed at went down a line.
 */
export function naming(was: PmNode, doc: PmNode, mapping: Mappable): { pos: number; id: string }[] {
  const before = new Map<string, number>()
  for (const b of blocksOf(was)) {
    const id = b.node.attrs[BLOCK_ID]
    if (isBlockId(id) && !before.has(id)) before.set(id, b.pos)
  }
  const now = blocksOf(doc)
  const byId = new Map<string, { pos: number; node: PmNode }[]>()
  const out: { pos: number; id: string }[] = []
  const taken = new Set<string>()
  for (const b of now) {
    const id = b.node.attrs[BLOCK_ID]
    if (!isBlockId(id)) continue
    taken.add(id)
    const same = byId.get(id)
    if (same) same.push(b)
    else byId.set(id, [b])
  }
  const fresh = () => {
    let id = newBlockId()
    while (taken.has(id)) id = newBlockId()
    taken.add(id)
    return id
  }
  for (const b of now) if (!isBlockId(b.node.attrs[BLOCK_ID])) out.push({ pos: b.pos, id: fresh() })
  for (const [id, same] of byId) {
    if (same.length < 2) continue
    const stood = before.get(id)
    const at = stood === undefined ? -1 : mapping.map(stood, 1)
    let keeper = same.find((b) => b.pos === at) ?? same[0]!
    if (keeper.node.content.size === 0) keeper = same.find((b) => b.node.content.size > 0) ?? keeper
    for (const b of same) if (b !== keeper) out.push({ pos: b.pos, id: fresh() })
  }
  return out.sort((a, b) => a.pos - b.pos)
}
