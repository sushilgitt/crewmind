import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cliOffers, reinstall } from '../src/ui/agentCli.js'

/*
 * A CLI its runner found there and could not start — Antigravity's
 * self-update cut off halfway — is not found, and is said as broken with
 * the fix rather than offered "how to install", which its installer
 * ignores while the copy is there.
 */
test('a CLI that is there and will not start is offered as broken, with where it is', () => {
  const offers = cliOffers({
    cli: 'claude',
    heard: true,
    clis: [
      { name: 'claude', version: '2.1.332', outdated: false },
      { name: 'agy', version: null, outdated: true, broken: true, path: '/Users/yuri/.local/bin/agy' },
    ],
  })
  const agy = offers.find((o) => o.id === 'agy')!
  assert.deepEqual([agy.found, agy.broken, agy.path, agy.disabled], [false, true, '/Users/yuri/.local/bin/agy', true])
  const codex = offers.find((o) => o.id === 'codex')!
  assert.deepEqual([codex.found, codex.broken, codex.path], [false, false, null])
  assert.deepEqual([offers.find((o) => o.id === 'claude')!.found, offers.find((o) => o.id === 'claude')!.broken], [true, false])
})

test('the fix moves the copy aside and installs again; a path with a space is quoted', () => {
  assert.equal(
    reinstall('agy', '/Users/yuri/.local/bin/agy'),
    'mv /Users/yuri/.local/bin/agy /Users/yuri/.local/bin/agy.broken && curl -fsSL https://antigravity.google/cli/install.sh | bash',
  )
  /* Not said where it is (a reader who does not manage the agent): where its installer puts it. */
  assert.equal(
    reinstall('agy'),
    'mv ~/.local/bin/agy ~/.local/bin/agy.broken && curl -fsSL https://antigravity.google/cli/install.sh | bash',
  )
  assert.equal(
    reinstall('claude', "/Users/a b/it's/claude"),
    `mv '/Users/a b/it'\\''s/claude' '/Users/a b/it'\\''s/claude.broken' && npm install -g @anthropic-ai/claude-code`,
  )
  assert.equal(reinstall('codex'), 'npm install -g @openai/codex')
})
