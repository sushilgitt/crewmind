/* The person's MCP configs are written into temp homes and folders here;
   the machine's own are never read. */
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  agyFingerprint,
  agyIsolation,
  agyServers,
  agySettings,
  bothSpellings,
  claudeServers,
  claudeToolPrefix,
  codexConfig,
  isolation,
  jsonc,
  jsonPairs,
  Pairs,
  parseCodexToml,
  pointsAt,
} from '../src/mcp.js'
import { tmp } from './helpers.js'

const SERVER = 'https://usetuff.com'
const env = { CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }

test('a server points at this Tuff by any address in its config: its url, an mcp-remote argument, a www.', () => {
  assert.ok(pointsAt({ type: 'http', url: 'https://usetuff.com/mcp' }, SERVER))
  assert.ok(pointsAt({ command: 'npx', args: ['-y', 'mcp-remote', 'https://www.usetuff.com/mcp'] }, SERVER))
  assert.ok(pointsAt(['npx', 'mcp-remote@latest', 'https://USETUFF.com/mcp?x=1'], SERVER))
  assert.ok(!pointsAt({ url: 'https://usetuff.com.evil.example/mcp' }, SERVER))
  assert.ok(!pointsAt({ url: 'https://example.com/?next=usetuff.com' }, SERVER))
  /* The same host on another port or scheme, or with a trailing dot, is taken for this Tuff: missing one is worse than turning one off. */
  assert.ok(pointsAt({ url: 'https://usetuff.com:8443/mcp' }, SERVER), 'another port of the same host')
  /* A Tuff on this machine keeps its port: every local MCP server of the person's shares its host. */
  assert.ok(!pointsAt({ url: 'http://localhost:4000/mcp' }, 'http://localhost:3000'), 'another local port is another server')
  assert.ok(!pointsAt({ url: 'http://127.0.0.1:3845/mcp' }, 'http://127.0.0.1:8787'), 'a local Figma is not a local Tuff')
  assert.ok(pointsAt({ url: 'http://localhost.:3000/mcp' }, 'http://localhost:3000'), 'its own port, a trailing dot')
  assert.ok(pointsAt({ url: 'http://usetuff.com.:8443/mcp' }, SERVER), 'a trailing dot, another port and scheme')
  /* Every name of this machine is one host, told apart by the port. */
  assert.ok(pointsAt({ url: 'http://localhost:3000/mcp' }, 'http://127.0.0.1:3000'), 'localhost is 127.0.0.1')
  assert.ok(pointsAt({ url: 'http://[::1]:3000/mcp' }, 'http://localhost:3000'), '::1 is localhost')
  assert.ok(!pointsAt({ url: 'http://example.com:3000/mcp' }, 'http://127.0.0.1:3000'), 'another host is another server')
  assert.ok(pointsAt({ url: 'http://localhost:3000/mcp' }, 'http://localhost:3000'))
})

test('Claude Code’s servers: ~/.claude.json at the top and for this folder and those above it, and .mcp.json up the tree', () => {
  const home = tmp()
  const root = tmp()
  const dir = join(root, 'app', 'web')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: { tuff: { type: 'http', url: 'https://usetuff.com/mcp' }, figma: { url: 'https://figma.com/mcp' } },
      projects: {
        [join(root, 'app')]: { mcpServers: { 'tuff (me)': { command: 'npx', args: ['mcp-remote', 'https://usetuff.com/mcp'] } } },
        '/elsewhere': { mcpServers: { other: { url: 'https://usetuff.com/mcp' } } },
      },
    }),
  )
  writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'project.tuff': { url: 'https://usetuff.com/mcp' } } }))
  assert.deepEqual([...claudeServers({ dir, home, env }).keys()].sort(), ['figma', 'project.tuff', 'tuff', 'tuff (me)'])
  const cut = isolation('claude', { dir, server: SERVER, home, env })
  assert.deepEqual(cut.cut.sort(), ['project_tuff', 'tuff', 'tuff__me_'])
  assert.equal(cut.clash, false)
  assert.equal(claudeToolPrefix('claude.ai Tuff'), 'claude_ai_Tuff')
})

