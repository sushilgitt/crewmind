import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { SETTINGS_CHANGED } from '../src/run.js'
import { aRun, alive, fakeTuff, RUN_ID, records, runnerFor, SESSION, slowStub, stub, tmp, until } from './helpers.js'

/*
 * A setting the Mac app changes while a run goes;
 * "A setting changed while a run goes".
 * Either the runner waits for its runs (`drain`), or, when it
 * cannot, it stops them and says why (`shutdown(step)`). Neither leaves a
 * run running on Tuff with no finish.
 */

const RUN_2 = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f'

const LINES = [
  { type: 'system', subtype: 'init', session_id: SESSION, model: 'claude-opus-5-5', tools: [] },
  { type: 'assistant', session_id: SESSION, message: { content: [{ type: 'text', text: 'Done.' }] } },
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: SESSION,
    total_cost_usd: 0.01,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
]

async function start(t, { runs, cliPath }) {
  const tuff = await fakeTuff({ runs })
  const { runner, log } = runnerFor(tuff, { cliPath })
  const ended = runner.start()
  t.after(async () => {
    await runner.shutdown()
    await tuff.close()
  })
  return { tuff, runner, log, ended }
}

test('drained while a run goes: no more work is taken, the run finishes as it would, then one goodbye and exit 0', async (t) => {
  const { tuff, runner, log, ended } = await start(t, {
    runs: [aRun(), aRun({ id: RUN_2 })],
    cliPath: slowStub(tmp(), { ms: 800, lines: LINES }),
  })
  await until(() => runner.runs.size === 1, 5000, 'the run')
  const claims = tuff.of('/api/runner/claim').length
  const at = Date.now()
  runner.drain()
  runner.drain()
  assert.equal(await ended, 0)
  const finishes = tuff.of(/\/finish$/)
  assert.equal(finishes.length, 1, 'one run finished, the one in hand')
  assert.ok(finishes[0].path.includes(RUN_ID))
  assert.equal(finishes[0].body.outcome, 'done', 'finished as it would have been, not stopped')
  assert.equal(tuff.of('/api/runner/claim').length, claims, 'no work claimed after the drain')
  assert.ok(!tuff.calls.some((c) => c.path.includes(RUN_2)), 'the next run was never taken')
  assert.ok(
    tuff.of('/api/runner/hello').some((c) => c.at > at && c.at < finishes[0].at),
    'the hellos went on while it waited, so Stop and messages still reach the run',
  )
  const byes = tuff.of('/api/runner/bye')
  assert.equal(byes.length, 1)
  assert.ok(byes[0].at >= finishes[0].at, 'the goodbye after the finish')
  assert.ok(log.some((l) => l.startsWith('Taking no more work')))
})

test('drained with nothing in hand, it says goodbye and exits at once', async (t) => {
  const { tuff, runner, ended } = await start(t, { runs: [], cliPath: stub(tmp(), 'claude') })
  await until(() => tuff.of('/api/runner/claim').length, 5000, 'a claim')
  const at = Date.now()
  runner.drain()
  assert.equal(await ended, 0)
  assert.ok(Date.now() - at < 1500, `exited in ${Date.now() - at} ms`)
  assert.equal(tuff.of('/api/runner/bye').length, 1)
  assert.equal(tuff.of(/\/finish$/).length, 0)
})

test('stopped because the settings changed: the run finishes as stopped, with a step saying so before the finish', async (t) => {
  const dir = tmp()
  const record = join(dir, 'record.jsonl')
  const { tuff, runner, ended } = await start(t, {
    runs: [aRun()],
    cliPath: stub(dir, 'claude', { lines: [LINES[0]], sleep: true, record }),
  })
  await until(() => records(record).length, 5000, 'the process')
  runner.shutdown(SETTINGS_CHANGED)
  assert.equal(await ended, 0)
  const finish = tuff.of(/\/finish$/)
  assert.equal(finish.length, 1)
  assert.equal(finish[0].body.outcome, 'stopped')
  const said = tuff.of(/\/steps$/).find((c) => c.body.steps.some((s) => s.title === SETTINGS_CHANGED))
  assert.ok(said, 'the step reached Tuff')
  assert.ok(said.at <= finish[0].at, 'before the finish')
  assert.equal(SETTINGS_CHANGED, 'Stopped: the agent settings changed')
  assert.ok(!alive(records(record)[0].pid))
})

test('a plain shutdown says no reason of its own', async (t) => {
  const dir = tmp()
  const record = join(dir, 'record.jsonl')
  const { tuff, runner, ended } = await start(t, {
    runs: [aRun()],
    cliPath: stub(dir, 'claude', { lines: [LINES[0]], sleep: true, record }),
  })
  await until(() => records(record).length, 5000, 'the process')
  runner.shutdown()
  assert.equal(await ended, 0)
  assert.equal(tuff.of(/\/finish$/)[0].body.outcome, 'stopped')
  assert.ok(!tuff.of(/\/steps$/).some((c) => c.body.steps.some((s) => s.title === SETTINGS_CHANGED)))
})
