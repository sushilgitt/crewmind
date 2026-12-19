import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bareOf, inTongue, siteTongue } from '../src/data/words.js'

/* Brazilian Portuguese. */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')

/** Where the product's words are written: the web, its service worker, the server and the shared schema. */
const PLACES = ['web/src', 'web/public/sw.js', 'server/src', 'shared-schema/src']

function files(path: string): string[] {
  const at = join(ROOT, path)
  if (statSync(at).isFile()) return [at]
  return readdirSync(at, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(path, e.name)) : /\.(ts|tsx|js|mjs)$/.test(e.name) ? [join(at, e.name)] : [],
  )
}

/*
 * The translators' finish line. Every Portuguese word starts as `todoPt(<the
 * English>)`, which reads the English, so nothing breaks while it is being
 * written — and this fails while one is left anywhere, naming each file and
 * how many it still holds, so no page goes live half in one language. The
 * three places that define `todoPt` are not words.
 */
test('every Portuguese word is written: no todoPt is left', () => {
  const left: string[] = []
  let total = 0
  for (const file of PLACES.flatMap(files)) {
    const text = readFileSync(file, 'utf8').replace(/^export function todoPt<T>\(en: T\): T \{$|^function todoPt<T>\(en: T\): T \{$/gm, '')
    const n = text.match(/\btodoPt\(/g)?.length ?? 0
    if (!n) continue
    total += n
    left.push(`${relative(ROOT, file)}: ${n}`)
  }
  assert.equal(total, 0, `${total} Portuguese words still to write, by file:\n${left.join('\n')}`)
})

test('a public page has a Portuguese spelling, and keeps it in its links', () => {
  assert.equal(inTongue('/compare/notion', 'pt'), '/pt/compare/notion')
  assert.equal(inTongue('/', 'pt'), '/pt')
  assert.equal(inTongue('/pt/help/chat', 'fr'), '/fr/help/chat')
  assert.equal(inTongue('/fr/help/chat', 'pt'), '/pt/help/chat')
  assert.equal(inTongue('/pt/help/chat', 'en'), '/help/chat')
  assert.equal(bareOf('/pt'), '/')
  assert.equal(bareOf('/pt/privacy'), '/privacy')
  /* A word that only starts like it is not the prefix. */
  assert.equal(bareOf('/ptolemy'), '/ptolemy')
  assert.equal(siteTongue('/pt', false), 'pt')
  assert.equal(siteTongue('/pt/', false), 'pt')
  assert.equal(siteTongue('/pt', true), null, 'the app, for somebody signed in')
  assert.equal(siteTongue('/pt/terms', true), 'pt')
  assert.equal(siteTongue('/terms', false), 'en')
  assert.equal(siteTongue('/fr/terms', false), 'fr')
})