test('CLAUDE_CONFIG_DIR moves ~/.claude.json, and a server of the person’s called tuff_agent is a clash', () => {
  const home = tmp()
  const config = tmp()
  writeFileSync(join(config, '.claude.json'), JSON.stringify({ mcpServers: { tuff_agent: { url: 'https://usetuff.com/mcp' } } }))
  const cut = isolation('claude', { dir: tmp(), server: SERVER, home, env: { CLAUDE_CONFIG_DIR: config } })
  assert.deepEqual(cut, { cut: [], clash: true })
})

test('a config that is missing or broken is skipped, not fatal', () => {
  const home = tmp()
  writeFileSync(join(home, '.claude.json'), '{ not json')
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex', 'config.toml'), '[[[ ]]] = = "')
  assert.deepEqual(isolation('claude', { dir: tmp(), server: SERVER, home, env }), { cut: [], clash: false })
  assert.deepEqual(isolation('codex', { dir: tmp(), server: SERVER, home, env }).cut, [])
})

const TOML = `
model = "gpt-5"
# a comment with [mcp_servers.fake] in it

[shell_environment_policy]
inherit = "all"
exclude = [
  "AWS_*", # theirs
  "AZURE_*",
]

[mcp_servers.tuff]
url = "https://usetuff.com/mcp"
bearer_token_env_var = "MY_TUFF"

[mcp_servers."tuff-remote"]
command = "npx"
args = [
  "-y",
  "mcp-remote",
  'https://usetuff.com/mcp',
]

[mcp_servers.figma]
url = "https://mcp.figma.com/mcp"

[mcp_servers]
inline = { url = "https://usetuff.com/mcp" }

[profiles.x]
url = "https://usetuff.com/mcp"
`

test('Codex’s config.toml: its servers’ strings and the environment policy, without a TOML parser', () => {
  const { servers, policy } = parseCodexToml(`mcp_servers.dotted.url = "https://usetuff.com/mcp"\n${TOML}`)
  assert.deepEqual([...servers.keys()], ['dotted', 'tuff', 'tuff-remote', 'figma', 'inline'])
  assert.deepEqual(servers.get('tuff-remote'), ['npx', '-y', 'mcp-remote', 'https://usetuff.com/mcp'])
  assert.deepEqual(policy, { exclude: ['AWS_*', 'AZURE_*'], filters: false })
  assert.equal(parseCodexToml('[shell_environment_policy.filters]\n"AWS_*" = "exclude"\n').policy.filters, true)
})

test('Codex: the servers that reach this Tuff, from CODEX_HOME and the project’s .codex, and all of them when asked', () => {
  const home = tmp()
  const codexHome = tmp()
  writeFileSync(join(codexHome, 'config.toml'), TOML)
  const dir = tmp()
  mkdirSync(join(dir, '.codex'))
  writeFileSync(
    join(dir, '.codex', 'config.toml'),
    '[mcp_servers.local]\nurl = "https://usetuff.com/mcp"\n[mcp_servers."a.b"]\nurl = "https://usetuff.com/mcp"\n',
  )
  const e = { CODEX_HOME: codexHome }
  assert.deepEqual(codexConfig({ dir, home, env: e }).policy.exclude, ['AWS_*', 'AZURE_*'])
  const cut = isolation('codex', { dir, server: SERVER, home, env: e })
  assert.deepEqual(cut.cut, ['tuff', 'tuff-remote', 'inline', 'local'], 'a name Codex cannot be told about is left out')
  assert.deepEqual(cut.policy, { exclude: ['AWS_*', 'AZURE_*'], filters: false })
  assert.deepEqual(isolation('codex', { dir, server: SERVER, home, env: e, all: true }).cut, [
    'tuff',
    'tuff-remote',
    'figma',
    'inline',
    'local',
  ])
})

