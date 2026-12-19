#!/usr/bin/env node
/**
 * The run's room from Windows. On a Mac and on
 * Linux the hook and the upload are `/bin/sh` and curl (`hookCommand` in
 * `approvals.js`, `uploadScript` in `proxy.js`); on Windows, where the
 * runner is Node from npx, the socket is a named pipe and the desktop app
 * is not built, they are this file run with the runner's own Node. It
 * speaks to the room as curl does, and decides nothing: the runner reads,
 * judges and sends.
 *
 *   node client.js guard <pipe>             Claude Code's hook: its JSON on standard input
 *   node client.js upload <pipe> <words…>   the program a run's commands upload with
 *
 * The hook exits 0 only on the runner's `allow`, and 2 — the one code
 * Claude Code blocks on — on anything else, a reason on standard error.
 * The upload prints the runner's line and exits 0, or says why not and
 * exits 1.
 */
import { request } from 'node:http'

/* A pipe the runner made for a run (`runRoom`), and nothing else this connects to. */
const PIPE = /^\\\\\.\\pipe\\tuff-run-[0-9a-f]{48}$/
/* As much of Claude Code's JSON as the room reads (`MOST` in `guard.js`), and one byte to know it was more. */
const MOST = 4 * 1024 * 1024 + 1

function ask(pipe, path, body, type, ms) {
  return new Promise((done, fail) => {
    const req = request(
      {
        socketPath: pipe,
        method: 'POST',
        path,
        headers: { host: 'tuff-runner', 'content-type': type, 'content-length': body.length },
        timeout: ms,
      },
      (res) => {
        const chunks = []
        let size = 0
        res.on('data', (d) => {
          size += d.length
          if (size <= 1024 * 1024) chunks.push(d)
        })
        res.on('end', () =>
          res.statusCode === 200 ? done(Buffer.concat(chunks).toString('utf8')) : fail(new Error(`HTTP ${res.statusCode}`)),
        )
        res.on('error', fail)
      },
    )
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', fail)
    req.end(body)
  })
}

function guard(pipe) {
  const refuse = (words) => {
    try {
      process.stderr.write(`${words}\n`)
    } catch {}
    process.exit(2)
  }
  /* Anything that throws is a refusal, never a crash Claude Code would let the call through on. */
  process.on('uncaughtException', () => refuse('Refused by the Tuff runner: its guard did not answer, so this call could not be checked.'))
  process.on('unhandledRejection', () => refuse('Refused by the Tuff runner: its guard did not answer, so this call could not be checked.'))
  /* Eight seconds in all, inside Claude Code's ten. */
  setTimeout(() => refuse('Refused by the Tuff runner: its guard did not answer, so this call could not be checked.'), 8000).unref()
  if (!PIPE.test(pipe ?? '')) return refuse('Refused by the Tuff runner: its guard could not be found, so this call could not be checked.')
  const chunks = []
  let size = 0
  process.stdin.on('data', (d) => {
    if (size > MOST) return
    size += d.length
    chunks.push(d)
  })
  process.stdin.on('error', () => refuse('Refused by the Tuff runner: the command could not be read.'))
  process.stdin.on('end', () => {
    const body = size > MOST ? Buffer.from('') : Buffer.concat(chunks)
    ask(pipe, '/guard', body, 'application/json', 7500).then(
      (a) => {
        if (a === 'allow') process.exit(0)
        if (a.startsWith('deny ')) refuse(a.slice(5))
        refuse('Refused by the Tuff runner: its guard gave an answer that could not be read.')
      },
      () => refuse('Refused by the Tuff runner: its guard did not answer, so this call could not be checked.'),
    )
  })
}

function upload(pipe, words) {
  const fail = (line) => {
    process.stderr.write(`${line}\n`)
    process.exit(1)
  }
  if (!PIPE.test(pipe ?? '')) return fail('No upload here: this is for a run Tuff’s runner started. Use upload_file instead.')
  const form = new URLSearchParams()
  form.append('cwd', process.cwd())
  for (const w of words) form.append('arg', w)
  ask(pipe, '/upload', Buffer.from(form.toString()), 'application/x-www-form-urlencoded', 330_000).then(
    (a) => {
      if (a.startsWith('ok ')) {
        process.stdout.write(`${a.slice(3)}\n`)
        process.exit(0)
      }
      fail(a.startsWith('no ') ? a.slice(3) : 'The Tuff runner gave an answer that could not be read.')
    },
    () => fail('Could not reach the Tuff runner for this run. If commands here have no network, use upload_file instead.'),
  )
}

const [mode, pipe, ...words] = process.argv.slice(2)
if (mode === 'guard') guard(pipe)
else if (mode === 'upload') upload(pipe, words)
else {
  process.stderr.write('Use: client.js guard <pipe>, or client.js upload <pipe> <words>.\n')
  process.exit(mode === undefined ? 1 : 2)
}
