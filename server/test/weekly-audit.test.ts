import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { upload } from '../src/linear.js'
import { addPerson, asTableOwner, bearerFor, closeDb, inWorkspace, makeOwner, makeProject, uuidv7 } from './helpers.js'

/*
 * The weekly audit of 6 December 2026, the core's share,
 * migration 456. The domain's
 * findings are `cloud/weekly-audit.test.ts`. Each database finding is a
 * write `tracker_app` could make by SQL that the application never does:
 * asserted refused here, through the policies and triggers themselves.
 */

after(async () => {
  await closeRealtime()
  await closeDb()
})

type Json = Record<string, any>
async function send(method: string, path: string, token?: string, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await r.text()
  let json: Json = {}
  try {
    json = JSON.parse(text) as Json
  } catch {
    json = {}
  }
  return { status: r.status, body: json, text, headers: r.headers }
}

/** An owner, a project, and Bob on it with `edit.any` — who may change anybody's words there, and runs nothing. */
async function setUp() {
  const boss = await makeOwner()
  const p = await makeProject(boss.ctx, boss.workspaceId, 'Site')
  const bob = await addPerson(boss.ctx, boss.workspaceId, 'member', [p], ['task.create', 'edit.any'])
  const bobT = await bearerFor(bob.actorId, boss.workspaceId)
  const t = await send('POST', `/api/projects/${p}/tasks`, boss.token, { title: 'Ship it' })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  return { boss, p, bob, bobT, task: t.body.id as string }
}
const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Plan' }] }] }

/* ----------------------------------------------------------- finding 7 */

test('a webhook delivery is written only by the server’s own functions, and names a webhook of its own workspace', async () => {
  const a = await makeOwner()
  const b = await makeOwner()
  const member = await addPerson(a.ctx, a.workspaceId, 'member')
  const hook = async (ws: string, by: string) => {
    const id = uuidv7()
    await asTableOwner()`
      insert into webhook (id, workspace_id, url, events, secret_enc, created_by)
      values (${id}, ${ws}, 'https://example.com/hook', '{}', 'x', ${by})`
    return id
  }
  const theirs = await hook(b.workspaceId, b.ctx.actorId)
  const ours = await hook(a.workspaceId, a.ctx.actorId)
  const payload = { agent_id: uuidv7(), object_type: 'task', object_id: uuidv7() }
  const queue = (tx: any, webhook: string): Promise<{ payload: unknown }[]> => tx`
    insert into webhook_delivery (id, workspace_id, webhook_id, event, payload)
    values (${uuidv7()}, ${a.workspaceId}, ${webhook}, 'agent.assigned', ${tx.json(payload)})
    returning payload`
  // The application writes none itself — a member, or the owner, to its own webhook or another's.
  for (const who of [member.actorId, a.ctx.actorId]) {
    for (const webhook of [ours, theirs]) {
      await assert.rejects(
        inWorkspace(who, a.workspaceId, (tx) => queue(tx, webhook)),
        /permission denied for table webhook_delivery/,
      )
    }
  }
  // As the tables' owner, past every grant and policy: the trigger holds for every role.
  await assert.rejects(queue(asTableOwner(), theirs), /a delivery goes to a webhook of its own workspace/)
  const [mine] = await queue(asTableOwner(), ours)
  assert.ok(mine)
  // Nor does the application rewrite a pending one, nor anybody move it onto B's webhook.
  await assert.rejects(
    inWorkspace(
      a.ctx.actorId,
      a.workspaceId,
      (tx) => tx`update webhook_delivery set payload = '{}'::jsonb where workspace_id = ${a.workspaceId}`,
    ),
    /permission denied for table webhook_delivery/,
  )
  await assert.rejects(
    asTableOwner()`update webhook_delivery set webhook_id = ${theirs} where workspace_id = ${a.workspaceId}`,
    /a delivery goes to a webhook of its own workspace/,
  )

  // The test button still queues its delivery, the server's words in it, through the definer.
  const sent = await send('POST', `/api/webhooks/${ours}/test`, a.token)
  assert.equal(sent.status, 202, JSON.stringify(sent.body))
  const [test] = await asTableOwner()<{ event: string; payload: Json }[]>`
    select event, payload from webhook_delivery where id = ${sent.body.delivery_id}`
  assert.equal(test!.event, 'webhook.test')
  assert.deepEqual(test!.payload, { webhook_id: ours, workspace_id: a.workspaceId, sent_by: a.ctx.actorId })
  // And asks again what the endpoint asks: never a member, never another workspace's webhook.
  const asked = (who: string, webhook: string) =>
    inWorkspace(who, a.workspaceId, (tx) => tx<{ id: string | null }[]>`select webhook_test_queue(${webhook}) as id`)
  assert.equal((await asked(member.actorId, ours))[0]!.id, null)
  assert.equal((await asked(a.ctx.actorId, theirs))[0]!.id, null)
})

