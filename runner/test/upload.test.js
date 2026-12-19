/**
 * A file from the agent's disk into Tuff — `src/upload.js`, the hook's
 * `--upload`, and the runner's socket for a run (`src/proxy.js`,
 * `runRoom`). Nothing leaves the machine:
 * Tuff is a fake on localhost.
 */
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { hookSettings } from '../src/approvals.js'
import { handle, headers, uploadSaid, uploadTarget } from '../src/hook.js'
import { runRoom, uploadScript } from '../src/proxy.js'
import { childEnv } from '../src/run.js'
import { direct, MAX_BYTES, readUpload, Refused, upload, uploadArgs } from '../src/upload.js'
import { tmp } from './helpers.js'

const run = promisify(execFile)
const TOKEN = 'tok_agent_secret_value_123456789'
const PROJECT = '01a1bb0e-ebce-77ad-b688-ed1d4a832e43'
const TASK = '01a25609-8456-76ab-82ae-477cb5d05134'
/* A task in another project whose title says ACM-12: found by search's words, never by its handle. */
const DECOY = '01a25609-8456-76ab-82ae-477cb5d05777'
const FILE = '01a25609-8456-76ab-82ae-477cb5d05999'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

/** A fake Tuff: answers the three requests an upload makes as fully as Tuff does, and keeps what it was sent. */
async function fakeTuff() {
  const got = []
  const srv = createServer((req, res) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      got.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body })
      const json = (status, o) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(o))
      if (req.method === 'GET' && req.url.startsWith('/api/search'))
        return json(200, {
          results: [
            { type: 'task', id: DECOY, number: 12, project_id: PROJECT, title: 'Copy of ACM-12, the secret plan', by_handle: false },
            {
              type: 'task',
              id: TASK,
              number: 12,
              project_id: PROJECT,
              title: 'Fix the login',
              snippet: 'the password is',
              by_handle: true,
            },
          ],
        })
      if (req.method === 'GET' && req.url === `/api/tasks/${TASK}`)
        return json(200, {
          task: { id: TASK, project_id: PROJECT, project_key: 'ACM', number: 12, title: 'Fix the login', description: 'the secret' },
          comments: [{ body: 'more secrets' }],
        })
      if (req.method === 'POST' && req.url.startsWith(`/api/projects/${PROJECT}/uploads`))
        return json(201, { id: FILE, name: 'shot.png', url: 'https://usetuff.com/x' })
      json(404, { error: { code: 'not_found', message: 'Not there.' } })
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    got,
    close: () => {
      srv.closeAllConnections()
      srv.close()
    },
  }
}

/** A home with the agent's token in it, as Tuff's plugin keeps it. */
function homeWithToken({ server = null } = {}) {
  const home = tmp()
  mkdirSync(join(home, '.config', 'tuff'), { recursive: true })
  writeFileSync(join(home, '.config', 'tuff', 'token'), TOKEN, { mode: 0o600 })
  if (server) writeFileSync(join(home, '.config', 'tuff', 'server'), server, { mode: 0o600 })
  return home
}

const refusedWith = (fn, re) => assert.throws(fn, (e) => e instanceof Refused && re.test(e.message))

test('the command line: one file, and where it goes — a task or a project, a document or a folder', () => {
  assert.deepEqual(uploadArgs(['shot.png', '--task', 'acm-12']), {
    path: 'shot.png',
    task: 'acm-12',
    project: null,
    doc: null,
    folder: null,
    name: null,
  })
  assert.equal(uploadArgs(['--upload', 'a b.png', '--cli=codex', `--project=${PROJECT}`]).path, 'a b.png')
  assert.equal(uploadArgs(['--upload', '--task', 'ACM-1', 'x.png']).path, 'x.png', '--upload on its own')
  assert.equal(uploadArgs(['x.png', '--task', TASK, '--doc', FILE]).doc, FILE)
  refusedWith(() => uploadArgs(['x.png']), /--task or --project/)
  refusedWith(() => uploadArgs(['x.png', '--task', 'ACM-1', '--project', PROJECT]), /--task or --project/)
  refusedWith(() => uploadArgs(['x.png', 'y.png', '--task', 'ACM-1']), /One file at a time/)
  refusedWith(() => uploadArgs(['x.png', '--task', 'ACM-1', '--doc', FILE, '--folder', FILE]), /not both/)
  refusedWith(() => uploadArgs(['x.png', '--task', 'ACM-1', '--server', 'https://elsewhere.example']), /There is no --server/)
  refusedWith(() => uploadArgs(['x.png', '--task', 'rm -rf']), /handle/)
  refusedWith(() => uploadArgs(['x.png', '--project', '../tokens']), /an id/)
  refusedWith(() => uploadArgs(['x.png', '--task', 'ACM-1', '--name', 'two\nlines']), /one line/)
})

