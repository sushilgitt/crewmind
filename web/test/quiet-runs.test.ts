import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Run, foldQuiet, quietRun } from '../src/data/runs.js'

/* Quiet scheduled runs fold into one line. */

const AGENT = '01a1bb72-47cf-72bc-beaf-b2329d478a6e'
const hour = (h: number) => `2026-12-07T${String(h).padStart(2, '0')}:00:00.000Z`
const run = (h: number, extra: Partial<Run> = {}): Run =>
  ({
    id: `run-${h}`,
    agent_id: AGENT,
    agent_name: 'Watcher',
    object_type: 'task',
    object_id: 't',
    project_id: 'p',
    reason: 'assigned',
    scheduled_for: hour(h),
    run_now: false,
    state: 'done',
    queued_at: hour(h),
    started_at: hour(h),
    finished_at: `2026-12-07T${String(h).padStart(2, '0')}:05:00.000Z`,
    ...extra,
  }) as Run

test('ten quiet runs in a row are one line; a failed one between breaks it and stands alone', () => {
  const runs = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((h) => run(h))
  const folded = foldQuiet(runs, (r) => quietRun(r, [], null))
  assert.equal(folded.length, 1)
  assert.ok('quiet' in folded[0]! && folded[0].quiet.length === 10)

  const broken = [...runs.slice(0, 4), run(6, { id: 'bad', state: 'failed' }), ...runs.slice(4)]
  const parts = foldQuiet(broken, (r) => quietRun(r, [], null))
  assert.deepEqual(
    parts.map((f) => ('quiet' in f ? f.quiet.length : f.run.id)),
    [4, 'bad', 6],
  )
})

test('only a scheduled run that finished and said nothing is quiet', () => {
  assert.equal(quietRun(run(1), [], null), true)
  // Something said on the task by the agent while it ran, or a minute after.
  assert.equal(quietRun(run(1), [{ by: AGENT, at: Date.parse('2026-12-07T01:03:00Z') }], null), false)
  assert.equal(quietRun(run(1), [{ by: AGENT, at: Date.parse('2026-12-07T01:05:30Z') }], null), false)
  // Somebody else's comment, or the agent's at another time, is not the run's.
  assert.equal(quietRun(run(1), [{ by: 'someone', at: Date.parse('2026-12-07T01:03:00Z') }], null), true)
  assert.equal(quietRun(run(1), [{ by: AGENT, at: Date.parse('2026-12-07T03:00:00Z') }], null), true)
  // Never failed, stopped, skipped, paused, going, Run now, a terminal's, or a wake that was not the clock's.
  for (const extra of [
    { state: 'failed' },
    { state: 'failed', error_code: 'missed' },
    { state: 'stopped' },
    { state: 'running', finished_at: null },
    { paused: { by_name: 'Yuri', at: hour(1) } },
    { run_now: true },
    { via: 'hooks' },
    { scheduled_for: null },
  ] as Partial<Run>[])
    assert.equal(quietRun(run(1, extra), [], null), false, JSON.stringify(extra))
  // Before the comments the screen has, it cannot tell, and does not fold.
  assert.equal(quietRun(run(1), [], Date.parse('2026-12-07T02:00:00Z')), false)
  assert.equal(quietRun(run(3), [], Date.parse('2026-12-07T02:00:00Z')), true)
})

test('one quiet run alone is a line of its own', () => {
  const folded = foldQuiet([run(2, { state: 'failed' }), run(1)], (r) => quietRun(r, [], null))
  assert.deepEqual(
    folded.map((f) => ('run' in f ? f.run.id : 'quiet')),
    ['run-2', 'run-1'],
  )
})
