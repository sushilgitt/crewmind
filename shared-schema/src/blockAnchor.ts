/**
 * A paragraph's or a heading's own name in a document — what a link to
 * that place in it ends with, `/:ws/:project/files/7#k3j9x2ab`.
 *
 * Kept on the block as an attribute, `attrs.blockId`, so it travels with
 * the block through everything co-editing does to it: words typed into it,
 * blocks put before it, the block carried somewhere else. Not words on the
 * page, so two bodies alike but for their anchors say the same.
 *
 * Made by whoever makes the block — the editor for a block typed, the
 * server for a block that arrives another way — from the same rule here.
 */

/** The attribute that holds it. */
export const BLOCK_ID = 'blockId'

/** The blocks that have one: those a person points at. */
export const ANCHORED: readonly string[] = ['paragraph', 'heading']

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** A new one: eight letters and digits, drawn at random — one in 2.8 × 10¹² for two in a document to meet. */
export function newBlockId(): string {
  let out = ''
  const bytes = new Uint8Array(16)
  while (out.length < 8) {
    globalThis.crypto.getRandomValues(bytes)
    /* 252 is the largest multiple of 36 a byte holds: one past it would
       make the first four letters likelier than the rest, so it is passed over. */
    for (const b of bytes) if (b < 252 && out.length < 8) out += ALPHABET[b % 36]
  }
  return out
}

/** Whether a value is one: what a page may have written there is read through this, never trusted. */
export function isBlockId(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{4,32}$/.test(v)
}