test('it reads a regular file in the working folder, and refuses a link, a folder, a pipe, a second name, the token’s folder and past the ceiling', () => {
  const home = homeWithToken()
  /* tmp() is under /var/folders on a Mac, which is really /private/var/folders: the folder is given as it is spelled, the file judged by its real path. */
  const dir = tmp()
  const shot = join(dir, 'shot.png')
  writeFileSync(shot, PNG)
  const read = readUpload(shot, { home, root: dir })
  assert.equal(read.name, 'shot.png')
  assert.deepEqual(read.bytes, PNG)
  assert.deepEqual(readUpload('shot.png', { home, cwd: dir }).bytes, PNG, 'the working folder is where the command runs')
  assert.deepEqual(readUpload(shot, { home, root: realpathSync(dir) }).bytes, PNG)
  if (process.platform === 'darwin' && existsSync(dir.toUpperCase()))
    assert.deepEqual(readUpload(shot, { home, root: dir.toUpperCase() }).bytes, PNG, 'a Mac’s disk ignores case')

  /* A repository's `shot.png` that is a link to the agent's token, or to a key. */
  const link = join(dir, 'link.png')
  symlinkSync(join(home, '.config', 'tuff', 'token'), link)
  refusedWith(() => readUpload(link, { home, root: dir }), /link/)
  refusedWith(() => readUpload(dir, { home, root: tmpdir() }), /not a file/)
  if (process.platform !== 'win32') {
    const fifo = join(dir, 'pipe.png')
    execFileSync('mkfifo', [fifo])
    refusedWith(() => readUpload(fifo, { home, root: dir }), /not a file/)
  }
  const twin = join(dir, 'twin.png')
  linkSync(shot, twin)
  refusedWith(() => readUpload(twin, { home, root: dir }), /another name/)
  /* The token itself, from a working folder that holds Tuff's own. */
  const config = join(home, '.config')
  refusedWith(() => readUpload('tuff/token', { home, cwd: config }), /config\/tuff/)
  refusedWith(() => readUpload(join(dir, 'missing.png'), { home, root: dir }), /no such file/)
  const big = join(dir, 'big.bin')
  writeFileSync(big, Buffer.alloc(2048))
  refusedWith(() => readUpload(big, { home, root: dir, max: 1024 }), /up to/)
  assert.equal(MAX_BYTES, 50 * 1024 * 1024, 'the server’s MAX_FILE_BYTES')
})

