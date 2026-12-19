import type { Told } from './push.js'

/**
 * How big a push may be. Apple takes 4 096 bytes of
 * payload, Google 4 096 for a message, and a browser's push service 4 096
 * for the record, its encryption's hundred bytes included: under all three,
 * with room. An event's link is up to 2 000 characters and its name 300, so
 * a reminder with both could be refused whole — the security review of 2
 * December 2026 — and a refused push is one nobody hears.
 */
export const PUSH_BYTES_MOST = 3800

/** The least of a title kept beside `join` before `join` goes instead. */
const TITLE_LEAST = 64

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8')

/** At most `n` bytes of a string, cut where a character ends. */
export function cutBytes(s: string, n: number): string {
  if (bytes(s) <= n) return s
  let out = ''
  let used = 0
  for (const ch of s) {
    const b = bytes(ch)
    if (used + b > n) break
    out += ch
    used += b
  }
  return out
}

/** The title cut so `size` is within `most`, keeping at least `least` bytes of it; null when it cannot be. */
function cut(told: Told, size: (t: Told) => number, most: number, least: number): Told | null {
  let t = told
  for (let i = 0; i < 8; i++) {
    const over = size(t) - most
    if (over <= 0) return t
    /* The ellipsis is three bytes; a character escaped in JSON is longer
       than it is, so a cut is measured again rather than trusted. */
    const keep = bytes(t.title) - over - 3
    if (keep < least) return null
    t = { ...t, title: `${cutBytes(t.title, keep)}…` }
  }
  return size(t) <= most ? t : null
}

/**
 * A push as it fits in `most` bytes, `size` saying how big a payload is as
 * its service is sent it: whole when it fits; its title cut, by bytes and
 * at a character, when that is enough to keep `join` beside it; else
 * without `join`, the title cut as it must be — and, past that, its line
 * cut too.
 */
export function fitted(told: Told, size: (t: Told) => number, most = PUSH_BYTES_MOST): Told {
  if (size(told) <= most) return told
  const kept = told.join ? cut(told, size, most, TITLE_LEAST) : null
  if (kept) return kept
  const { join: _join, ...bare } = told
  const short = cut(bare, size, most, 0)
  if (short) return short
  /* The line cut too, measured again each time: a character JSON escapes
     is longer sent than it is, so a cut by its own bytes is not trusted. */
  let t: Told = { ...bare, title: cutBytes(bare.title, TITLE_LEAST) }
  const body = t.body ?? ''
  const base = size({ ...t, body: '' })
  const room = most - base
  if (body && size(t) > most) {
    /* Scaled by what the line takes sent against the room it has, and
       measured again, until it fits. */
    let keep = bytes(body)
    let fits = false
    for (let i = 0; i < 16 && keep > 0; i++) {
      const tried = { ...t, body: cutBytes(body, keep) }
      const sent = size(tried)
      if (sent <= most) {
        t = tried
        fits = true
        break
      }
      keep = Math.floor((keep * room) / (sent - base)) - 1
    }
    if (!fits) t = { ...t, body: '' }
  }
  /* Nothing more to cut that is ours: the address and the tag are the
     product's own, a few dozen bytes. */
  return size(t) <= most ? t : { ...t, title: '', body: '' }
}

/** A payload's bytes as JSON. */
export const jsonBytes = (v: unknown): number => bytes(JSON.stringify(v))