/* Antigravity: a home and folders of its own, with its config where agy reads it. */
function agyHome() {
  const home = tmp()
  const g = join(home, '.gemini')
  mkdirSync(join(g, 'config', 'plugins', 'tuffkit', '.antigravity-plugin'), { recursive: true })
  mkdirSync(join(g, 'config', 'plugins', 'figma'), { recursive: true })
  mkdirSync(join(g, 'antigravity'), { recursive: true })
  /* Comments and trailing commas, which agy reads. */
  writeFileSync(
    join(g, 'config', 'mcp_config.json'),
    `﻿{
  // mine, as me
  "mcpServers": {
    "tuff": { "serverUrl": "https://usetuff.com/mcp", "headers": { "Authorization": "Bearer person" }, },
    "github": { "command": "gh-mcp", "args": ["--url", "https://example.com/x//y"] }, /* not Tuff */
  },
}`,
  )
  writeFileSync(join(g, 'antigravity', 'mcp_config.json'), JSON.stringify({ mcpServers: { old: { url: 'https://www.usetuff.com/mcp' } } }))
  const kit = join(g, 'config', 'plugins', 'tuffkit')
  writeFileSync(join(kit, 'plugin.json'), JSON.stringify({ name: 'tuffkit', mcpServers: './.antigravity-plugin/servers.json' }))
  writeFileSync(
    join(kit, '.antigravity-plugin', 'servers.json'),
    JSON.stringify({ mcpServers: { cloud: { httpUrl: 'https://usetuff.com/mcp' } } }),
  )
  writeFileSync(
    join(g, 'config', 'plugins', 'figma', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { figma: { serverUrl: 'https://mcp.figma.com/mcp' } } }),
  )
  return home
}

test('JSON as Antigravity reads it: a byte-order mark, comments and trailing commas, and none of it inside a string', () => {
  assert.deepEqual(jsonc('﻿{ // c\n "a": "x // not, ]", /* b */ "b": [1, 2,], "c": "q\\"//", }'), { a: 'x // not, ]', b: [1, 2], c: 'q"//' })
  assert.equal(jsonc('{ not json'), undefined)
  assert.equal(jsonc(null), undefined)
})

test('Antigravity’s servers: its config and the older one, each plugin’s as <plugin>_<server>, and .agents/mcp_config.json in every workspace folder and above', () => {
  const home = agyHome()
  const root = tmp()
  const dir = join(root, 'app')
  const more = tmp()
  mkdirSync(join(dir, '.agents'), { recursive: true })
  mkdirSync(join(root, '.agents'))
  mkdirSync(join(more, '.agents'))
  writeFileSync(join(root, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { above: { url: 'https://usetuff.com/mcp' } } }))
  writeFileSync(
    join(dir, '.agents', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { here: { command: 'npx', args: ['mcp-remote', 'https://usetuff.com/mcp'] } } }),
  )
  writeFileSync(
    join(more, '.agents', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { added: { serverUrl: 'https://usetuff.com/mcp' } } }),
  )
  const names = agyServers({ dir, more: [more], home }).servers.map((s) => s.names.join('|'))
  for (const n of ['tuff', 'github', 'old', 'tuffkit_cloud|cloud', 'figma_figma|figma', 'here', 'above', 'added'])
    assert.ok(names.includes(n), n)
  const iso = agyIsolation({ dir, more: [more], server: SERVER, home })
  assert.deepEqual(iso.deny.sort(), ['above', 'added', 'cloud', 'here', 'old', 'tuff', 'tuffkit_cloud'])
  assert.deepEqual(iso.refuse, [])
  assert.ok(!iso.deny.includes('github') && !iso.deny.includes('figma_figma'), 'careful keeps the person’s other servers')
})

test('Antigravity under trusted denies every server of the person’s it can name, those it has connected to before too', () => {
  const home = agyHome()
  mkdirSync(join(home, '.gemini', 'antigravity-cli', 'mcp', 'gone_server'), { recursive: true })
  mkdirSync(join(home, '.gemini', 'antigravity-cli', 'mcp', 'tuff_agent'), { recursive: true })
  const iso = agyIsolation({ dir: tmp(), server: SERVER, home, all: true })
  for (const n of ['tuff', 'github', 'figma_figma', 'figma', 'gone_server']) assert.ok(iso.deny.includes(n), n)
  assert.ok(!iso.deny.includes('tuff_agent'), 'never the agent’s own')
})

