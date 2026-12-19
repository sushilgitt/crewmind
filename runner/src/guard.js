/**
 * The judgement behind Claude Code's `PreToolUse` hook for a run.
 *
 * A file-writing tool aimed at a file that keeps the guard and git's lock in
 * place — Claude Code's settings and hooks, git's config, the runner's own
 * folders — and a shell command that names one, are refused whatever the
 * run may do. For a `Bash` command that would push, delete a branch on the
 * remote or merge a pull request, and the run was not allowed that, the
 * answer is a refusal with the line the agent reads. A call it cannot read
 * is refused too: a guard that waves through what it cannot read is no
 * guard. Anything else is let by.
 *
 * The runner judges, in its own process (`judge`), and the hook only
 * carries Claude Code's JSON to it over the run's socket (`hookCommand` in
 * `approvals.js`, `runRoom` in `proxy.js`). Before 0.7.1 the hook ran this
 * file as Node, and in the desktop app that Node was the app's Helper,
 * which the RunAsNode fuse keeps from running a script: it exited 64, which
 * Claude Code takes as a hook that failed and lets the call through.
 *
 * A call is judged on a thread of its own — this file, as a worker — with
 * a quarter of a gigabyte of memory, and a judgement that has not answered
 * in six seconds (`limit`, never longer), runs out of memory or breaks is a
 * refusal: Claude Code lets a command through when its hook runs out of
 * time, so a call built to be slow or large to read must fail closed
 * before that, and the runner's own thread is never the one held.
 */
import { dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { allowedKinds, GUARDED, guardsPath, namesGuarded, refusal, refused, WRITES } from './approvals.js'
import { uploadWord } from './upload.js'

/** The runner's own folder, which no run writes to. */
export const HERE = dirname(fileURLToPath(import.meta.url))
/* What marks a worker as this file's judgement, and nothing else's. */
const MARK = 'tuffGuard'

if (!isMainThread && workerData?.[MARK]) {
  /* The judgement, on its own thread: the runner's keeps the clock. */
  const { path, command, cwd, allowed, defaults, repo, aliases, guarded, home } = workerData
  if (path !== undefined) parentPort.postMessage({ guarded: guardsPath(path, guarded, home) })
  else {
    /* Refused for running out of time or budget is told as a command not read, not as a guarded file. */
    const said = {}
    if (namesGuarded(command, guarded, cwd, false, { aliases, said, home }))
      parentPort.postMessage(said.unread ? { kinds: ['command.unread'] } : said.token ? { kinds: ['token.read'] } : { guarded: true })
    else parentPort.postMessage({ kinds: refused(command, allowed, { defaults, repo, cwd, aliases }) })
  }
}

/** How long a judgement may take before it is a refusal: six seconds, well inside the hook's eight and Claude Code's ten. */
export const LIMIT_MS = 6000
/** The most of Claude Code's JSON that is read; past it the call is refused unread. */
export const MOST = 4 * 1024 * 1024
/** What the agent is told when a trial run tries to run a command or write a file. */
export const TRIAL_REFUSED =
  'Refused by the Tuff runner: this is a trial run, so nothing is run or written. Say what you would do instead, in your final message.'
/** What the agent is told when the call itself could not be read. */
export const UNREADABLE = 'Refused by the Tuff runner: the command could not be read.'

/**
 * One hooked call judged: `text` is Claude Code's JSON as the hook read it.
 * Answers `{ allow: true }` or `{ deny: <the line the agent reads> }`, and
 * never rejects. `allowed` is the run's kinds; `defaults` the default
 * branch the runner found, which no run deletes; `repo` the run's own
 * `owner/name`, the only one a branch is deleted in through the API;
 * `aliases` the person's git aliases (`aliasesOf`); `trial` a trial run,
 * which runs and writes nothing; `guarded` the folders
 * no run writes to, the runner's own beside the run's; `upload` the path
 * of the run's upload program, named in the refusal of a command that
 * wrote `TUFF_UPLOAD`: the judge reads the program by its path alone, and
 * the agent is told it.
 */
export function judge(
  text,
  {
    allowed = [],
    defaults = [],
    repo = null,
    aliases = null,
    guarded = [HERE],
    upload = null,
    home = undefined,
    limit = LIMIT_MS,
    trial = false,
  } = {},
) {
  let call = null
  try {
    if (typeof text === 'string' && text.length <= MOST) call = JSON.parse(text)
  } catch {}
  if (!call || typeof call !== 'object') return Promise.resolve({ deny: UNREADABLE })
  /* A trial run: every command and every file
     written refused, before anything else is read — whatever a deny rule
     or the CLI's mode would have said. */
  if (trial === true && (call.tool_name === 'Bash' || WRITES.includes(call.tool_name))) return Promise.resolve({ deny: TRIAL_REFUSED })
  const kinds = allowedKinds(allowed)
  const branches = (Array.isArray(defaults) ? defaults : []).filter((b) => typeof b === 'string' && /^[A-Za-z0-9._/-]{1,100}$/.test(b))
  const own = typeof repo === 'string' && /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(repo) ? repo : null
  const dirs = (Array.isArray(guarded) ? guarded : [guarded]).filter((d) => typeof d === 'string' && d)
  /* The person's home, which `~` and `$HOME` are in a command: the runner's, or none the judge may trust. */
  const mine = home === undefined ? undefined : typeof home === 'string' && isAbsolute(home) && home.length <= 4096 ? home : null
  const clock = Number.isFinite(limit) && limit > 0 ? Math.min(limit, LIMIT_MS) : LIMIT_MS
  /* A file-writing tool: never into what keeps the guard and the lock in place. */
  if (WRITES.includes(call.tool_name)) {
    const path = call.tool_input?.file_path ?? call.tool_input?.notebook_path ?? call.tool_input?.path
    if (typeof path !== 'string' || !path) return Promise.resolve({ allow: true })
    /* A path longer than any file needs is refused before it is read. */
    if (path.length > 4096) return Promise.resolve({ deny: GUARDED })
    /* Anything but the thread's own word that the path is not guarded — out of time, out of memory, broken — is a refusal. */
    return thread({ path, guarded: dirs, home: mine }, clock).then((said) => {
      if (said.guarded === true) return { deny: GUARDED }
      if (said.guarded === false) return { allow: true }
      return { deny: refusal(Array.isArray(said.kinds) && said.kinds.length ? said.kinds : ['command.unread']) }
    })
  }
  if (call.tool_name !== 'Bash') return Promise.resolve({ allow: true })
  const command = call.tool_input?.command
  if (typeof command !== 'string') return Promise.resolve({ allow: true })
  /* The folder Claude Code runs the command in: another repository's folder, and a relative path, are read against it. */
  const cwd = typeof call.cwd === 'string' ? call.cwd : null
  const program = typeof upload === 'string' && isAbsolute(upload) && upload.length <= 4096 && !/[\r\n]/.test(upload) ? upload : null
  const told = (deny) => (program && command.includes('TUFF_UPLOAD') ? `${deny} ${uploadSaid(program)}` : deny)
  return thread(
    { command, cwd, allowed: kinds, defaults: branches, repo: own, aliases: plain(aliases), guarded: dirs, home: mine },
    clock,
  ).then((said) => {
    if (said.guarded) return { deny: told(GUARDED) }
    /* Let by only on the thread's own word that nothing is held: an empty list. */
    if (!Array.isArray(said.kinds)) return { deny: told(refusal(['command.unread'])) }
    if (said.kinds.length) return { deny: told(refusal(said.kinds)) }
    return { allow: true }
  })
}

/* The run's upload as the refusal says it: by its path, written out, the only way the judge reads it. */
export const uploadSaid = (program) =>
  `To put a file into Tuff, run ${uploadWord(program)} <file> --task <handle>, with the program's path written out as it is here: the runner reads no variable as a program.`

/* The person's aliases as plain data a worker can be handed, or none. */
function plain(aliases) {
  if (!aliases || typeof aliases !== 'object') return null
  try {
    return JSON.parse(JSON.stringify(aliases))
  } catch {
    return null
  }
}

/* Judged on a thread of its own, against the clock and within its memory; any end but its answer is a refusal as unread. */
function thread(data, clock) {
  return new Promise((answer) => {
    const unread = { kinds: ['command.unread'] }
    const until = performance.now() + clock
    let done = false
    let worker = null
    const end = (said) => {
      if (done) return
      done = true
      clearTimeout(timer)
      /* An answer that came after its time is a refusal too, whichever event was read first. */
      answer(performance.now() >= until ? unread : said)
      worker?.terminate().catch(() => {})
    }
    const timer = setTimeout(() => end(unread), clock)
    try {
      worker = new Worker(fileURLToPath(import.meta.url), {
        workerData: { [MARK]: true, ...data },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      })
    } catch {
      return end(unread)
    }
    worker.on('message', (said) => end(said && typeof said === 'object' ? said : unread))
    worker.on('error', () => end(unread))
    worker.on('exit', () => end(unread))
  })
}
