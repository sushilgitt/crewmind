import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { forHello } from '../src/cli.js'
import {
  agyModels,
  CLAUDE_MODELS,
  cleanModels,
  codexModels,
  MAX_MODELS,
  modelLists,
  parseAgyModels,
  parseCodexCache,
  parseGrokModels,
} from '../src/models.js'
import { fakeTuff, records, runnerFor, stub, tmp, until } from './helpers.js'

test('a model’s name loses its control and format characters, which the server refuses', () => {
  assert.deepEqual(
    cleanModels([
      { id: 'a', name: '‮SUPO‬' },
      { id: 'b', name: 'Op­us​ 4' },
      { id: 'c', name: 'One\u0007\tTwo' },
      { id: 'd', name: '⁦⁩' },
    ]),
    [
      { id: 'a', name: 'SUPO' },
      { id: 'b', name: 'Opus 4' },
      { id: 'c', name: 'One Two' },
      { id: 'd', name: 'd' },
    ],
  )
})

test('Claude Code’s models are its four aliases, which always mean the latest', () => {
  assert.deepEqual(CLAUDE_MODELS, [
    { id: 'fable', name: 'Fable' },
    { id: 'opus', name: 'Opus' },
    { id: 'sonnet', name: 'Sonnet' },
    { id: 'haiku', name: 'Haiku' },
  ])
  assert.deepEqual(cleanModels(CLAUDE_MODELS), CLAUDE_MODELS)
})

test('the Codex cache: the models its picker lists, in priority order, hidden ones and bad ids dropped', () => {
  const cache = {
    fetched_at: '2026-11-28T10:00:00Z',
    models: [
      { slug: 'gpt-5.4', display_name: 'gpt-5.4', visibility: 'list', priority: 2 },
      { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', priority: 0 },
      { slug: 'codex-auto-review', display_name: 'Codex Auto Review', visibility: 'hide', priority: 1 },
      { slug: '--yolo', display_name: 'A flag', visibility: 'list', priority: 3 },
      { slug: 'has space', display_name: 'Spaced', visibility: 'list', priority: 4 },
      { slug: 'gpt-5.4-mini', display_name: '  GPT-5.4-Mini\n', visibility: 'list', priority: 4 },
      { slug: 'no-name', visibility: 'list', priority: 5 },
      { slug: 'gpt-5.5', display_name: 'Twice', visibility: 'list', priority: 6 },
      { slug: 'long', display_name: 'x'.repeat(200), visibility: 'list', priority: 7 },
      'garbage',
      null,
    ],
  }
  const got = parseCodexCache(JSON.stringify(cache))
  assert.deepEqual(got.slice(0, 4), [
    { id: 'gpt-5.5', name: 'GPT-5.5' },
    { id: 'gpt-5.4', name: 'gpt-5.4' },
    { id: 'gpt-5.4-mini', name: 'GPT-5.4-Mini' },
    { id: 'no-name', name: 'no-name' },
  ])
  assert.equal(got[4].id, 'long')
  assert.equal(got[4].name.length, 60)
  assert.equal(got.length, 5)

  const many = {
    models: Array.from({ length: 60 }, (_, i) => ({ slug: `m${i}`, display_name: `M ${i}`, visibility: 'list', priority: i })),
  }
  assert.equal(parseCodexCache(JSON.stringify(many)).length, MAX_MODELS)
  assert.equal(parseCodexCache('not json'), null)
  assert.equal(parseCodexCache('{"models": "no"}'), null)
})

test('the Codex cache is read from CODEX_HOME when it is set, and none is no list', async () => {
  const home = tmp()
  mkdirSync(join(home, '.codex'))
  writeFileSync(
    join(home, '.codex', 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'a', display_name: 'A', visibility: 'list' }] }),
  )
  const other = tmp()
  writeFileSync(join(other, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'b', display_name: 'B', visibility: 'list' }] }))
  assert.deepEqual(await codexModels({ env: { HOME: home } }), [{ id: 'a', name: 'A' }])
  assert.deepEqual(await codexModels({ env: { HOME: home, CODEX_HOME: other } }), [{ id: 'b', name: 'B' }])
  assert.equal(await codexModels({ env: { HOME: tmp() } }), null)
})