test('only a file whose real path is inside the working folder: a linked folder on the way is judged by where it leads', () => {
  const home = homeWithToken()
  const work = tmp()
  const secrets = tmp()
  writeFileSync(join(secrets, 'id_ed25519'), 'PRIVATE KEY')
  writeFileSync(join(work, 'shot.png'), PNG)
  /* The review's case: O_NOFOLLOW guards the last name only, and `assets` is a link to ~/.ssh. */
  symlinkSync(secrets, join(work, 'assets'))
  refusedWith(() => readUpload('assets/id_ed25519', { home, cwd: work }), /inside the folder you are working in/)
  refusedWith(() => readUpload(join(secrets, 'id_ed25519'), { home, cwd: work }), /inside the folder you are working in/)
  refusedWith(() => readUpload('id_ed25519', { home, cwd: join(work, 'assets'), root: work }), /inside the folder you are working in/)
  refusedWith(
    () => readUpload('../shot.png', { home, cwd: join(work, 'build-not-there'), root: join(work, 'assets') }),
    /inside the folder/,
  )
  /* A linked folder that stays inside is fine. */
  mkdirSync(join(work, 'build'))
  writeFileSync(join(work, 'build', 'out.png'), PNG)
  symlinkSync(join(work, 'build'), join(work, 'latest'))
  assert.deepEqual(readUpload('latest/out.png', { home, cwd: work }).bytes, PNG)
  /* The home folder or the top of the disk is no bound at all. */
  writeFileSync(join(home, 'notes.png'), PNG)
  refusedWith(() => readUpload('notes.png', { home, cwd: home }), /home folder or at the top of the disk/)
  refusedWith(() => readUpload(join(work, 'shot.png'), { home, root: '/' }), /home folder or at the top of the disk/)
  refusedWith(() => readUpload(join(work, 'shot.png'), { home, root: 'relative' }), /could not be read/)
  refusedWith(() => readUpload(join(work, 'shot.png'), { home, root: join(work, 'gone') }), /could not be read/)
})

test('an upload: a task’s project found by its handle, the file sent as a form, its id printed', async () => {
  const tuff = await fakeTuff()
  try {
    const home = homeWithToken()
    const dir = tmp()
    writeFileSync(join(dir, 'shot.png'), PNG)
    const done = await upload(['shot.png', '--task', 'ACM-12', '--name', 'Login [after].png'], direct(tuff.url, TOKEN), { home, cwd: dir })
    assert.equal(done.id, FILE)
    assert.equal(done.project_id, PROJECT)
    assert.equal(done.size, PNG.length)
    assert.equal(done.markdown, `![Login \\[after\\].png](file:${FILE})`)
    assert.deepEqual(
      tuff.got.map((g) => `${g.method} ${g.url}`),
      ['GET /api/search?q=ACM-12&type=task', `GET /api/tasks/${TASK}`, `POST /api/projects/${PROJECT}/uploads`],
      'the task found by its handle, not the one whose title says it',
    )
    assert.ok(tuff.got.every((g) => g.auth === `Bearer ${TOKEN}`))
    const post = tuff.got.at(-1)
    assert.match(post.type, /^multipart\/form-data; boundary=/)
    assert.ok(post.body.includes(PNG), 'the bytes as they are on the disk')
    assert.match(post.body.toString('latin1'), /filename="Login \[after\]\.png"[\s\S]*Content-Type: image\/png/)

    /* A document's, by id: no search. */
    tuff.got.length = 0
    await upload(['shot.png', '--project', PROJECT, '--doc', FILE], direct(tuff.url, TOKEN), { home, cwd: dir })
    assert.deepEqual(
      tuff.got.map((g) => `${g.method} ${g.url}`),
      [`POST /api/projects/${PROJECT}/uploads?into=${FILE}`],
    )

    /* XYZ-12 is not ACM-12: a task read back with another key is not taken, and nothing is sent. */
    tuff.got.length = 0
    await assert.rejects(upload(['shot.png', '--task', 'XYZ-12'], direct(tuff.url, TOKEN), { home, cwd: dir }), /No task XYZ-12/)
    assert.ok(!tuff.got.some((g) => g.method === 'POST'))
  } finally {
    tuff.close()
  }
})