/* ----------------------------------------------------------- finding 8 */

test('an approval is answered in the database only by whoever may answer it, never by a tool', async () => {
  const { boss, p, bob, task } = await setUp()
  const made = await send('POST', '/api/agents', boss.token, { name: 'Runner', project_ids: [p], reach: 'runner' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const asked = await send('POST', `/api/tasks/${task}/approvals`, made.body.token, { what: 'Push to main', kind: 'git.push' })
  assert.equal(asked.status, 201, JSON.stringify(asked.body))
  const q = asked.body.id as string
  const answer = (who: string, tool = false) =>
    inWorkspace(who, boss.workspaceId, async (tx) => {
      if (tool) await tx`select set_config('app.via_tool', 'on', true)`
      return tx<{ id: string }[]>`update comment set answer = 0, answered_by = ${who}, answered_at = now() where id = ${q} returning id`
    })
  // Bob may change anybody's comment there (`cmt_update`), and runs nothing: refused.
  await assert.rejects(answer(bob.actorId), /an approval is answered by whoever connected the agent or runs the project/)
  // The owner through a tool: refused.
  await assert.rejects(answer(boss.ctx.actorId, true), /an approval is answered by whoever connected the agent or runs the project/)
  const [open] = await asTableOwner()<{ answered_at: Date | null }[]>`select answered_at from comment where id = ${q}`
  assert.equal(open!.answered_at, null)
  // The owner in person is who it was asked of.
  assert.equal((await answer(boss.ctx.actorId)).length, 1)
})

test('a file keeps its author and its workspace, and is inserted marked for agents only by whoever runs the project', async () => {
  const { boss, p, bob } = await setUp()
  const other = await makeOwner()
  const elsewhere = await makeProject(other.ctx, other.workspaceId, 'Theirs')
  const made = await send('POST', `/api/projects/${p}/files`, boss.token, { name: 'Plan', body: doc })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const file = made.body.id as string
  const asBob = (q: (tx: any) => any): Promise<unknown[]> => inWorkspace(bob.actorId, boss.workspaceId, q)

  await assert.rejects(
    asBob((tx) => tx`update file set author_id = ${bob.actorId} where id = ${file}`),
    /a file keeps its author/,
  )
  await assert.rejects(asTableOwner()`update file set workspace_id = ${other.workspaceId} where id = ${file}`, /a file keeps its author/)
  await assert.rejects(asTableOwner()`update file set project_id = ${elsewhere} where id = ${file}`, /a file stays in its workspace/)
  const [still] = await asTableOwner()<{ author_id: string }[]>`select author_id from file where id = ${file}`
  assert.equal(still!.author_id, boss.ctx.actorId)
  // What it says is still anybody's to change who may.
  assert.equal((await asBob((tx) => tx`update file set name = 'Plan, revised' where id = ${file} returning id`)).length, 1)

  // Marked for agents on the way in: never Bob's to say, who runs nothing there.
  const marked = (who: string) =>
    inWorkspace(
      who,
      boss.workspaceId,
      (tx) => tx`
      insert into file (id, workspace_id, project_id, author_id, name, body, for_agents, for_agents_at)
      values (${uuidv7()}, ${boss.workspaceId}, ${p}, ${who}, 'Read me first', ${tx.json(doc)}, true, '-infinity')
      returning id`,
    )
  await assert.rejects(marked(bob.actorId), /Not yours to say what agents read here/)
  assert.equal((await marked(boss.ctx.actorId)).length, 1)
})

test('a spend line is its writer’s: never written as somebody else or as another’s run, and its numbers only its writer’s to change', async () => {
  const { boss, p, bob, bobT, task } = await setUp()
  const line = (who: string, o: { actor?: string; run?: string } = {}) =>
    inWorkspace(
      who,
      boss.workspaceId,
      (tx) => tx`
      insert into task_spend (id, workspace_id, project_id, task_id, actor_id, client, tokens, run_id)
      values (${uuidv7()}, ${boss.workspaceId}, ${p}, ${task}, ${o.actor ?? who}, 'Claude Code', 100, ${o.run ?? null})
      returning id`,
    )
  // As somebody else, or naming a run that is not the writer's: refused.
  await assert.rejects(line(bob.actorId, { actor: boss.ctx.actorId }), /row-level security/)
  await assert.rejects(line(bob.actorId, { run: uuidv7() }), /row-level security/)

  // The owner's own line, through the API.
  const own = await send('POST', `/api/tasks/${task}/spend`, boss.token, { client: 'Claude Code', tokens: 5000 })
  assert.equal(own.status, 201, JSON.stringify(own.body))
  const id = own.body.id as string
  const asBob = (q: (tx: any) => any): Promise<unknown[]> => inWorkspace(bob.actorId, boss.workspaceId, q)
  await assert.rejects(
    asBob((tx) => tx`update task_spend set tokens = 1 where id = ${id}`),
    /only its writer changes what a spend line says/,
  )
  await assert.rejects(
    asBob((tx) => tx`update task_spend set actor_id = ${bob.actorId} where id = ${id}`),
    /keeps whose it is/,
  )
  await assert.rejects(asTableOwner()`update task_spend set run_id = ${uuidv7()}, session = null where id = ${id}`, /keeps whose it is/)
  const [kept] = await asTableOwner()<{ tokens: string }[]>`select tokens::text from task_spend where id = ${id}`
  assert.equal(kept!.tokens, '5000')

  // Bob's own report, and the owner takes it back with `time.any`.
  const his = await send('POST', `/api/tasks/${task}/spend`, bobT, { client: 'Cursor', tokens: 10, session: 's1' })
  assert.equal(his.status, 201, JSON.stringify(his.body))
  // Reported again, it replaces his line.
  assert.equal((await send('POST', `/api/tasks/${task}/spend`, bobT, { client: 'Cursor', tokens: 20, session: 's1' })).body.id, his.body.id)
  assert.equal((await send('DELETE', `/api/spend/${his.body.id}`, boss.token)).status, 200)

  // Taking a line back is the endpoint's rule in the database too: never Bob's for somebody else's line…
  await assert.rejects(
    asBob((tx) => tx`update task_spend set deleted_at = now() where id = ${id}`),
    /only its writer or whoever runs the project takes a spend line back/,
  )
  // …never put back once taken back, not even by the owner…
  await assert.rejects(
    inWorkspace(boss.ctx.actorId, boss.workspaceId, (tx) => tx`update task_spend set deleted_at = null where id = ${his.body.id}`),
    /a spend line taken back stays taken back/,
  )
  // …and his own line, in person, is his to take back.
  const mineToo = await send('POST', `/api/tasks/${task}/spend`, bobT, { client: 'Cursor', tokens: 30, session: 's2' })
  assert.equal(mineToo.status, 201)
  assert.equal((await send('DELETE', `/api/spend/${mineToo.body.id}`, bobT)).status, 200)
  // The owner's take-back of anybody's line passes.
  assert.equal((await send('DELETE', `/api/spend/${id}`, boss.token)).status, 200)
  const [gone] = await asTableOwner()<{ deleted: boolean }[]>`select deleted_at is not null as deleted from task_spend where id = ${id}`
  assert.equal(gone!.deleted, true)

  // An owner whose address is unproved counts as a member, as in `can()`: not Bob's line to take back.
  const third = await send('POST', `/api/tasks/${task}/spend`, bobT, { client: 'Cursor', tokens: 40, session: 's3' })
  assert.equal(third.status, 201)
  await asTableOwner()`update app_user set email_verified_at = null where actor_id = ${boss.ctx.actorId}`
  await assert.rejects(
    inWorkspace(boss.ctx.actorId, boss.workspaceId, (tx) => tx`update task_spend set deleted_at = now() where id = ${third.body.id}`),
    /only its writer or whoever runs the project takes a spend line back/,
  )
  // Given `manage` on the project, the same unproved person runs it there and takes it back.
  const managed = await asTableOwner()`
    update project_member set rights = array_append(rights, 'manage')
    where project_id = ${p} and actor_id = ${boss.ctx.actorId} and deleted_at is null returning id`
  if (!managed.length)
    await asTableOwner()`
      insert into project_member (id, workspace_id, project_id, actor_id, added_by, rights)
      values (${uuidv7()}, ${boss.workspaceId}, ${p}, ${boss.ctx.actorId}, ${boss.ctx.actorId}, array['manage'])`
  assert.equal(
    (
      await inWorkspace(
        boss.ctx.actorId,
        boss.workspaceId,
        (tx) => tx`update task_spend set deleted_at = now() where id = ${third.body.id} returning id`,
      )
    ).length,
    1,
  )
})

/* ---------------------------------------------------------- finding 11 */

test('the digest’s page goes out with its own guard rails', async () => {
  for (const [method, path] of [
    ['GET', '/digest/off'],
    ['GET', '/digest/off?u=00000000-0000-0000-0000-000000000000&t=x'],
    ['POST', '/digest/off'],
  ] as const) {
    const r = await send(method, path)
    assert.equal(r.status, 400, `${method} ${path}`)
    assert.ok(r.text.startsWith('<!doctype html>'))
    const csp = r.headers.get('content-security-policy') ?? ''
    assert.match(csp, /default-src 'none'/, path)
    assert.match(csp, /frame-ancestors 'none'/, path)
    assert.match(csp, /form-action 'self'/, path)
    assert.ok(!/script-src/.test(csp), 'no script at all')
    assert.equal(r.headers.get('x-frame-options'), 'DENY')
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
  }
})

/* ---------------------------------------------------------- finding 12 */

test('a Linear file is asked of uploads.linear.app alone: no other port, no name or password in the address', async () => {
  const real = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    asked.push(String(input instanceof Request ? input.url : input))
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } })
  }) as typeof fetch
  try {
    for (const url of [
      'https://uploads.linear.app:8443/a/b.png',
      'https://user:pass@uploads.linear.app/a/b.png',
      'https://user@uploads.linear.app/a/b.png',
      'http://uploads.linear.app/a/b.png',
      'https://uploads.linear.app.example.com/a/b.png',
    ]) {
      assert.equal(await upload('lin_api_key', url), null, url)
    }
    assert.deepEqual(asked, [], 'the key went nowhere')
    // Its own origin, with the port said as the default, is read.
    const got = await upload('lin_api_key', 'https://uploads.linear.app:443/a/b.png')
    assert.equal(got?.name, 'b.png')
    assert.equal(asked.length, 1)
  } finally {
    globalThis.fetch = real
  }
})
