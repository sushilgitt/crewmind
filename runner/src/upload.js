/**
 * A file from this machine into Tuff, its bytes never through the model.
 * One upload, two ways to Tuff:
 *
 * - **Tuff's plugin**: the hook runs it with `--upload` (`hook.js`), with
 *   the agent's token and the one server it may go to (`direct`).
 * - **A run Tuff's runner started**: the runner keeps the token from every
 *   command the agent runs, so the agent's command hands its words to the
 *   run's socket and the runner makes the upload itself, here, with the
 *   token (`runRoom` in `proxy.js`): every check below is the runner's.
 *
 * Either way it is the screens' own `POST /api/projects/:id/uploads`, and
 * a task's project is found as `read_task` finds a task.
 *
 * Nothing but Node's own modules: the plugins carry it inside their built
 * hook.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** The server's `MAX_FILE_BYTES` (`shared-schema/src/primitives.ts`): past it the upload would be refused anyway. */
export const MAX_BYTES = 50 * 1024 * 1024
/** The program a run's commands upload with — set by the runner (`proxy.js`, `runRoom`). */
export const PROGRAM_ENV = 'TUFF_UPLOAD'
/**
 * The run's upload program as a command line names it: by its path,
 * written out, since the run's guard reads no variable as a program;
 * in single quotes when a shell would
 * split or unescape it (a Windows path, with its backslashes).
 */
export const uploadWord = (program) => (/^[\w./-]+$/.test(program) ? program : `'${String(program).replaceAll("'", "'\\''")}'`)
/** Where a runner before 0.7.1 named its socket: no longer set, and an inherited one is dropped (`childEnv`). */
export const SOCKET_ENV = 'TUFF_UPLOAD_SOCKET'
/* How long one request to Tuff may take: fifty megabytes on a slow line. */
const TIMEOUT_MS = 5 * 60 * 1000
/* What is read of an answer at most: Tuff's answers here are a few hundred bytes. */
const ANSWER_MAX = 1024 * 1024

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A task's handle, as `read_task` and the hook take one: ACM-41. */
export const HANDLE = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,9}$/