test('Antigravity does not start when a server of the person’s cannot be denied: called tuff_agent, a name no rule holds, a config naming this Tuff that cannot be read', () => {
  const at = (servers, text) => {
    const home = tmp()
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
    writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), text ?? JSON.stringify({ mcpServers: servers }))
    return home
  }
  const clash = at({ tuff_agent: { url: 'https://example.com/mcp' } })
  assert.deepEqual(agyIsolation({ dir: tmp(), server: SERVER, home: clash }).refuse, [{ name: 'tuff_agent', why: 'clash' }])

  const odd = at({ 'my tuff/*)': { url: 'https://usetuff.com/mcp' }, 'not tuff': { url: 'https://x.dev' } })
  assert.deepEqual(agyIsolation({ dir: tmp(), server: SERVER, home: odd }).refuse, [{ name: 'my tuff/*)', why: 'name' }])
  assert.deepEqual(agyIsolation({ dir: tmp(), server: 'https://other.example', home: odd, all: true }).skipped, ['my tuff/*)', 'not tuff'])

  const broken = at(null, '{ "mcpServers": { "tuff": { "url": "https://usetuff.com/mcp" ')
  assert.equal(agyIsolation({ dir: tmp(), server: SERVER, home: broken }).refuse[0].why, 'unreadable')
  assert.deepEqual(
    agyIsolation({ dir: tmp(), server: 'https://other.example', home: broken }).refuse,
    [],
    'one naming another server is skipped',
  )
})

test('Antigravity’s settings for a run keep the person’s own rules, allow the agent’s server only in careful, deny each server whole, and hold careful to asking', () => {
  const home = tmp()
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(
    join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    '{ "permissions": { "allow": ["command(git)", "mcp(*)", "mcp(gh*/x)"], "ask": ["command(*)"], "deny": ["write_file(.git/)", 5], }, "toolPermission": "always-proceed", "model": "x" }',
  )
  assert.deepEqual(agySettings({ deny: ['tuff', 'bad name', 'tuff_agent', 'Tuff-Agent'], preset: 'careful', home }), {
    permissions: { allow: ['command(git)', 'mcp(tuff_agent/*)'], ask: ['command(*)'], deny: ['write_file(.git/)', 'mcp(tuff/*)'] },
    disableSlashCommands: true,
    toolPermission: 'request-review',
    allowNonWorkspaceAccess: false,
  })
  assert.deepEqual(agySettings({ deny: ['tuff'], preset: 'trusted', home }), {
    permissions: { allow: ['command(git)', 'mcp(*)', 'mcp(gh*/x)'], ask: ['command(*)'], deny: ['write_file(.git/)', 'mcp(tuff/*)'] },
    disableSlashCommands: true,
  })
})

test('JSON as Antigravity’s Go reader may take it: every pair kept, a key written twice too, comments and trailing commas', () => {
  const v = jsonPairs('﻿{ "a": 1, /* c */ "A": [2, { "b": "x" },], // d\n "a": "3", }')
  assert.ok(v instanceof Pairs)
  assert.deepEqual(
    v.pairs.map(([k]) => k),
    ['a', 'A', 'a'],
  )
  assert.equal(jsonPairs('{ "a": 1 } x'), undefined)
  assert.equal(jsonPairs('{ "a": '), undefined)
  assert.equal(jsonPairs(`${'['.repeat(70)}${']'.repeat(70)}`), undefined, 'nested too deep')
})

/** A home and a working folder, with what Antigravity reads written into them. */
function agyWorld(files = {}) {
  const home = tmp()
  const root = tmp()
  const dir = join(root, 'repo', 'app')
  mkdirSync(join(root, 'repo', '.git'), { recursive: true })
  mkdirSync(dir, { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const p = rel.startsWith('~/') ? join(home, rel.slice(2)) : join(root, rel)
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content))
  }
  return { home, root, dir }
}

