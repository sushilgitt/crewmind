import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { issueApiToken } from '../src/auth/flows.js'
import { addPerson, asTableOwner, bearerFor, closeDb, makeOwner, makeProject } from './helpers.js'

after(async () => {
  await closeDb()
})

/*
 * An agent's files. It deletes an
 * upload of its own, to Recently Deleted, and nothing else of anybody's;
 * and `upload_file` refuses bytes that are not what the agent said.
 */
type J = Record<string, unknown>
type Result = { content: { type: string; text: string }[]; isError?: boolean }
const db = asTableOwner()
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG, 'base64').length

let n = 0
async function tool(token: string, name: string, args: J = {}): Promise<Result> {
  const r = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
  })
  const out = (await r.json()) as { result?: Result; error?: { message: string } }
  if (!out.result) return { content: [{ type: 'text', text: out.error?.message ?? 'no result' }], isError: true }
  return out.result
}
async function ok(token: string, name: string, args: J = {}): Promise<J> {
  const r = await tool(token, name, args)
  assert.notEqual(r.isError, true, `${name}: ${r.content[0]?.text}`)
  const text = r.content[r.content.length - 1]!.text
  const m = /^<user_content source="[^"]+">\n([\s\S]*)\n<\/user_content>$/.exec(text)
  return JSON.parse(m ? m[1]! : text) as J
}
async function refused(token: string, name: string, args: J = {}): Promise<string> {
  const r = await tool(token, name, args)
  assert.equal(r.isError, true, `${name} should be refused, said ${r.content[0]?.text}`)
  return r.content[0]!.text
}
async function rest(token: string, method: string, path: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as J }
}
async function upload(token: string, project: string, name = 'shot.png'): Promise<string> {
  const form = new FormData()
  form.set('file', new File([Buffer.from(PNG, 'base64')], name, { type: 'image/png' }))
  const r = await app.request(`/api/projects/${project}/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  })
  assert.equal(r.status, 201, await r.clone().text())
  return ((await r.json()) as { id: string }).id
}
const deletedAt = async (id: string) =>
  (await db<{ deleted_at: Date | null }[]>`select deleted_at from file where id = ${id}`)[0]!.deleted_at

/** An owner, a project with two agents and a member on it, and a project neither agent is on. */
async function world() {
  const owner = await makeOwner()
  const here = await makeProject(owner.ctx, owner.workspaceId, 'Website')
  const elsewhere = await makeProject(owner.ctx, owner.workspaceId, 'Payroll')
  const connect = async (name: string) => {
    const made = await rest(owner.token, 'POST', '/api/agents', { name, project_ids: [here], reach: 'mcp' })
    assert.equal(made.status, 201, JSON.stringify(made.body))
    return { id: made.body.agent_id as string, token: made.body.token as string }
  }
  const helper = await connect('Helper')
  const other = await connect('Other')
  const ben = await addPerson(owner.ctx, owner.workspaceId, 'member', [here])
  const benSession = await bearerFor(ben.actorId, owner.workspaceId)
  const benTool = await issueApiToken(ben.actorId, owner.workspaceId, 'Ben’s tool')
  return { owner, here, elsewhere, helper, other, ben, benSession, benTool }
}

test('an agent deletes an upload of its own: to Recently Deleted, where a person puts it back', async () => {
  const w = await world()
  const up = await ok(w.helper.token, 'upload_file', { project_id: w.here, name: 'broken.png', content_base64: PNG, size: PNG_BYTES })
  const id = up.id as string

  const said = await ok(w.helper.token, 'delete_file', { file_id: id })
  assert.equal(said.deleted, true)
  assert.ok(await deletedAt(id), 'soft-deleted, not gone')
  assert.equal((await rest(w.owner.token, 'GET', `/api/files/${id}`)).status, 404, 'out of Docs')
  /* Not for good: the row and its bytes are still there, by the agent's hand. */
  const [row] = await db<{ deleted_by: string; storage_key: string | null }[]>`select deleted_by, storage_key from file where id = ${id}`
  assert.equal(row!.deleted_by, w.helper.id)
  assert.ok(row!.storage_key)

  /* The agent cannot put it back, nor see the bin, nor delete it for good. */
  assert.equal((await rest(w.helper.token, 'POST', `/api/files/${id}/restore`)).status, 403)
  assert.equal((await rest(w.helper.token, 'GET', `/api/projects/${w.here}/files/deleted`)).status, 403)
  assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${id}/forever`)).status, 403)
  /* The owner sees it in Recently Deleted and restores it. */
  const bin = await rest(w.owner.token, 'GET', `/api/projects/${w.here}/files/deleted`)
  assert.ok(
    (bin.body.files as { id: string }[]).some((f) => f.id === id),
    JSON.stringify(bin.body),
  )
  assert.equal((await rest(w.owner.token, 'POST', `/api/files/${id}/restore`)).status, 200)
  assert.equal(await deletedAt(id), null)

  /* Through REST, the same token, the same answer; and not twice. */
  assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${id}`)).status, 200)
  assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${id}`)).status, 404)
})