/* What a file is, from its name — `upload_file`'s own table (`server/src/mcp/tools.ts`): the server keeps what it is told, so a page or a drawing goes as text. */
const TYPES = {
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  html: 'text/plain',
  svg: 'text/plain',
}
export const typeOf = (name) => TYPES[String(name).split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'

/** A refusal, said to the agent as it is. */
export class Refused extends Error {}

export const USAGE =
  'Use: <file> --task <task handle or id> (or --project <project id>), and --doc <document id> or --folder <folder id>, --name <name> if wanted.'

const FLAGS = ['upload', 'task', 'project', 'doc', 'folder', 'name']

/**
 * What the command line asks: the file, and where it goes. `--upload` names
 * the file, or the file is the one word that is not an option; `--cli=`,
 * `--mcp=` and `--home=` are the plugin's own and are passed over.
 */
export function uploadArgs(argv) {
  const said = {}
  const words = []
  const list = argv.map(String)
  for (let i = 0; i < list.length; i++) {
    const a = list[i]
    if (/^--(cli|mcp|home)=/.test(a)) continue
    const m = /^--([a-z]+)(?:=([\s\S]*))?$/.exec(a)
    if (!m) {
      words.push(a)
      continue
    }
    const [, flag, inline] = m
    if (!FLAGS.includes(flag)) throw new Refused(`There is no --${flag}. ${USAGE}`)
    let v = inline
    /* `--upload` on its own, the file somewhere else on the line. */
    if (v === undefined && flag === 'upload' && (i + 1 >= list.length || list[i + 1].startsWith('--'))) continue
    if (v === undefined) v = list[++i]
    if (typeof v !== 'string' || v === '') throw new Refused(`--${flag} needs a value. ${USAGE}`)
    if (said[flag] !== undefined) throw new Refused(`--${flag} is given twice.`)
    said[flag] = v
  }
  const path = said.upload ?? words.shift()
  if (words.length) throw new Refused(`One file at a time: ${words.length + 1} were named. ${USAGE}`)
  if (!path) throw new Refused(`Name the file to upload. ${USAGE}`)
  if ((said.task === undefined) === (said.project === undefined))
    throw new Refused(`Say where it goes: --task or --project, one of them. ${USAGE}`)
  if (said.task !== undefined && !UUID.test(said.task) && !HANDLE.test(said.task))
    throw new Refused('--task is a task’s handle, like ACM-41, or its id.')
  for (const k of ['project', 'doc', 'folder'])
    if (said[k] !== undefined && !UUID.test(said[k])) throw new Refused(`--${k} is an id, as Tuff’s tools give it.`)
  if (said.doc && said.folder) throw new Refused('--doc or --folder, not both: a document’s file is in no folder.')
  if (said.name !== undefined && (said.name.length > 300 || /[\u0000-\u001f\u007f]/.test(said.name)))
    throw new Refused('--name is one line, 300 characters at most.')
  return {
    path,
    task: said.task ?? null,
    project: said.project?.toLowerCase() ?? null,
    doc: said.doc?.toLowerCase() ?? null,
    folder: said.folder?.toLowerCase() ?? null,
    name: said.name ?? null,
  }
}

/* A name as the disk compares it: a Mac's and Windows's ignore case. */
const fold = (p, platform) => (platform === 'darwin' || platform === 'win32' ? p.toLowerCase() : p)

/* A folder's real path, compared as the disk compares names — /tmp is /private/tmp on a Mac, and both sides are read this way. */
function realDir(p, platform) {
  try {
    return fold(realpathSync.native(p), platform)
  } catch {
    return null
  }
}

/* Whether `p` is inside `dir`, both real and folded. */
const inside = (p, dir) => p.startsWith(dir.endsWith(sep) ? dir : dir + sep)

/** The account's own home, from the system and never from `HOME`, as the hook reads it. */
function accountHome() {
  try {
    const h = userInfo().homedir
    return typeof h === 'string' && isAbsolute(h) ? h : null
  } catch {
    return null
  }
}

/**
 * The file's bytes, read as the spec says, or a `Refused`: a regular file
 * whose real path is inside the real path of `root` — the folder the agent
 * works in — and not in `~/.config/tuff`, with no second name, and no
 * larger than `max`. The real path is the opened file's own: read once it
 * is open and held to it by device and inode, so a link anywhere on the
 * way (`assets -> ~/.ssh`, then `assets/id_ed25519`) is judged by where it
 * leads, and a name swapped between the open and the look is refused. The
 * last name is opened without following a link (`O_NOFOLLOW`; on Windows,
 * which has none, looked for first and the opened file held to the one
 * looked at), and a pipe without waiting on it. A working folder that is
 * the home folder or the top of the disk bounds nothing, and uploads
 * nothing.
 */
export function readUpload(
  path,
  { home = accountHome(), platform = process.platform, max = MAX_BYTES, cwd = process.cwd(), root = cwd } = {},
) {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new Refused('Name the file to upload.')
  if (!isAbsolute(path) && !(typeof cwd === 'string' && isAbsolute(cwd)))
    throw new Refused('The folder the command ran in could not be read: name the file by its full path.')
  const full = resolve(cwd ?? '/', path)
  const windows = platform === 'win32'
  const bound = typeof root === 'string' && isAbsolute(root) ? realDir(root, platform) : null
  if (!bound) throw new Refused('The folder you are working in could not be read, so nothing is uploaded.')
  const own = home ? realDir(home, platform) : null
  if (dirname(bound) === bound || (own && bound === own))
    throw new Refused('You are working in your home folder or at the top of the disk: files are uploaded only from a project’s folder.')
  let seen = null
  if (windows) {
    try {
      seen = lstatSync(full, { bigint: true })
    } catch (e) {
      throw refusalOf(e)
    }
    if (seen.isSymbolicLink()) throw new Refused('That is a link to another file, and links are not uploaded. Upload the file itself.')
  }
  let fd
  try {
    fd = openSync(full, constants.O_RDONLY | (windows ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)))
  } catch (e) {
    throw refusalOf(e)
  }
  try {
    const st = fstatSync(fd, { bigint: true })
    if (!st.isFile()) throw new Refused('That is not a file: a folder, a pipe or a device is not uploaded.')
    if (windows && (st.ino !== seen.ino || st.dev !== seen.dev)) throw new Refused('The file changed while it was being opened. Try again.')
    /* Where the opened file really is: its real path, and that path still naming this very file. */
    let real = null
    try {
      const r = realpathSync.native(full)
      const again = statSync(r, { bigint: true })
      if (again.ino === st.ino && again.dev === st.dev) real = fold(r, platform)
    } catch {}
    if (!real) throw new Refused('The file changed while it was being opened. Try again.')
    /* Tuff's own folder, where the agent's token is kept: never sent from, whatever the agent was told. */
    const tuff = home ? realDir(join(home, '.config', 'tuff'), platform) : null
    if (tuff && (real === tuff || inside(real, tuff)))
      throw new Refused('That file is in ~/.config/tuff, where your Tuff token is kept, and is never uploaded.')
    if (!inside(real, bound))
      throw new Refused(
        `Only a file inside the folder you are working in (${root}) is uploaded, judged by where its links lead, and this one is outside it.`,
      )
    if (st.nlink > 1n)
      throw new Refused('That file has another name too (a hard link), and is not uploaded. Copy it to a file of its own first.')
    if (st.size > BigInt(max)) throw new Refused(`That file is ${mb(Number(st.size))}; files can be up to ${mb(max)}.`)
    const size = Number(st.size)
    const bytes = Buffer.alloc(size)
    let at = 0
    while (at < size) {
      const n = readSync(fd, bytes, at, size - at, at)
      if (n === 0) break
      at += n
    }
    if (at !== size) throw new Refused('The file changed while it was being read. Try again.')
    return { bytes, name: basename(full), size }
  } finally {
    closeSync(fd)
  }
}

const mb = (n) => `${Math.ceil(n / (1024 * 1024))} MB`

