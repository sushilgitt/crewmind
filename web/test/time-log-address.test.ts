import { test } from 'node:test'
import assert from 'node:assert/strict'

/*
 * The time log's address: a page under the
 * project's settings, its days and its person in the query, This month
 * and everyone saying nothing.
 */
;(globalThis as { location?: unknown }).location = new URL('https://usetuff.test/')
const { format, known, parse } = await import('../src/data/route.js')
const { stretchOf } = await import('../src/data/timeLog.js')

const P = '0190a000-0000-7000-8000-000000000001'
const A = '0190a000-0000-7000-8000-0000000000aa'
known({ workspace: 'acme', projects: [{ id: P, slug: 'site' }] })

test('the time log is a page under the settings, This month saying nothing', () => {
  const r = parse('/acme/site/settings/time')
  assert.deepEqual(r, { view: 'projects', projectId: P, tool: 'settings', timeLog: {} })
  assert.equal(format(r), '/acme/site/settings/time')
  // The settings themselves are still the settings.
  assert.deepEqual(parse('/acme/site/settings'), { view: 'projects', projectId: P, tool: 'settings' })
})

test('a preset, a custom stretch and a person are read and written back', () => {
  const week = parse(`/acme/site/settings/time?range=last-week&who=${A}`)
  assert.deepEqual(week, { view: 'projects', projectId: P, tool: 'settings', timeLog: { range: 'last-week', who: A } })
  assert.equal(format(week), `/acme/site/settings/time?range=last-week&who=${A}`)

  const custom = parse('/acme/site/settings/time?from=2026-11-01&to=2026-11-15')
  assert.deepEqual(custom, { view: 'projects', projectId: P, tool: 'settings', timeLog: { from: '2026-11-01', to: '2026-11-15' } })
  assert.equal(format(custom), '/acme/site/settings/time?from=2026-11-01&to=2026-11-15')
})

test('what is not a stretch is read as nothing said', () => {
  for (const q of [
    'range=forever',
    'from=2026-11-15&to=2026-11-01',
    'from=Tuesday&to=2026-11-01',
    'from=2026-11-01',
    'who=sam',
    'range=this-month',
  ])
    assert.deepEqual(parse(`/acme/site/settings/time?${q}`), { view: 'projects', projectId: P, tool: 'settings', timeLog: {} }, q)
})

test("the presets are the project's weeks and the calendar's months", () => {
  // Saturday 5 December 2026.
  const on = '2026-12-05'
  assert.deepEqual(stretchOf({}, on, 1), { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(stretchOf({ range: 'last-month' }, on, 1), { from: '2026-11-01', to: '2026-11-30' })
  // A week that starts on Monday, and one that starts on Sunday.
  assert.deepEqual(stretchOf({ range: 'this-week' }, on, 1), { from: '2026-11-30', to: '2026-12-06' })
  assert.deepEqual(stretchOf({ range: 'this-week' }, on, 7), { from: '2026-11-29', to: '2026-12-05' })
  assert.deepEqual(stretchOf({ range: 'last-week' }, on, 1), { from: '2026-11-23', to: '2026-11-29' })
  // January's last month is December of the year before.
  assert.deepEqual(stretchOf({ range: 'last-month' }, '2027-01-10', 1), { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(stretchOf({ from: '2026-10-01', to: '2026-10-03' }, on, 1), { from: '2026-10-01', to: '2026-10-03' })
})
