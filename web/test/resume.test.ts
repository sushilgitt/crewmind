import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resumeOf } from '../src/data/clis.js'

/*
 * A finished run's session, copied as each CLI's own command to
 * open it again — and the id alone where a CLI has none.
 */
const ID = '0B7F0B5E-2A4C-4D1E-9A51-7A1C2D3E4F50'
const id = ID.toLowerCase()

test('each CLI that can open a session again gets its own command', () => {
  assert.deepEqual(resumeOf('claude', ID), { text: `claude --resume ${id}`, command: true })
  assert.deepEqual(resumeOf('codex', id), { text: `codex resume ${id}`, command: true })
  assert.deepEqual(resumeOf('agy', id), { text: `agy --conversation ${id}`, command: true })
  assert.deepEqual(resumeOf('grok', id), { text: `grok --resume ${id}`, command: true })
})

test('a CLI with no documented command, or none named, copies the id alone', () => {
  assert.deepEqual(resumeOf('cursor', id), { text: id, command: false })
  assert.deepEqual(resumeOf(null, id), { text: id, command: false })
})

test('nothing without a session, and nothing built from one that is not a UUID', () => {
  assert.equal(resumeOf('claude', null), null)
  assert.equal(resumeOf('claude', ''), null)
  assert.equal(resumeOf('claude', 'sess-1'), null)
  assert.equal(resumeOf('claude', `${id}; rm -rf ~`), null)
  assert.equal(resumeOf('claude', `${id}\n`), null)
})