test('Codex says its catalog now through `codex debug models`, no shell, and the cache file is left for when it cannot', async () => {
  const home = tmp()
  mkdirSync(join(home, '.codex'))
  writeFileSync(
    join(home, '.codex', 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'old', display_name: 'Old', visibility: 'list' }] }),
  )
  const seen = []
  const live = JSON.stringify({
    models: [
      { slug: 'gpt-6-sol', display_name: 'GPT-6-Sol', visibility: 'list', priority: 1 },
      { slug: 'hidden', display_name: 'Hidden', visibility: 'hide', priority: 0 },
    ],
  })
  const ok = (path, args, opts, cb) => {
    seen.push({ path, args, shell: opts.shell, timeout: opts.timeout })
    cb(null, live)
  }
  assert.deepEqual(await codexModels({ env: { HOME: home }, path: '/bin/codex', run: ok }), [{ id: 'gpt-6-sol', name: 'GPT-6-Sol' }])
  assert.deepEqual(seen[0].args, ['debug', 'models'])
  assert.equal(seen[0].shell, undefined)
  assert.ok(seen[0].timeout > 0)
  const failing = (_p, _a, _o, cb) => cb(new Error('no network'))
  assert.deepEqual(await codexModels({ env: { HOME: home }, path: '/bin/codex', run: failing }), [{ id: 'old', name: 'Old' }])
  const empty = (_p, _a, _o, cb) => cb(null, '{"models":[]}')
  assert.deepEqual(await codexModels({ env: { HOME: home }, path: '/bin/codex', run: empty }), [{ id: 'old', name: 'Old' }])
})

test('agy models: its header line skipped, a line of id and name by tab each, garbage dropped', () => {
  const out = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)\r',
    '\tno id',
    'no tab here',
    '-bad\tA flag',
    'x y\tSpaced',
    'claude-sonnet\t',
    '',
  ].join('\n')
  assert.deepEqual(parseAgyModels(out), [
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { id: 'claude-sonnet', name: 'claude-sonnet' },
  ])
  assert.deepEqual(parseAgyModels('Fetching available models...\n'), [])
})

test('agy models is started without a shell and given a deadline; past it, or failing, there is no list', async () => {
  let asked
  const ok = await agyModels('/x/agy', {
    run: (file, args, opts, cb) => {
      asked = { file, args, opts }
      cb(null, 'Fetching available models...\ngemini-4\tGemini 4\n')
    },
  })
  assert.deepEqual(ok, [{ id: 'gemini-4', name: 'Gemini 4' }])
  assert.equal(asked.file, '/x/agy')
  assert.deepEqual(asked.args, ['models'])
  assert.equal(asked.opts.timeout, 8000)
  assert.ok(asked.opts.maxBuffer > 0 && asked.opts.maxBuffer <= 1 << 20)
  assert.equal(asked.opts.shell, undefined)

  // A real process that never answers, killed at the deadline.
  const dir = tmp()
  const slow = join(dir, 'agy')
  writeFileSync(slow, `#!${process.execPath}\nprocess.stdout.write('gemini-4\\tGemini 4\\n'); setInterval(() => {}, 1000)\n`, {
    mode: 0o755,
  })
  const started = Date.now()
  assert.equal(await agyModels(slow, { timeoutMs: 200 }), null)
  assert.ok(Date.now() - started < 3000)

  assert.equal(await agyModels('/nowhere/agy'), null)
  assert.equal(await agyModels('/x/agy', { run: (_f, _a, _o, cb) => cb(new Error('offline'), '') }), null)
})

test('the lists land each on its own: a slow Antigravity holds neither the others nor a hello back', async () => {
  let release
  const lists = modelLists({
    agy: true,
    readers: {
      claude: () => CLAUDE_MODELS,
      codex: async () => [{ id: 'gpt-5.5', name: 'GPT-5.5' }],
      agy: () => new Promise((r) => (release = r)),
    },
  })
  const found = { claude: { path: '/c' }, codex: { path: '/x' }, agy: { path: '/a' } }
  lists.refresh(found)
  await lists.settled(50)
  assert.equal(lists.read, false)
  const now = lists.get(found)
  assert.deepEqual(Object.keys(now), ['claude', 'codex'])
  release([{ id: 'gemini-4', name: 'Gemini 4' }])
  await until(() => lists.read)
  assert.deepEqual(lists.get(found).agy, [{ id: 'gemini-4', name: 'Gemini 4' }])
  // Only for the CLIs found.
  assert.deepEqual(Object.keys(lists.get({ codex: { path: '/x' } })), ['codex'])
})

