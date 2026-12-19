import { glyphMarkup, type IconName } from '../ui/glyphs.jsx'
import { hashedMark, type Marked } from '../ui/icons.jsx'
import type { WorkspaceLook } from '../ui/WorkspaceMark.jsx'
import { hashOf } from './faces.js'
import { faviconPlace } from './favicon.js'

/**
 * The tab's icon is the place's mark — `docs/specs/window-title.md`, "The
 * icon". Inside a project it is the project's, as the sidebar draws it: its
 * glyph in its colour on a wash of that colour, or its picture. Anywhere
 * else it is the workspace's: its glyph or letter on its colour, or its
 * picture. Browser tabs show it, and so does the Mac app's strip, which
 * takes only a picture written into the address (`tabIcon`,
 * `desktop/src/tabs.js`) — so a mark is an SVG drawn here, and a picture is
 * drawn onto a canvas and read back as a PNG.
 *
 * The same mark is the same address, so wearing it again changes nothing
 * and nothing flickers (`faviconPlace` sets the link only when it differs).
 */
const SIZE = 64
/* `markRadius(16)` is six, at the sixteen pixels a tab draws it. */
const RADIUS = (SIZE * 6) / 16
/* A picture is read back at the pixels a tab shows on a Retina screen:
   sixty-four of a photograph is a PNG past what the strip takes. */
const PICTURE = 32

type Read = (token: string) => string

/** A token's value as the theme has it now. */
const fromTheme: Read = (token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim()

const svgUrl = (body: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${body}</svg>`,
  )}`

/** A glyph centred in the mark, in its colour; null for a name this build does not know. */
function glyph(name: string, share: number, colour: string): string | null {
  let markup: string
  try {
    markup = glyphMarkup(name as IconName, Math.round(SIZE * share))
  } catch {
    return null
  }
  const w = Number(/width="([\d.]+)"/.exec(markup)?.[1] ?? 0)
  const h = Number(/height="([\d.]+)"/.exec(markup)?.[1] ?? 0)
  if (!w || !h) return null
  return markup.replace('<svg ', `<svg x="${(SIZE - w) / 2}" y="${(SIZE - h) / 2}" color="${colour}" `)
}

const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A project's mark, as `ProjectMark` draws it, as an SVG's address. */
export function projectMarkUrl(p: Marked, read: Read = fromTheme): string {
  const hashed = hashedMark(p.id)
  const n = p.mark_tint ?? hashed.tint
  const colour = read(`--tint-${n}`) || '#8e8e93'
  const ink = read(`--tint-${n}-ink`) || colour
  /* The wash is the tint mixed with nothing, which is the tint at that
     much opacity. */
  const wash = Number.parseFloat(read('--mark-wash-pct')) || 16
  const shape = glyph(p.mark_icon ?? hashed.icon, 0.65, ink) ?? glyph(hashed.icon, 0.65, ink) ?? ''
  return svgUrl(`<rect width="${SIZE}" height="${SIZE}" rx="${RADIUS}" fill="${colour}" fill-opacity="${wash / 100}"/>${shape}`)
}

/** A workspace's mark, as `WorkspaceMark` draws it, as an SVG's address. */
export function workspaceMarkUrl(w: WorkspaceLook, read: Read = fromTheme): string {
  const n = w.mark_tint ?? hashOf(w.id ?? w.name) % 10
  const colour = read(`--face-${n}`) || '#747479'
  const letter = escaped((w.name.trim()[0] ?? '?').toUpperCase())
  const inside =
    (w.mark_icon ? glyph(w.mark_icon, 0.6, '#ffffff') : null) ??
    `<text x="50%" y="50%" dy="0.36em" text-anchor="middle" fill="#ffffff" font-size="${Math.round(SIZE * 0.56)}" font-weight="600" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${letter}</text>`
  return svgUrl(`<rect width="${SIZE}" height="${SIZE}" rx="${RADIUS}" fill="${colour}"/>${inside}`)
}

/** A picture's link without its signature, which changes every read. */
export const pictureKey = (url: string) => url.split('?')[0] ?? url

/* Pictures drawn this session, by their key; null for one that could not be read back. */
const drawn = new Map<string, string | null>()

function picture(url: string): Promise<string | null> {
  return new Promise((done) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onerror = () => done(null)
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = PICTURE
      c.height = PICTURE
      const g = c.getContext('2d')
      if (!g || !img.naturalWidth || !img.naturalHeight) return done(null)
      g.beginPath()
      g.roundRect(0, 0, PICTURE, PICTURE, (PICTURE * 6) / 16)
      g.clip()
      /* Covered, as the mark's `object-cover` is. */
      const scale = Math.max(PICTURE / img.naturalWidth, PICTURE / img.naturalHeight)
      const w = img.naturalWidth * scale
      const h = img.naturalHeight * scale
      g.drawImage(img, (PICTURE - w) / 2, (PICTURE - h) / 2, w, h)
      try {
        done(c.toDataURL('image/png'))
      } catch {
        /* Another origin that will not be read back. */
        done(null)
      }
    }
    img.src = url
  })
}

export type PlaceMark = { project: Marked } | { workspace: WorkspaceLook } | null

let turn = 0

/**
 * Wear the place's mark on the tab, or null for none (signed out). A
 * picture not drawn yet leaves the mark that was there until it is, and
 * one that cannot be read back is the generated mark in its place.
 */
export function wearPlaceMark(mark: PlaceMark): void {
  const mine = ++turn
  if (!mark) return faviconPlace(null)
  const generated = () => ('project' in mark ? projectMarkUrl(mark.project) : workspaceMarkUrl(mark.workspace))
  const url = 'project' in mark ? mark.project.icon_url : mark.workspace.icon_url
  if (!url) return faviconPlace(generated())
  const key = pictureKey(url)
  if (drawn.has(key)) return faviconPlace(drawn.get(key) ?? generated())
  void picture(url).then((href) => {
    drawn.set(key, href)
    if (mine === turn) faviconPlace(href ?? generated())
  })
}
