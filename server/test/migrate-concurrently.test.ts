import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres from 'postgres'
import { migrate, onItsOwn } from '../src/db/migrate.js'

/*
 * A migration that builds an index `concurrently` runs outside any
 * transaction block, which Postgres demands — migration 392.
 * On a database of its own, with files of its own.
 */

const shared = process.env.DATABASE_URL!
const admin = postgres(shared, { max: 1, onnotice: () => {} })
const DB = `tracker_concurrently_${randomUUID().replace(/-/g, '').slice(0, 12)}`
const url = (() => {
  const u = new URL(shared)
  u.pathname = `/${DB}`
  return u.href
})()
const files = mkdtempSync(join(tmpdir(), 'tuff-concurrently-'))
const db = postgres(url, { max: 1, onnotice: () => {} })
after(async () => {
  await db.end()
  await admin.unsafe(`drop database if exists ${DB} with (force)`)
  await admin.end()
  rmSync(files, { recursive: true, force: true })
})
await admin.unsafe(`create database ${DB}`)

const quietly = async <T>(f: () => Promise<T>): Promise<T> => {
  const log = console.log
  console.log = () => {}
  try {
    return await f()
  } finally {
    console.log = log
  }
}

test('only a file that builds or drops an index concurrently runs on its own, read from the code and not its comments', () => {
  assert.equal(onItsOwn('create index concurrently if not exists a_i on a (id);'), true)
  assert.equal(onItsOwn('/* not `concurrently` */ create index a_i on a (id);'), false)
  assert.equal(onItsOwn("alter type mood add value 'busy';"), false)
})

test('an index built concurrently is applied, recorded and valid, alone and in a run that would be one transaction', async () => {
  writeFileSync(join(files, '001_table.sql'), 'create table t (id int, marked boolean not null default false);')
  writeFileSync(
    join(files, '002_index.sql'),
    '/* Its one statement. */\ncreate index concurrently if not exists t_marked on t (id) where marked;',
  )
  assert.deepEqual(await quietly(() => migrate(url, undefined, { dir: files })), ['001_table.sql', '002_index.sql'])

  writeFileSync(join(files, '003_more.sql'), 'create table u (id int);')
  writeFileSync(join(files, '004_index.sql'), 'create index concurrently if not exists u_id on u (id);')
  assert.deepEqual(await quietly(() => migrate(url, undefined, { dir: files, whole: true })), ['003_more.sql', '004_index.sql'])

  const valid = await db<{ name: string; valid: boolean }[]>`
    select c.relname as name, i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid
    where c.relname in ('t_marked', 'u_id') order by 1`
  assert.deepEqual(
    [...valid],
    [
      { name: 't_marked', valid: true },
      { name: 'u_id', valid: true },
    ],
  )
  const names = (await db<{ name: string }[]>`select name from schema_migration order by name`).map((r) => r.name)
  assert.deepEqual(names, ['001_table.sql', '002_index.sql', '003_more.sql', '004_index.sql'])
})
