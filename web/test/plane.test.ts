import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planeKey, workspaceOf } from '../src/data/plane.js'
import { SOURCES } from '../src/ui/import/sources.js'

/* What the Plane panel lets be pressed. */

test('a Plane workspace is its slug, typed or pasted from Plane Cloud, and never another address', () => {
  assert.equal(workspaceOf('acme'), 'acme')
  assert.equal(workspaceOf('  Acme-Co '), 'acme-co')
  assert.equal(workspaceOf('https://app.plane.so/acme/projects/1/issues'), 'acme')
  // A Plane of one's own is a later release: its address is not a workspace.
  assert.equal(workspaceOf('https://plane.acme.com/acme'), null)
  assert.equal(workspaceOf('http://app.plane.so/acme'), null)
  assert.equal(workspaceOf('../admin'), null)
  assert.equal(workspaceOf(''), null)
  assert.equal(workspaceOf('a'.repeat(49)), null)
})

test('a Plane key is one by its shape before it is sent', () => {
  assert.ok(planeKey('plane_api_0123456789abcdef0123456789abcdef'))
  assert.ok(!planeKey('lin_api_0123456789abcdef'))
  assert.ok(!planeKey('plane_api_short'))
  assert.ok(!planeKey('plane_api_has spaces in it 0123'))
})

test('the pill offers Plane after Asana', () => {
  const keys = SOURCES.map((s) => s.key)
  assert.equal(keys.indexOf('plane'), keys.indexOf('asana') + 1)
})
