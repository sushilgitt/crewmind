import mammoth from 'mammoth'
import type { WordNode } from './preview.js'

/**
 * A Word file as elements from a short list.
 *
 * In a chunk of its own, like `sheet.ts`: mammoth arrives the first time a
 * Word file is opened. Mammoth writes HTML, and the HTML is somebody
 * else's — a link in it can say `javascript:`, a picture can be anything —
 * so it never reaches the page as markup. It is parsed into a document
 * that runs nothing and fetches nothing (`DOMParser`), and walked: an
 * element on the list below is kept with the attributes listed for it,
 * anything else gives up its words and nothing more. What comes out is
 * data React draws, not a string anybody sets as HTML.
 *
 * A picture inside the file is kept only as a PNG, JPEG, GIF or WebP of at
 * most 2 MB, as a `data:` address the page's policy already allows, and at
 * most 8 MB of them in all; any other is left out and the window says so.
 * A picture the file links to rather than carries is never fetched.
 */

const KEEP = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'sub',
  'sup',
  'br',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'a',
  'img',
])
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const PICTURE_CHARS = Math.ceil((2 * 1024 * 1024 * 4) / 3)
const PICTURES_CHARS = Math.ceil((8 * 1024 * 1024 * 4) / 3)
/** The most elements drawn; a file past it is cut there. */
const MOST_NODES = 20_000
const LINKABLE = /^(https?:|mailto:)/i
const DATA_PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/

export async function readWord(bytes: Uint8Array): Promise<{ nodes: WordNode[]; leftOut: number }> {
  let leftOut = 0
  let kept = 0
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const { value } = await mammoth.convertToHtml(
    { arrayBuffer: buffer },
    {
      externalFileAccess: false,
      convertImage: mammoth.images.imgElement(async (image) => {
        const type = image.contentType.toLowerCase()
        if (!PICTURE_TYPES.has(type)) {
          leftOut++
          return { src: '' }
        }
        const data = await image.readAsBase64String()
        if (data.length > PICTURE_CHARS || kept + data.length > PICTURES_CHARS) {
          leftOut++
          return { src: '' }
        }
        kept += data.length
        return { src: `data:${type};base64,${data}` }
      }),
    },
  )
  const doc = new DOMParser().parseFromString(value, 'text/html')
  let budget = MOST_NODES
  const walk = (node: Node): WordNode[] => {
    if (budget <= 0) return []
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ? [node.textContent] : []
    if (node.nodeType !== Node.ELEMENT_NODE) return []
    const el = node as Element
    const kids = [...el.childNodes].flatMap(walk)
    const tag = el.tagName.toLowerCase()
    if (!KEEP.has(tag)) return kids
    budget--
    const attrs: Record<string, string> = {}
    if (tag === 'a') {
      const href = el.getAttribute('href') ?? ''
      /* A link inside the document (`#…`) or to anywhere but the web and
         mail is its words. */
      if (!LINKABLE.test(href)) return kids
      attrs.href = href
    }
    if (tag === 'img') {
      const src = el.getAttribute('src') ?? ''
      if (!DATA_PICTURE.test(src)) return []
      attrs.src = src
      const alt = el.getAttribute('alt')
      if (alt) attrs.alt = alt.slice(0, 500)
    }
    if (tag === 'td' || tag === 'th') {
      for (const span of ['colspan', 'rowspan']) {
        const v = Number(el.getAttribute(span))
        if (Number.isInteger(v) && v > 1 && v <= 50) attrs[span] = String(v)
      }
    }
    return [{ tag, ...(Object.keys(attrs).length ? { attrs } : {}), kids }]
  }
  return { nodes: [...doc.body.childNodes].flatMap(walk), leftOut }
}