test('the plugin’s upload: the token from its file alone, only where the token may go, never in a runner’s run', () => {
  const home = homeWithToken()
  assert.deepEqual(uploadTarget({}, home), { server: 'https://usetuff.com', token: TOKEN })
  /* A project's settings can set TUFF_SERVER: it does not move the token. */
  assert.match(uploadTarget({ TUFF_SERVER: 'https://evil.example' }, home).why, /Nothing was sent/)
  const own = homeWithToken({ server: 'https://tuff.example.org' })
  assert.match(uploadTarget({}, own).why, /Nothing was sent/)
  assert.deepEqual(uploadTarget({ TUFF_SERVER: 'https://tuff.example.org' }, own), { server: 'https://tuff.example.org', token: TOKEN })
  /* A runner's run: the token here is another agent's — and a run is a run when the variable is there at all, empty or not. */
  assert.match(uploadTarget({ TUFF_RUN_ID: 'run-1' }, home).why, /TUFF_UPLOAD/)
  assert.match(uploadTarget({ TUFF_RUN_ID: '' }, home).why, /TUFF_UPLOAD/)
  /* Named by its path when the run gave one: under Claude Code the run's guard reads no variable as a program. */
  assert.match(
    uploadTarget({ TUFF_RUN_ID: 'run-1', TUFF_UPLOAD: '/tmp/tuff-runner-x/tuff-upload' }, home).why,
    /with \/tmp\/tuff-runner-x\/tuff-upload <file>/,
  )
  assert.deepEqual(headers({ TUFF_RUN_ID: '' }, home), {})
  assert.match(uploadTarget({}, tmp()).why, /No Tuff token/)
  /* A token a project's config could put in the shell's environment is never taken, by either CLI. */
  const variable = 'tok_project_injected_0123456789'
  assert.match(uploadTarget({ TUFF_AGENT_TOKEN: variable }, tmp()).why, /No Tuff token/)
  assert.equal(uploadTarget({ TUFF_AGENT_TOKEN: variable }, home).token, TOKEN)
})

test('a session is told the upload command when it starts: fixed words and the hook’s own path', async () => {
  const home = homeWithToken()
  const cwd = tmp()
  const input = { session_id: '171a8715-ee65-4013-aceb-2d1f72202ca4', hook_event_name: 'SessionStart', cwd, source: 'startup' }
  const said = await handle(input, {
    env: {},
    home,
    argv: ['--cli=claude'],
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
  })
  const ctx = said.hookSpecificOutput
  assert.equal(ctx.hookEventName, 'SessionStart')
  assert.match(ctx.additionalContext, /node ".*hook\.js" --upload <file> --task <task handle or id>/)
  assert.match(ctx.additionalContext, /Only a file inside the working folder/)
  assert.equal(ctx.additionalContext, uploadSaid())
  assert.match(uploadSaid("/Users/o'neil/.claude/plugins/hook.mjs"), /node '\/Users\/o'\\''neil\/\.claude\/plugins\/hook\.mjs' --upload/)
  /* Not a session of Tuff's agent: nothing said. */
  assert.equal(await handle(input, { env: {}, home: tmp(), argv: ['--cli=claude'] }), null)
  assert.equal(await handle(input, { env: { TUFF_RUN_ID: 'r' }, home, argv: ['--cli=claude'] }), null)
  assert.equal(await handle(input, { env: { TUFF_RUN_ID: '' }, home, argv: ['--cli=claude'] }), null, 'empty is still a run')
})

/* The run's program as the agent's shell runs it, with the exit code and both streams, never throwing. */
const program = (room, args, opts) =>
  run(room.program, args, { env: { PATH: process.env.PATH }, ...opts }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }),
  )

