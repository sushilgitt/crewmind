import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asLine } from '../src/data/runs.js'

test('a step title keeps the underscores of a name, and loses the marks of emphasis', () => {
  assert.equal(asLine('mcp__plugin_tuff_tuff__read_task'), 'mcp__plugin_tuff_tuff__read_task')
  assert.equal(asLine('read snake_case_name'), 'read snake_case_name')
  assert.equal(asLine('this is __bold__ text'), 'this is bold text')
  assert.equal(asLine('**Done**: the `file` is [here](https://x)'), 'Done: the file is here')
  assert.equal(asLine('_quiet_ words'), 'quiet words')
})
