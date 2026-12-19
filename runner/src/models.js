/**
 * The models each CLI offers on this machine, for the Model picker on the
 * agent's Runtime: an id the CLI's
 * `--model` takes and a name to show, nothing else.
 *
 * Claude Code has no command that lists them, so its three aliases are
 * fixed here — `--model` takes them and they always mean the latest. Codex
 * keeps the list it was last sent in `models_cache.json` in its home, and
 * the ones it shows in its own picker are `visibility: 'list'`, in
 * `priority` order. Antigravity prints its own with `agy models`, which
 * asks the network, so it is started without a shell, given eight seconds
 * and a capped output, and a failure of any kind is no list. Grok Build
 * prints its own with `grok models` the same way. Cursor's are not read:
 * its CLI was not on a machine to try. Gemini CLI is left out: this runner
 * does not start it.
 *
 * Read in the background, at most every ten minutes, so a slow network
 * never holds a hello up.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathFor } from './cli.js'
import { flat } from './fields.js'

export const MAX_MODELS = 40
export const MODEL_NAME_MAX = 60
export const AGY_TIMEOUT_MS = 8000
const AGY_OUTPUT_MAX = 256 << 10

/* The server's `AGENT_MODEL`: a letter or digit first, so never a dash —
   an id that fails it would have the whole hello refused. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/

export const CLAUDE_MODELS = [
  { id: 'fable', name: 'Fable' },
  { id: 'opus', name: 'Opus' },
  { id: 'sonnet', name: 'Sonnet' },
  { id: 'haiku', name: 'Haiku' },
]

/** Kept to what the server takes: a proper id, a short one-line name, each id once, forty at most. */
export function cleanModels(list) {
  if (!Array.isArray(list)) return null
  const out = []
  const seen = new Set()
  for (const m of list) {
    if (out.length >= MAX_MODELS) break
    const id = typeof m?.id === 'string' ? m.id.trim() : ''
    if (!MODEL_ID.test(id) || seen.has(id)) continue
    /* No control or format character — the server refuses a hello with one in a name. */
    const bare = typeof m.name === 'string' ? m.name.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (/\s/.test(c) ? ' ' : '')) : m.name
    const name = flat(bare, MODEL_NAME_MAX) ?? flat(id, MODEL_NAME_MAX)
    if (!name) continue
    seen.add(id)
    out.push({ id, name })
  }
  return out
}

/** Codex's `models_cache.json`, as text: the models its picker lists, in its order. */
export function parseCodexCache(text) {
  let v
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  const models = Array.isArray(v?.models) ? v.models : null
  if (!models) return null
  const listed = models
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m && typeof m === 'object' && m.visibility === 'list')
    .sort((a, b) => {
      const pa = Number.isFinite(a.m.priority) ? a.m.priority : Infinity
      const pb = Number.isFinite(b.m.priority) ? b.m.priority : Infinity
      return pa === pb ? a.i - b.i : pa < pb ? -1 : 1
    })
    .map(({ m }) => ({ id: m.slug, name: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name : m.slug }))
  return cleanModels(listed)
}

/** What `agy models` printed: a line of `<id>\t<name>` each, anything else skipped. */
export function parseAgyModels(out) {
  if (typeof out !== 'string') return null
  const found = []
  for (const line of out.split(/\r?\n/)) {
    const tab = line.indexOf('\t')
    if (tab <= 0) continue
    found.push({ id: line.slice(0, tab), name: line.slice(tab + 1) })
  }
  return cleanModels(found)
}

/** What `grok models` printed: its ids under *Available models*, one a line, `* ` or `- ` before each. */
export function parseGrokModels(out) {
  if (typeof out !== 'string') return null
  const found = []
  let listing = false
  for (const line of out.split(/\r?\n/)) {
    if (/^\s*available models:?\s*$/i.test(line)) {
      listing = true
      continue
    }
    if (!listing) continue
    const m = line.match(/^\s*[*-]\s+([A-Za-z0-9][A-Za-z0-9._:/-]*)/)
    if (m) found.push({ id: m[1], name: m[1] })
  }
  return cleanModels(found)
}

/**
 * Codex's catalog as it says it now: `codex debug models`, started without
 * a shell, which refreshes the catalog from OpenAI as Codex's own picker
 * does. Its `models_cache.json` is only written by the interactive Codex,
 * so on a machine that runs `codex exec` alone it was months old — GPT-5.5
 * at the top in November. The file is what is left when the command is not
 * there, fails, or takes too long.
 */