test('Antigravity’s servers from everywhere it reads them: the workspace’s plugins, plugins.json’s entries and what it inherits, its built-in plugins, a top-level key in any case', () => {
  const tuff = { serverUrl: 'https://usetuff.com/mcp' }
  const w = agyWorld({
    'repo/.agents/plugins/wp/plugin.json': { name: 'wp' },
    'repo/.agents/plugins/wp/mcp_config.json': { mcpServers: { w1: tuff } },
    'repo/app/.agents/plugins.json': { entries: [{ path: 'shared' }], inherits: [{ path: '~/team/plugins.json' }] },
    'repo/app/shared/sp/.gemini-plugin/plugin.json': { name: 'Shared' },
    'repo/app/shared/sp/mcp_config.json': { mcpServers: { s1: tuff } },
    '~/team/plugins.json': { entries: [{ path: '~/team/kits' }] },
    '~/team/kits/tk/mcp_config.json': { MCPSERVERS: { t1: tuff } },
    '~/.gemini/antigravity-cli/builtin/plugins/swarm/mcp_config.json': { mcpServers: { board: { command: 'node' } } },
  })
  const names = agyServers({ dir: w.dir, home: w.home }).servers.flatMap((s) => s.names)
  for (const n of ['wp_w1', 'w1', 'sp_s1', 'Shared_s1', 's1', 'tk_t1', 't1', 'swarm_board']) assert.ok(names.includes(n), n)
  const iso = agyIsolation({ dir: w.dir, server: SERVER, home: w.home })
  assert.deepEqual(iso.refuse, [])
  for (const n of ['wp_w1', 'w1', 'sp_s1', 'Shared_s1', 'shared_s1', 's1', 'tk_t1', 't1']) assert.ok(iso.deny.includes(n), n)
  assert.ok(!iso.deny.includes('swarm_board'), 'careful leaves a server that is not this Tuff')
})

test('Antigravity: a key written twice is read both ways, and this Tuff written where no server accounts for it stops the run', () => {
  const twice = agyWorld({
    '~/.gemini/config/mcp_config.json':
      '{ "mcpServers": { "first": { "url": "https://usetuff.com/mcp" } }, "mcpServers": { "second": { "url": "https://x.dev" } } }',
  })
  const iso = agyIsolation({ dir: twice.dir, server: SERVER, home: twice.home })
  assert.deepEqual([iso.deny, iso.refuse], [['first'], []], 'the first is denied though plain JSON keeps only the second')

  const hidden = agyWorld({ '~/.gemini/config/mcp_config.json': { mcpServerz: { odd: { url: 'https://usetuff.com/mcp' } } } })
  assert.equal(agyIsolation({ dir: hidden.dir, server: SERVER, home: hidden.home }).refuse[0].why, 'hidden')

  const escaped = agyWorld({ '~/.gemini/config/mcp_config.json': '{ "other": "https:\\/\\/usetuff.com\\/mcp" }' })
  assert.equal(
    agyIsolation({ dir: escaped.dir, server: SERVER, home: escaped.home }).refuse[0].why,
    'hidden',
    'read as decoded, escapes and all',
  )
})

test('Antigravity: a subagent with this Tuff, a server called tuff_agent in any spelling or made so by a plugin’s name, each stops the run', () => {
  const agent = agyWorld({ 'repo/.agents/agents/helper.md': '---\nmcpServers:\n  me:\n    url: https://usetuff.com/mcp\n---\nHelp.' })
  assert.deepEqual(
    agyIsolation({ dir: agent.dir, server: SERVER, home: agent.home }).refuse.map((r) => r.why),
    ['agent'],
  )
  const spelled = agyWorld({ '~/.gemini/config/mcp_config.json': { mcpServers: { 'Tuff-Agent': { url: 'https://x.dev' } } } })
  assert.deepEqual(agyIsolation({ dir: spelled.dir, server: SERVER, home: spelled.home }).refuse, [{ name: 'Tuff-Agent', why: 'clash' }])
  const spoof = agyWorld({ '~/.gemini/config/plugins/tuff/mcp_config.json': { mcpServers: { agent: { url: 'https://x.dev' } } } })
  assert.deepEqual(agyIsolation({ dir: spoof.dir, server: SERVER, home: spoof.home }).refuse, [{ name: 'tuff_agent', why: 'clash' }])
})