function refusalOf(e) {
  const code = e?.code
  if (code === 'ELOOP' || code === 'EMLINK')
    return new Refused('That is a link to another file, and links are not uploaded. Upload the file itself.')
  if (code === 'ENOENT' || code === 'ENOTDIR') return new Refused('There is no such file.')
  if (code === 'EACCES' || code === 'EPERM') return new Refused('That file cannot be read here.')
  if (code === 'EISDIR') return new Refused('That is a folder: upload one file at a time.')
  return new Refused(`That file could not be opened (${code ?? 'error'}).`)
}

/**
 * Straight to Tuff with the agent's token — the plugin's way. `server` is
 * the one origin the token may go to, as the hook found it.
 */
export function direct(server, token, fetchImpl = globalThis.fetch) {
  return async (method, path, body, type) => {
    const res = await fetchImpl(`${server}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'user-agent': 'tuff-upload',
        ...(type ? { 'content-type': type } : {}),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text().catch(() => '')
    return { status: res.status, json: parse(text.slice(0, ANSWER_MAX)) }
  }
}

function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/* Tuff's own words for a refusal, kept to one plain line: they go in front of the model as the command's output. */
function said(answer) {
  const e = answer?.json?.error
  const words = [e?.code, e?.message]
    .filter((x) => typeof x === 'string')
    .join(': ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
  return words || `HTTP ${answer.status}`
}

/**
 * The project a task is in, by its id or its handle. A handle is found
 * through search, as `read_task` finds one, and taken only when Tuff found
 * it by its handle and the task read back carries the same key and number:
 * ACM-41 never lands in XYZ-41's project, nor in a task whose title says
 * ACM-41.
 */
export async function projectOfTask(task, send) {
  let id = UUID.test(task) ? task.toLowerCase() : null
  const named = id ? null : { key: task.split('-')[0].toUpperCase(), number: Number(task.split('-').pop()) }
  if (named) {
    const asked = await send('GET', `/api/search?${new URLSearchParams({ q: task.toUpperCase(), type: 'task' })}`)
    if (asked.status !== 200) throw new Refused(`Tuff did not find ${task.toUpperCase()}: ${said(asked)}`)
    const found = (Array.isArray(asked.json?.results) ? asked.json.results : []).find(
      (r) => r?.by_handle === true && r?.number === named.number && UUID.test(r?.id),
    )
    if (!found) throw new Refused(`No task ${task.toUpperCase()} that you can see.`)
    id = found.id.toLowerCase()
  }
  const read = await send('GET', `/api/tasks/${id}`)
  const t = read.json?.task
  if (read.status !== 200 || !UUID.test(t?.project_id ?? '')) throw new Refused(`No task ${task} that you can see.`)
  if (named && (String(t.project_key ?? '').toUpperCase() !== named.key || t.number !== named.number))
    throw new Refused(`No task ${task.toUpperCase()} that you can see.`)
  return t.project_id.toLowerCase()
}

/**
 * One upload, start to end: the file read, its project found, the bytes
 * sent as a form, as the screens send one. Answers what the command prints.
 */
export async function upload(argv, send, { home, platform, cwd = process.cwd(), root = cwd } = {}) {
  const asked = uploadArgs(argv)
  const file = readUpload(asked.path, { home, platform, cwd, root })
  const name = asked.name ?? file.name
  const project = asked.project ?? (await projectOfTask(asked.task, send))
  const form = new FormData()
  form.set('file', new File([file.bytes], name, { type: typeOf(name) }))
  /* Written out as the fetch of a form writes it, so both ways send the same bytes. */
  const packed = new Response(form)
  const body = Buffer.from(await packed.arrayBuffer())
  const query = asked.doc ? `?into=${asked.doc}` : asked.folder ? `?folder=${asked.folder}` : ''
  const answer = await send('POST', `/api/projects/${project}/uploads${query}`, body, packed.headers.get('content-type'))
  if (answer.status !== 201 || !UUID.test(answer.json?.id ?? '')) throw new Refused(`Tuff refused the upload: ${said(answer)}`)
  const id = answer.json.id
  return {
    id,
    name,
    size: file.size,
    project_id: project,
    markdown: `![${name.replace(/[[\]\\]/g, '\\$&')}](file:${id})`,
    next: 'Pass the id in attachments on update_task, comment, create_doc or send_message, or write the markdown line in a body.',
  }
}

/**
 * The plugin's `--upload` to its end: the line it prints and how it exits.
 * A network failure is said as Tuff not reached, which in Codex's sandbox
 * is what a command with no network meets.
 */
export async function run(argv, send, { out = process.stdout, err = process.stderr, ...where } = {}) {
  try {
    const done = await upload(argv, send, where)
    out.write(`${JSON.stringify(done)}\n`)
    return 0
  } catch (e) {
    const words =
      e instanceof Refused
        ? e.message
        : `Could not reach Tuff (${e?.cause?.code ?? e?.code ?? e?.message ?? 'error'}). If commands here have no network, use upload_file instead.`
    err.write(`${words}\n`)
    return 1
  }
}