export async function codexModels({
  env = process.env,
  home = env.HOME || homedir(),
  path = null,
  timeoutMs = AGY_TIMEOUT_MS,
  run = execFile,
} = {}) {
  if (path) {
    const live = await new Promise((resolve) => {
      try {
        run(
          path,
          ['debug', 'models'],
          { timeout: timeoutMs, maxBuffer: 4 << 20, env: { ...env, PATH: pathFor(path, env) }, windowsHide: true },
          (err, stdout) => {
            resolve(err ? null : parseCodexCache(String(stdout ?? '')))
          },
        )
      } catch {
        resolve(null)
      }
    })
    if (live?.length) return live
  }
  const base = env.CODEX_HOME || join(home, '.codex')
  let text
  try {
    text = await readFile(join(base, 'models_cache.json'), 'utf8')
  } catch {
    return null
  }
  if (text.length > 4 << 20) return null
  return parseCodexCache(text)
}

/** `agy models`, started without a shell; a timeout, an error or too much output is no list. */
export function agyModels(path, opts = {}) {
  return listed(path, parseAgyModels, opts)
}

/** `grok models`, the same way. */
export function grokModels(path, opts = {}) {
  return listed(path, parseGrokModels, opts)
}

/* Started with the runner's environment less its token, which listing models has no use for. */
function listed(path, parse, { env = process.env, timeoutMs = AGY_TIMEOUT_MS, run = execFile } = {}) {
  const { TUFF_TOKEN, TUFF_AGENT_TOKEN, ...rest } = env
  return new Promise((resolve) => {
    try {
      run(
        path,
        ['models'],
        { timeout: timeoutMs, maxBuffer: AGY_OUTPUT_MAX, env: { ...rest, PATH: pathFor(path, rest) }, windowsHide: true },
        (err, stdout) => {
          resolve(err ? null : parse(String(stdout ?? '')))
        },
      )
    } catch {
      resolve(null)
    }
  })
}

const READERS = {
  claude: () => CLAUDE_MODELS,
  codex: ({ found, env, home, timeoutMs }) =>
    codexModels({ env, home, timeoutMs, path: found.codex?.path && !found.codex.missing ? found.codex.path : null }),
  /* Asked of the network, and only on a machine that has it. */
  agy: ({ found, env, agy, timeoutMs }) =>
    agy && found.agy?.path && !found.agy.missing ? agyModels(found.agy.path, { env, timeoutMs }) : null,
  grok: ({ found, env, timeoutMs }) => (found.grok?.path && !found.grok.missing ? grokModels(found.grok.path, { env, timeoutMs }) : null),
}

/**
 * The lists, kept: `get(found)` answers at once with what was last read,
 * for the CLIs found, and starts a read in the background when the last is
 * older than `everyMs` or Antigravity moved. Each CLI's list is kept as it
 * lands, so Antigravity's network never holds the other two back.
 * `settled(ms)` waits for a read on its way, at most `ms`.
 */
export function modelLists({
  env = process.env,
  home,
  agy = true,
  everyMs = 10 * 60 * 1000,
  timeoutMs = AGY_TIMEOUT_MS,
  readers = READERS,
  now = () => Date.now(),
} = {}) {
  const kept = {}
  let at = null
  let reading = null
  let agyPath
  function refresh(found = {}) {
    if (reading) return reading
    agyPath = found.agy?.path ?? null
    const ctx = { found, env, home: home ?? env.HOME ?? homedir(), agy, timeoutMs }
    reading = Promise.allSettled(
      Object.entries(readers).map(([cli, read]) =>
        Promise.resolve()
          .then(() => read(ctx))
          .then(
            (list) => {
              kept[cli] = cleanModels(list)
            },
            () => {
              kept[cli] = null
            },
          ),
      ),
    ).finally(() => {
      at = now()
      reading = null
    })
    return reading
  }
  return {
    refresh,
    /** Whether a read has ever finished. */
    get read() {
      return at !== null
    },
    async settled(ms) {
      if (!reading) return
      let timer
      await Promise.race([reading, new Promise((r) => (timer = setTimeout(r, ms)))])
      clearTimeout(timer)
    },
    get(found = {}) {
      const moved = (found.agy?.path ?? null) !== agyPath
      if (!reading && (at === null || now() - at >= everyMs || moved)) refresh(found)
      const out = {}
      for (const [cli, list] of Object.entries(kept)) if (found[cli] && !found[cli].missing && list?.length) out[cli] = list
      return out
    },
  }
}