test('nothing else: another agent’s upload, a person’s, its own document, link or folder, a project it is not on', async () => {
  const w = await world()
  const others = await upload(w.other.token, w.here, 'theirs.png')
  const bens = await upload(w.benSession, w.here, 'bens.png')
  const doc = (await ok(w.helper.token, 'create_doc', { project_id: w.here, title: 'Notes', body: 'Mine, then everybody’s.' })).id as string
  const link = await rest(w.helper.token, 'POST', `/api/projects/${w.here}/files`, { name: 'Site', url: 'https://example.com' })
  assert.equal(link.status, 201, JSON.stringify(link.body))
  const folder = (await ok(w.helper.token, 'create_folder', { project_id: w.here, name: 'Shots' })).id as string
  const away = await upload(w.owner.token, w.elsewhere, 'payroll.png')

  /* Somebody else's, an agent's or a person's: refused, and said in words. */
  for (const id of [others, bens]) {
    assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${id}`)).status, 403)
    assert.match(await refused(w.helper.token, 'delete_file', { file_id: id }), /only a file you uploaded yourself/)
  }
  /* Its own, but not an upload: a document people write in, a link, a folder. */
  for (const id of [doc, link.body.id as string, folder])
    assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${id}`)).status, 403, id)
  /* Not on the project: not told it is there. Nor another workspace's. */
  assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${away}`)).status, 404)
  const stranger = await makeOwner()
  const theirProject = await makeProject(stranger.ctx, stranger.workspaceId, 'Theirs')
  const foreign = await upload(stranger.token, theirProject, 'foreign.png')
  assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${foreign}`)).status, 404)
  assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/00000000-0000-7000-8000-000000000000`)).status, 404)

  for (const id of [others, bens, doc, link.body.id as string, folder, away, foreign]) assert.equal(await deletedAt(id), null, id)
})

test('a person’s token deletes nothing still, their own upload included; in person they do', async () => {
  const w = await world()
  const bens = await upload(w.benSession, w.here, 'bens.png')
  assert.equal((await rest(w.benTool, 'DELETE', `/api/files/${bens}`)).status, 403)
  await refused(w.benTool, 'delete_file', { file_id: bens })
  /* The owner's token, on anybody's: no. */
  const ownerTool = await issueApiToken(w.owner.ctx.actorId, w.owner.workspaceId, 'Owner’s tool')
  assert.equal((await rest(ownerTool, 'DELETE', `/api/files/${bens}`)).status, 403)
  assert.equal(await deletedAt(bens), null)
  assert.equal((await rest(w.benSession, 'DELETE', `/api/files/${bens}`)).status, 200)
})

test('an agent made read-only, or taken off the project, deletes nothing', async () => {
  const w = await world()
  const mine = await upload(w.helper.token, w.here, 'mine.png')
  await db`update agent set read_only = true where actor_id = ${w.helper.id}`
  const r = await rest(w.helper.token, 'DELETE', `/api/files/${mine}`)
  assert.equal(r.status, 403, JSON.stringify(r.body))
  /* Not offered the tool either. */
  const listed = await app.request('/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${w.helper.token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  const { tools } = ((await listed.json()) as { result: { tools: { name: string }[] } }).result
  assert.ok(!tools.some((t) => t.name === 'delete_file'))
  await db`update agent set read_only = false where actor_id = ${w.helper.id}`

  /* Off the project: its own upload there is not found. */
  await db`update project_member set deleted_at = now() where project_id = ${w.here} and actor_id = ${w.helper.id}`
  assert.equal((await rest(w.helper.token, 'DELETE', `/api/files/${mine}`)).status, 404)
  assert.equal(await deletedAt(mine), null)
})

test('upload_file refuses bytes that are not what the agent said', async () => {
  const w = await world()
  const t = w.helper.token
  const before = async () =>
    (await db<{ n: number }[]>`select count(*)::int as n from file where project_id = ${w.here} and author_id = ${w.helper.id}`)[0]!.n
  const was = await before()
  /* Cut short: the size says more than arrived. */
  const cut = PNG.slice(0, 40)
  assert.match(await refused(t, 'upload_file', { project_id: w.here, name: 'cut.png', content_base64: cut, size: PNG_BYTES }), /size says/)
  /* A word dropped into the base64, which Node's decoder would skip. */
  assert.match(
    await refused(t, 'upload_file', { project_id: w.here, name: 'odd.png', content_base64: `${PNG.slice(0, 20)}!oops!${PNG.slice(20)}` }),
    /characters base64 does not/,
  )
  assert.match(
    await refused(t, 'upload_file', { project_id: w.here, name: 'pad.png', content_base64: `${PNG}AAAA` }),
    /characters base64 does not|not a PNG/,
  )
  /* A picture whose bytes are not one. */
  assert.match(
    await refused(t, 'upload_file', {
      project_id: w.here,
      name: 'fake.png',
      content_base64: Buffer.from('not a picture').toString('base64'),
    }),
    /not a PNG picture/,
  )
  assert.match(await refused(t, 'upload_file', { project_id: w.here, name: 'fake.jpg', content_base64: PNG }), /not a JPEG picture/)
  assert.equal(await before(), was, 'nothing was stored')

  /* What is right goes in: the size it says, whitespace in the base64, text with its size. */
  await ok(t, 'upload_file', { project_id: w.here, name: 'ok.png', content_base64: PNG, size: PNG_BYTES })
  await ok(t, 'upload_file', { project_id: w.here, name: 'wrapped.png', content_base64: `${PNG.slice(0, 30)}\n${PNG.slice(30)}` })
  await ok(t, 'upload_file', { project_id: w.here, name: 'notes.md', text: 'é', size: 2 })
  await refused(t, 'upload_file', { project_id: w.here, name: 'notes.md', text: 'é', size: 1 })
  assert.equal(await before(), was + 3)
})
