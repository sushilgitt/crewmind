import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'
import { listPublicPages } from '../src/crewmind/publicPages.js'

/* The app's page as `main.ts` answers it: from `notFound`, saying noindex. */
const app = new Hono()
app.use('*', listPublicPages)
app.notFound((c) => {
  c.header('x-robots-tag', 'noindex')
  return c.html('<!doctype html>')
})

test('the public pages may be listed', async () => {
  for (const path of ['/pricing', '/terms', '/privacy', '/refunds', '/terms/']) {
    const r = await app.request(path)
    assert.equal(r.status, 200, path)
    assert.equal(r.headers.get('x-robots-tag'), null, path)
  }
})

test('the app’s own screens still say noindex', async () => {
  for (const path of ['/signin', '/studio/website/tasks/41', '/studio/pricing', '/pricing/x', '/termsx']) {
    assert.equal((await app.request(path)).headers.get('x-robots-tag'), 'noindex', path)
  }
})
