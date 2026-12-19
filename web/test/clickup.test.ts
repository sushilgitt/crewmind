import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clickupToken, groupsOf, type ClickUpList } from '../src/data/clickup.js'
import { SOURCES } from '../src/ui/import/sources.js'

/* What the ClickUp panel lets be pressed, and how it lays out the lists. */

test('a ClickUp token is one by its shape before it is sent', () => {
  assert.ok(clickupToken('pk_4242_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'))
  assert.ok(clickupToken('  pk_4242_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 '))
  assert.ok(!clickupToken('lin_api_0123456789abcdef'))
  assert.ok(!clickupToken('pk_4242_short'))
  assert.ok(!clickupToken('pk_x_ABCDEFGHIJKLMNOPQRSTUVWXYZ'))
  assert.ok(!clickupToken('pk_4242_ABCDEFGHIJKLMNOP QRSTUVWXYZ'))
})

test('lists are grouped under their folder or space, the workspace named only when there are several', () => {
  const l = (id: string, workspace: string, space: string, folder: string | null): ClickUpList => ({
    id,
    key: '',
    name: `List ${id}`,
    issues: 1,
    workspace,
    space,
    folder,
  })
  assert.deepEqual(
    groupsOf([l('1', 'Acme', 'Eng', 'Web'), l('2', 'Acme', 'Eng', 'Web'), l('3', 'Acme', 'Eng', null)]).map((g) => [
      g.title,
      g.lists.map((x) => x.id),
    ]),
    [
      ['Eng › Web', ['1', '2']],
      ['Eng', ['3']],
    ],
  )
  assert.deepEqual(
    groupsOf([l('1', 'Acme', 'Eng', null), l('2', 'Side', 'Eng', null)]).map((g) => g.title),
    ['Acme › Eng', 'Side › Eng'],
  )
})

test('the pill offers ClickUp after Plane', () => {
  const keys = SOURCES.map((s) => s.key)
  assert.equal(keys.indexOf('clickup'), keys.indexOf('plane') + 1)
})
