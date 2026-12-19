import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noteOf } from '../src/data/note.js'

/* `/note` at the start of a comment. */

test('/note first makes a note, and is taken off the words', () => {
  assert.deepEqual(noteOf('/note think about the cache'), { text: 'think about the cache', note: true })
  assert.deepEqual(noteOf('/NOTE  later'), { text: 'later', note: true })
  assert.deepEqual(noteOf('/note'), { text: '', note: true })
  assert.deepEqual(noteOf('/note\nsecond line'), { text: 'second line', note: true })
})

test('anywhere else, or a longer word, it is words', () => {
  assert.deepEqual(noteOf('a /note in the middle'), { text: 'a /note in the middle', note: false })
  assert.deepEqual(noteOf('/notes are kept'), { text: '/notes are kept', note: false })
  assert.deepEqual(noteOf('note this'), { text: 'note this', note: false })
})
