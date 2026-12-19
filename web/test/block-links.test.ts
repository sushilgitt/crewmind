import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Schema, Slice, Fragment, type Node } from '@tiptap/pm/model'
import { Transform } from '@tiptap/pm/transform'
import { anchorOfHash, linkTo, naming } from '../src/data/blockLinks.js'

/*
 * A link to a paragraph of a document: which
 * block keeps its anchor when an edit cuts one in two, copies one or makes
 * a new one, and what an address's `#…` is read as.
 */

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', attrs: { blockId: { default: null } } },
    heading: { group: 'block', content: 'text*', attrs: { level: { default: 1 }, blockId: { default: null } } },
    text: {},
  },
})
const p = (text: string, blockId: string | null = null) => schema.node('paragraph', { blockId }, text ? [schema.text(text)] : [])
const docOf = (...blocks: Node[]) => schema.node('doc', null, blocks)

/** The document after `edit`, with the anchors `naming` gives, as [words, anchor] per block. */
function after(was: Node, edit: (t: Transform) => void): [string, string | null][] {
  const t = new Transform(was)
  edit(t)
  const named = new Map(naming(was, t.doc, t.mapping).map((n) => [n.pos, n.id]))
  const out: [string, string | null][] = []
  t.doc.forEach((b, pos) => {
    out.push([b.textContent, named.get(pos) ?? (b.attrs.blockId as string | null)])
  })
  return out
}

test('a paragraph cut in two keeps its anchor on the half it began with', () => {
  const was = docOf(p('Hello world', 'aaaa0001'), p('Next', 'aaaa0002'))
  // The caret after "Hello ": the split copies the attributes into both halves.
  const out = after(was, (t) => t.split(1 + 6))
  assert.deepEqual(
    out.map(([w]) => w),
    ['Hello ', 'world', 'Next'],
  )
  assert.equal(out[0]![1], 'aaaa0001')
  assert.notEqual(out[1]![1], 'aaaa0001')
  assert.ok(out[1]![1])
  assert.equal(out[2]![1], 'aaaa0002')
})

test('Enter at the start of a paragraph leaves the anchor with its words, not the empty line', () => {
  const was = docOf(p('Hello', 'aaaa0001'))
  const out = after(was, (t) => t.split(1))
  assert.deepEqual(
    out.map(([w]) => w),
    ['', 'Hello'],
  )
  assert.equal(out[1]![1], 'aaaa0001')
  assert.ok(out[0]![1] && out[0]![1] !== 'aaaa0001')
})

test('a copy of a paragraph pasted above it is the copy: the original keeps its anchor', () => {
  const was = docOf(p('Intro', 'aaaa0001'), p('Target', 'aaaa0002'))
  const copy = p('Target', 'aaaa0002')
  const out = after(was, (t) => t.replace(0, 0, new Slice(Fragment.from(copy), 0, 0)))
  assert.deepEqual(
    out.map(([w]) => w),
    ['Target', 'Intro', 'Target'],
  )
  assert.equal(out[2]![1], 'aaaa0002')
  assert.ok(out[0]![1] && out[0]![1] !== 'aaaa0002')
})

test('a paragraph moved — cut and pasted elsewhere — takes its anchor with it', () => {
  const was = docOf(p('One', 'aaaa0001'), p('Two', 'aaaa0002'), p('Three', 'aaaa0003'))
  const out = after(was, (t) => {
    const two = t.doc.child(1)
    t.delete(5, 10)
    t.insert(t.doc.content.size, two)
  })
  assert.deepEqual(out, [
    ['One', 'aaaa0001'],
    ['Three', 'aaaa0003'],
    ['Two', 'aaaa0002'],
  ])
})

test('a new line is given an anchor, and two paragraphs joined keep the first one’s', () => {
  const was = docOf(p('One', 'aaaa0001'), p('Two', 'aaaa0002'))
  const made = after(was, (t) => t.insert(t.doc.content.size, p('Three')))
  assert.ok(made[2]![1])
  assert.equal(new Set(made.map(([, id]) => id)).size, 3)
  const joined = after(was, (t) => t.join(5))
  assert.deepEqual(joined, [['OneTwo', 'aaaa0001']])
})

test('an address’s #… is an anchor only when it reads as one', () => {
  assert.equal(anchorOfHash('#k3j9x2ab'), 'k3j9x2ab')
  assert.equal(anchorOfHash('k3j9x2ab'), 'k3j9x2ab')
  assert.equal(anchorOfHash(''), null)
  assert.equal(anchorOfHash('#'), null)
  assert.equal(anchorOfHash('#a"]'), null)
  assert.equal(anchorOfHash('#%E0%A4%A'), null)
  assert.equal(linkTo('https://usetuff.com/acme/site/files/7', 'k3j9x2ab'), 'https://usetuff.com/acme/site/files/7#k3j9x2ab')
  assert.equal(linkTo('https://usetuff.com/acme/site/files/7#old0001x', 'k3j9x2ab'), 'https://usetuff.com/acme/site/files/7#k3j9x2ab')
})