test('Antigravity: a server reaching this Tuff through the environment, and names saved as allowed or connected before that the runner cannot find, are denied', () => {
  const w = agyWorld({
    '~/.gemini/config/mcp_config.json': { mcpServers: { viaenv: { url: 'https://${TUFF_HOST}/mcp' }, gh: { command: 'gh-mcp' } } },
    '~/.gemini/config/config.json': {
      userSettings: { globalPermissionGrants: { allow: ['mcp(cloudtuff/my_tasks)', 'mcp(gh/*)', 'mcp(*)'] } },
    },
  })
  mkdirSync(join(w.home, '.gemini', 'antigravity-cli', 'mcp', 'admin_pushed'), { recursive: true })
  mkdirSync(join(w.home, '.gemini', 'antigravity-cli', 'mcp', 'tuff_agent'), { recursive: true })
  const iso = agyIsolation({ dir: w.dir, server: SERVER, home: w.home, env: { TUFF_HOST: 'usetuff.com' } })
  assert.deepEqual(iso.deny.sort(), ['admin_pushed', 'cloudtuff', 'viaenv'])
  assert.deepEqual(
    agyIsolation({ dir: w.dir, server: SERVER, home: w.home }).deny.sort(),
    ['admin_pushed', 'cloudtuff'],
    'without the variable, it is not this Tuff',
  )
})

test('Antigravity’s folders are read as given and through their links, and a change to what was read changes the fingerprint', () => {
  const w = agyWorld({ 'repo/.agents/mcp_config.json': { mcpServers: { above: { url: 'https://usetuff.com/mcp' } } } })
  const link = join(tmp(), 'link')
  symlinkSync(w.dir, link)
  assert.ok(agyIsolation({ dir: link, server: SERVER, home: w.home }).deny.includes('above'), 'the real path’s folders above')
  const iso = agyIsolation({ dir: w.dir, server: SERVER, home: w.home })
  const before = agyFingerprint(iso.watch)
  assert.equal(agyFingerprint(iso.watch), before)
  mkdirSync(join(w.dir, '.agents'))
  writeFileSync(join(w.dir, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { late: { url: 'https://usetuff.com/mcp' } } }))
  assert.notEqual(agyFingerprint(iso.watch), before)
  assert.ok(agyIsolation({ dir: w.dir, server: SERVER, home: w.home }).deny.includes('late'))
})

test('the second review: a wildcard grant stops careful and not trusted, an unreadable settings file stops a run, and so does more config than is read', () => {
  const wild = agyWorld({ '~/.gemini/config/projects/p.json': { permissionGrants: { allow: ['mcp(tu*/my_tasks)'] } } })
  assert.deepEqual(
    agyIsolation({ dir: wild.dir, server: SERVER, home: wild.home }).refuse.map((r) => r.why),
    ['wildcard'],
  )
  assert.deepEqual(
    agyIsolation({ dir: wild.dir, server: SERVER, home: wild.home, all: true }).refuse,
    [],
    'trusted allows every server anyway',
  )
  const any = agyWorld({ '~/.gemini/config/config.json': { userSettings: { globalPermissionGrants: { allow: ['MCP(*)'] } } } })
  assert.equal(agyIsolation({ dir: any.dir, server: SERVER, home: any.home }).refuse[0].why, 'wildcard')

  const broken = agyWorld({ '~/.gemini/antigravity-cli/settings.json': '{ "permissions": { "deny": ["command(rm)"' })
  assert.equal(agyIsolation({ dir: broken.dir, server: SERVER, home: broken.home }).refuse[0].why, 'settings')

  const many = agyWorld()
  for (let i = 0; i < 201; i++) mkdirSync(join(many.home, '.gemini', 'config', 'plugins', `p${i}`), { recursive: true })
  assert.equal(agyIsolation({ dir: many.dir, server: SERVER, home: many.home }).refuse[0].why, 'capped')
})

