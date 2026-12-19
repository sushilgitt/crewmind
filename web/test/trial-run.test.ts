import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Run, quietRun } from '../src/data/runs.js'
import { SCHEDULE } from '../src/words/schedule.js'

/* A trial run. */

const trial = {
  id: 'run-1',
  agent_id: 'a',
  state: 'done',
  started_at: '2026-12-07T09:00:00.000Z',
  finished_at: '2026-12-07T09:02:00.000Z',
  scheduled_for: null,
  trial: true,
  answer: 'Step 1: read it.',
} as unknown as Run

test('a trial is never folded into the quiet scheduled runs: what it would do is the point of it', () => {
  assert.equal(quietRun(trial, [], null), false)
})

test('a trial is said as one, in each language', () => {
  assert.equal(SCHEDULE.tryRunBy('Yuri'), 'Try run by Yuri')
  assert.equal(SCHEDULE.tryRun, 'Try run')
  assert.equal(SCHEDULE.wouldDo, 'What it would do')
})