test('Antigravity is asked only on a machine that has it', async () => {
  const dir = tmp()
  const marker = join(dir, 'asked')
  const agy = join(dir, 'agy')
  writeFileSync(
    agy,
    `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(marker)}, '1'); process.stdout.write('Fetching available models...\\ngemini-4\\tGemini 4\\n')\n`,
    { mode: 0o755 },
  )
  const found = { agy: { path: agy } }
  const none = modelLists({ env: { HOME: tmp() } })
  await none.refresh({ agy: { path: agy, missing: true } })
  assert.equal(existsSync(marker), false)
  const on = modelLists({ env: { HOME: tmp() } })
  await on.refresh(found)
  assert.deepEqual(on.get(found), { agy: [{ id: 'gemini-4', name: 'Gemini 4' }] })
  assert.equal(existsSync(marker), true)
})

test('the hello carries each CLI’s models beside it, and none for a CLI without a list', () => {
  const found = {
    claude: { name: 'claude', version: '2.1.332', path: '/c', outdated: false, others: [] },
    codex: { name: 'codex', version: '0.80.0', path: '/x', outdated: false, others: [] },
  }
  assert.deepEqual(forHello(found, { claude: CLAUDE_MODELS, codex: [] }), [
    { name: 'claude', version: '2.1.332', path: '/c', outdated: false, others: [], models: CLAUDE_MODELS, trial: true },
    { name: 'codex', version: '0.80.0', path: '/x', outdated: false, others: [], trial: true },
  ])
  assert.equal(forHello(found)[0].models, undefined)
})

test('the runner’s hello says the models of the CLIs it found', async (t) => {
  const tuff = await fakeTuff()
  const home = tmp()
  mkdirSync(join(home, '.codex'))
  writeFileSync(
    join(home, '.codex', 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list' }] }),
  )
  const bin = tmp()
  const record = join(bin, 'record')
  const { runner } = runnerFor(tuff, {
    cliPath: stub(bin, 'claude'),
    settings: { codex_path: stub(bin, 'codex', { version: 'codex-cli 0.80.0', record }) },
    env: { PATH: tmp(), HOME: home },
  })
  runner.start()
  t.after(async () => {
    await runner.shutdown()
    await tuff.close()
  })
  await until(() => tuff.of('/api/runner/hello').length)
  const clis = tuff.of('/api/runner/hello')[0].body.clis
  assert.deepEqual(clis.find((c) => c.name === 'claude').models, CLAUDE_MODELS)
  assert.deepEqual(clis.find((c) => c.name === 'codex').models, [{ id: 'gpt-5.5', name: 'GPT-5.5' }])
  assert.deepEqual(records(record), [], 'reading Codex’s models starts no Codex')
})

test('Grok Build’s models are the ids `grok models` lists, its own words around them skipped', () => {
  const out =
    'You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.7-build-fast\n  - --always-approve\n  - grok-4.6\n'
  assert.deepEqual(parseGrokModels(out), [
    { id: 'grok-4.7', name: 'grok-4.7' },
    { id: 'grok-4.7-build-fast', name: 'grok-4.7-build-fast' },
    { id: 'grok-4.6', name: 'grok-4.6' },
  ])
  assert.deepEqual(parseGrokModels('Default model: grok-4.7\n'), [])
})

test('a CLI asked for its models runs with its own folder on the PATH, so a Node script finds node from the Dock', async () => {
  const seen = []
  const run = (_p, _a, opts, cb) => {
    seen.push(opts.env.PATH)
    cb(null, '{"models":[]}')
  }
  await codexModels({ env: { HOME: '/nowhere', PATH: '/usr/bin:/bin' }, path: '/usr/local/bin/codex', run })
  assert.equal(seen[0], '/usr/local/bin:/usr/bin:/bin')
})