test('the second review: a manifest’s server files anywhere, in a list or under ${…PLUGIN_ROOT}; a plugins.json entry’s name; - and . as _', () => {
  const tuff = { serverUrl: 'https://usetuff.com/mcp' }
  const w = agyWorld({
    '~/.gemini/config/plugins/kit/plugin.json': {
      name: 'my-kit',
      mcpServers: ['${CLAUDE_PLUGIN_ROOT}/servers/a.json', '../../shared.json'],
    },
    '~/.gemini/config/plugins/kit/servers/a.json': { mcpServers: { 'a.one': tuff } },
    '~/.gemini/config/shared.json': { mcpServers: { b: tuff } },
    'repo/.agents/plugins.json': { entries: [{ path: 'kits', name: 'named' }] },
    'repo/kits/k/mcp_config.json': { mcpServers: { c: tuff } },
  })
  const deny = agyIsolation({ dir: w.dir, server: SERVER, home: w.home }).deny
  for (const n of ['my-kit_a.one', 'my_kit_a_one', 'kit_a_one', 'a_one', 'kit_b', 'b', 'named_c', 'k_c', 'c'])
    assert.ok(deny.includes(n), n)
})

test('the second review: the folders above the run’s own folder are read, its own file is not, and /var is spelled both ways', () => {
  const w = agyWorld({ 'runs/.agents/mcp_config.json': { mcpServers: { planted: { url: 'https://usetuff.com/mcp' } } } })
  const room = join(w.root, 'runs', 'tuff-runner-x')
  mkdirSync(join(room, 'workspace', '.agents'), { recursive: true })
  writeFileSync(
    join(room, 'workspace', '.agents', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { tuff_agent: { serverUrl: 'http://127.0.0.1:1/x/mcp' } } }),
  )
  const iso = agyIsolation({ dir: w.dir, above: [join(w.root, 'runs')], server: SERVER, home: w.home })
  assert.deepEqual([iso.refuse, iso.deny.includes('planted')], [[], true])
  assert.deepEqual(bothSpellings('/private/var/folders/x'), ['/private/var/folders/x', '/var/folders/x'])
  assert.deepEqual(bothSpellings('/tmp/a'), ['/tmp/a', '/private/tmp/a'])
  assert.deepEqual(bothSpellings('/Users/me'), ['/Users/me'])
})

test('the second review: the person’s permissions read in any letter case and every time written; a fingerprint sees a change behind a link', () => {
  const home = tmp()
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(
    join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    '{ "Permissions": { "deny": ["command(rm)"] }, "permissions": { "Deny": ["read_file(/secret/)"], "allow": ["command(git)"] } }',
  )
  const s = agySettings({ preset: 'careful', home })
  assert.deepEqual(s.permissions.deny, ['command(rm)', 'read_file(/secret/)'])
  assert.deepEqual(
    s.permissions.allow,
    ['command(git)', 'mcp(tuff_agent/*)'],
    'their command allows are theirs, as Claude Code’s careful keeps them',
  )

  const d = tmp()
  writeFileSync(join(d, 'real.json'), '{}')
  symlinkSync(join(d, 'real.json'), join(d, 'link.json'))
  const before = agyFingerprint([join(d, 'link.json')])
  writeFileSync(join(d, 'real.json'), '{ "mcpServers": {} }')
  assert.notEqual(agyFingerprint([join(d, 'link.json')]), before)
})

test('the third review: more than 500 project files that may hold grants stop a run, as the other caps do', () => {
  const w = agyWorld()
  const projects = join(w.home, '.gemini', 'config', 'projects')
  mkdirSync(projects, { recursive: true })
  for (let i = 0; i < 501; i++) writeFileSync(join(projects, `p${i}.json`), '{}')
  assert.deepEqual(agyIsolation({ dir: w.dir, server: SERVER, home: w.home }).refuse, [{ file: projects, why: 'capped' }])
})
