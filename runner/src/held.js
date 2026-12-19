/**
 * Folders held after a careful run planted something in them (the final
 * review, H-final-1). A careful run of Antigravity that changes what git,
 * an agent or a shell starts from — a server or a hook in `.agents/`, a
 * hook in `.git/` or `.claude/`, a tool allowed in Claude Code's settings —
 * is ended at once; but ending it does not undo the file, and the next run
 * would take it as it finds it: agy would start the server, Claude Code
 * would run the hook or the allowed command, unattended. So what it changed
 * is kept here, with what it held before and the folder it bears on, and no
 * run of any CLI starts in that folder, or in one under it, while it still
 * differs.
 *
 * It is let go when the file is as it was again — put back, or the planted
 * one removed — or with `tuff-runner release`. It is kept in a file
 * (`~/.config/tuff/held.json`, mode 600), so a restart does not let it go
 * quietly: a restart is the first thing somebody tries. A file that cannot
 * be read holds every folder, rather than none, until `release` resets it.
 *
 * "As it was" is the content, not the time it was written: a file put back
 * byte for byte matches. A folder is its sorted names; a link, where it
 * points. Claude Code's settings are compared whole, `permissions`
 * included — a tool allowed there is a command the next careful Claude
 * Code run may take unasked (the review after, M) — so allowing one by hand
 * in the same folder while a run goes costs one `release`.
 */
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Where it is kept: beside the settings file every runner of this user reads. */
export const heldFile = (home) => join(home, '.config', 'tuff', 'held.json')

const sha = (b) => createHash('sha256').update(b).digest('hex')

/** What a path holds, as compared: `-` when it is not there. Read up to 4 MB; past that, its size and the first 4 MB. */
export function contentKey(p) {
  let st
  try {
    st = lstatSync(p)
  } catch {
    return '-'
  }
  try {
    if (st.isSymbolicLink()) return `l:${readlinkSync(p)}`
    if (st.isDirectory()) return `d:${sha(readdirSync(p).sort().join('\0'))}`
    return `f:${st.size}:${sha(readFileSync(p).subarray(0, 4 << 20))}`
  } catch {
    return `?:${st.mode}:${st.size}`
  }
}

/**
 * What is held, as written: `{ held, broken }`. No file is nothing held; a
 * file that is there and cannot be read is `broken` — every folder held.
 */
export function readHeld(home) {
  let text
  try {
    text = readFileSync(heldFile(home), 'utf8')
  } catch (e) {
    return { held: [], broken: e?.code !== 'ENOENT' }
  }
  try {
    const v = JSON.parse(text)
    if (!Array.isArray(v?.held)) return { held: [], broken: true }
    return { held: v.held.filter((h) => typeof h?.path === 'string' && typeof h?.before === 'string'), broken: false }
  } catch {
    return { held: [], broken: true }
  }
}

function writeHeld(home, held) {
  const file = heldFile(home)
  if (!held.length) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ held }, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, file)
}

/**
 * Hold `entries` — `{ path, before, folder }`: `before` its `contentKey`
 * before the run, `folder` the one it bears on (the folder holding the
 * dot-folder it is in: a working folder, or one above it that Antigravity
 * and git read from) — with why. The first `before` of a path is kept.
 */
export function hold(home, entries, why) {
  const { held, broken } = readHeld(home)
  if (broken) return held
  const at = new Date().toISOString()
  for (const e of entries)
    if (!held.some((h) => h.path === e.path)) held.push({ path: e.path, before: e.before, folder: e.folder, why, at })
  writeHeld(home, held)
  return held
}

/* Whether `f` is `a` or under it. */
const within = (f, a) => typeof a === 'string' && (f === a || f.startsWith(`${a}/`))

/**
 * What still holds a run out of `folders` (each as given and its real
 * path): the held paths that still differ from what they held before, and
 * bear on one of them — held in it or a folder above it, or lying in it.
 * Those that match again are let go, from the file too. A file that cannot
 * be read holds every folder: one entry, `broken`.
 */
export function stillHeld(home, folders) {
  const { held, broken } = readHeld(home)
  if (broken) return [{ path: heldFile(home), broken: true }]
  if (!held.length) return []
  const keep = held.filter((h) => contentKey(h.path) !== h.before)
  if (keep.length !== held.length) {
    try {
      writeHeld(home, keep)
    } catch {}
  }
  return keep.filter((h) => folders.some((f) => within(f, h.folder) || within(h.path, f)))
}

/** `tuff-runner release`: let go of everything held, answering what it was, and whether the file could be read at all. */
export function release(home) {
  const read = readHeld(home)
  rmSync(heldFile(home), { force: true })
  return read
}