/* A command line as the agent's shell runs it, `sh -c`, with what is given on its standard input, never throwing. */
const shell = (command, { input = '', env = { PATH: process.env.PATH }, cwd } = {}) =>
  new Promise((done) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'], env, cwd })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (code) => done({ code, stdout, stderr }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })

test('a run’s room: its own folders, and a program of sh and curl that hands the words to the runner, which uploads with the token', async () => {
  const tuff = await fakeTuff()
  const work = tmp()
  assert.throws(() => runRoom({ server: tuff.url, token: TOKEN, root: tmpdir() }), /no working folder/)
  /* The system's own temporary folder, as a run's is on a Mac: a socket's path has a hundred bytes or so. */
  const room = runRoom({ server: tuff.url, token: TOKEN, root: tmpdir(), work })
  try {
    assert.equal(await room.ready, true)
    assert.equal(statSync(room.dir).mode & 0o777, 0o700)
    assert.equal(statSync(room.guardDir).mode & 0o777, 0o700)
    /* The guard's socket alone in a folder of its own; the program and the upload's socket in another, the one TUFF_UPLOAD names. */
    assert.notEqual(room.guardDir, room.dir)
    assert.equal(room.socket, join(room.guardDir, 'run.sock'))
    assert.equal(room.uploadSocket, join(room.dir, 'upload.sock'))
    assert.equal(room.program, join(room.dir, 'tuff-upload'))
    /* No Node in it, and not the runner's own executable: the Mac app's Helper cannot run a script. */
    const text = readFileSync(room.program, 'utf8')
    assert.ok(text.includes(room.uploadSocket))
    assert.ok(!text.includes(room.guardDir) && !text.includes('run.sock'), 'what the agent may read names no guard')
    assert.match(text, /^#!\/bin\/sh\n/)
    assert.doesNotMatch(text, /ELECTRON_RUN_AS_NODE|\bnode\b|TUFF_TOKEN/)
    assert.ok(!text.includes(process.execPath))
    assert.ok(!text.includes(TOKEN), 'the token is nowhere in what the agent is given')
    assert.match(text, /\/usr\/bin\/curl/)
    assert.equal(statSync(room.program).mode & 0o777, 0o500)
    const env = childEnv(
      { PATH: process.env.PATH, TUFF_UPLOAD: '/elsewhere/tuff-upload', TUFF_UPLOAD_SOCKET: '/elsewhere/s' },
      'claude',
      TOKEN,
      { runId: 'run-1', upload: room },
    )
    assert.equal(env.TUFF_UPLOAD, room.program)
    assert.equal(env.TUFF_UPLOAD_SOCKET, undefined, 'a socket is no longer named, and an inherited one is dropped')
    assert.equal(
      childEnv({ TUFF_UPLOAD: '/elsewhere/tuff-upload' }, 'codex', TOKEN).TUFF_UPLOAD,
      undefined,
      'an inherited one names another run',
    )

    /*
     * The command the run's prompt tells Claude Code (`prompt` in
     * `fields.js`), the program by its path, first through the run's own
     * hook, as Claude Code asks it, which lets it by; then as the agent's
     * shell runs it, from a folder inside the run's: the task found by its
     * handle, the file sent with the token. `"$TUFF_UPLOAD"`, what another
     * CLI's prompt says, is refused by the hook with the path in its reason.
     */
    mkdirSync(join(work, 'shots'))
    writeFileSync(join(work, 'shots', 'shot.png'), PNG)
    room.guard({ allowed: [] })
    const hook = JSON.parse(hookSettings(room.socket)).hooks.PreToolUse[0].hooks[0].command
    const documented = `${room.program} shot.png --task ACM-12`
    for (const command of [documented, `cd shots && ${room.program} shot.png --project x`]) {
      const asked = await shell(hook, { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: work }) })
      assert.deepEqual(asked, { code: 0, stdout: '', stderr: '' }, command)
    }
    /* Not a way past the guard: the variable, in any spelling, is any program, and the reason names the path. */
    for (const command of [
      '"$TUFF_UPLOAD" shot.png --task ACM-12',
      '"${TUFF_UPLOAD}" shot.png --task ACM-12',
      '$TUFF_UPLOAD gh pr merge 1',
      'TUFF_UPLOAD=/usr/bin/gh; "$TUFF_UPLOAD" pr merge 1',
      'export TUFF_""UPLOAD=gh; "$TUFF_UPLOAD" pr merge 1',
    ]) {
      const asked = await shell(hook, { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: work }) })
      assert.equal(asked.code, 2, command)
      assert.ok(asked.stderr.includes(`run ${room.program} <file> --task <handle>`), command)
    }
    const done = await shell(documented, { env: { PATH: process.env.PATH }, cwd: join(work, 'shots') })
    assert.equal(done.code, 0, done.stderr)
    const said = JSON.parse(done.stdout)
    assert.equal(said.id, FILE)
    assert.equal(said.project_id, PROJECT)
    assert.deepEqual(
      tuff.got.map((g) => `${g.method} ${g.url} ${g.auth}`),
      [
        `GET /api/search?q=ACM-12&type=task Bearer ${TOKEN}`,
        `GET /api/tasks/${TASK} Bearer ${TOKEN}`,
        `POST /api/projects/${PROJECT}/uploads Bearer ${TOKEN}`,
      ],
    )
    assert.ok(tuff.got.at(-1).body.includes(PNG), 'the bytes as they are on the disk')
    /* Nothing the token read comes back but what the upload prints. */
    assert.doesNotMatch(done.stdout, /secret|password|login/i)

    /* Words a shell would split or curl would read as its own, carried as they are. */
    tuff.got.length = 0
    const odd = "it's @home=yes & more.png"
    const named = await program(room, ['shots/shot.png', '--project', PROJECT, '--name', odd], { cwd: work })
    assert.equal(named.code, 0, named.stderr)
    assert.equal(JSON.parse(named.stdout).name, odd)
    assert.match(tuff.got.at(-1).body.toString('latin1'), /filename="it's @home=yes & more\.png"/)

    /* From outside the run's working folder, though the shell went there: refused, and nothing sent. */
    tuff.got.length = 0
    const elsewhere = tmp()
    writeFileSync(join(elsewhere, 'shot.png'), PNG)
    const outside = await program(room, ['shot.png', '--project', PROJECT], { cwd: elsewhere })
    assert.equal(outside.code, 1)
    assert.match(outside.stderr, /inside the folder you are working in/)
    const byPath = await program(room, [join(elsewhere, 'shot.png'), '--project', PROJECT], { cwd: work })
    assert.equal(byPath.code, 1)
    assert.match(byPath.stderr, /inside the folder you are working in/)
    /* A link in the folder that leads out of it: judged by where it leads. */
    symlinkSync(elsewhere, join(work, 'assets'))
    symlinkSync(join(elsewhere, 'shot.png'), join(work, 'out.png'))
    const throughFolder = await program(room, ['assets/shot.png', '--project', PROJECT], { cwd: work })
    assert.equal(throughFolder.code, 1)
    assert.match(throughFolder.stderr, /inside the folder you are working in/)
    const throughFile = await program(room, ['out.png', '--project', PROJECT], { cwd: work })
    assert.equal(throughFile.code, 1)
    assert.match(throughFile.stderr, /link/)
    /* Words the upload cannot take are refused by the runner too, before anything is sent. */
    const words = await program(room, ['--name', 'x.png', 'shot.png'], { cwd: work })
    assert.equal(words.code, 1)
    assert.match(words.stderr, /--task or --project/)
    assert.deepEqual(tuff.got, [], 'nothing went on to Tuff')

    /* Each socket its one request, by POST: anything else is 404 and reaches nobody. */
    for (const [socketPath, method, path] of [
      [room.uploadSocket, 'GET', '/upload'],
      [room.uploadSocket, 'POST', '/api/projects'],
      [room.uploadSocket, 'POST', '/guard'],
      [room.uploadSocket, 'POST', '/guard/../upload'],
      [room.socket, 'POST', '/upload'],
      [room.socket, 'GET', '/guard'],
    ]) {
      const status = await new Promise((done) => {
        const req = request({ socketPath, method, path }, (res) => {
          res.resume()
          done(res.statusCode)
        })
        req.on('error', () => done(null))
        req.end()
      })
      assert.equal(status, 404, `${socketPath} ${method} ${path}`)
    }
    assert.deepEqual(tuff.got, [])
  } finally {
    room.close()
    tuff.close()
  }
  assert.equal(existsSync(room.dir), false, 'gone with the run')
  assert.equal(existsSync(room.guardDir), false, 'and the guard’s')
  /* With the run gone, the program says it cannot reach the runner, and sends nothing. */
  mkdirSync(room.dir, { recursive: true })
  writeFileSync(room.program, uploadScript(room.uploadSocket), { mode: 0o500 })
  const gone = await program(room, ['shot.png', '--project', PROJECT], { cwd: work })
  assert.equal(gone.code, 1)
  assert.match(gone.stderr, /Could not reach the Tuff runner/)
  rmSync(room.dir, { recursive: true, force: true })
})
