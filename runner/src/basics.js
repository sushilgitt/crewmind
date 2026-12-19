/**
 * The few checks the runner and the CLI hooks (`hook.js`) both make, in a
 * module that imports nothing: the plugins carry a built copy of the hook
 * and of what it imports (`agent-plugin/build.mjs`), and that copy should
 * not drag the runner's approvals and prompt-building in with it.
 */

export const DEFAULT_SERVER = 'https://usetuff.com'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (v) => typeof v === 'string' && UUID.test(v)

/** Claude Code's and Codex's session ids are both UUIDs. */
export const sessionId = (v) => (isUuid(v) ? v.toLowerCase() : null)

export const isLocalHost = (host) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')

/**
 * One field people wrote, made safe to stand in a prompt — and on a
 * terminal — as data: control characters gone (an escape sequence in a
 * title would otherwise draw on the person's terminal), every run of
 * whitespace one space, no quotes or backticks to close a quotation early,
 * and short. The server's `flat` in `server/src/webhooks.ts` does the same
 * for a routine's text, less the control characters, which a routine never
 * prints.
 */
export function flat(v, max = 200) {
  if (typeof v !== 'string') return null
  const t = v
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/["'`‘’‚‛“”„‟′″«»]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim()
  return t || null
}
