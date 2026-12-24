import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { closeDb } from './helpers.js'

/*
 * Plans paid for through Polar (`src/crewmind/polar.ts`), against a Polar
 * made here: the requests CrewMind sends are answered in this file, and
 * nothing leaves the machine.
 */
const KEY = Buffer.from('a-key-only-this-test-knows').toString('base64')
Object.assign(process.env, {
  BILLING_MODE: 'polar',
  POLAR_ACCESS_TOKEN: 'polar_oat_test',
  POLAR_SERVER: 'sandbox',
  POLAR_WEBHOOK_SECRET: `whsec_${KEY}`,
})
const { app } = await import('../src/http/routes.js')
const { registerUser } = await import('../src/auth/flows.js')
const { PRICES, changesNow, signed, stopPaying } = await import('../src/crewmind/polar.js')

const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
const real = globalThis.fetch
const slugs: string[] = []
after(async () => {
  globalThis.fetch = real
  await owner`update workspace set deleted_at = now() where slug = any(${slugs})`
  await owner.end()
  await closeDb()
})

/* ------------------------------------------------------------ the Polar */

type Sub = Record<string, any>
const subs = new Map<string, Sub>()
const asked: { method: string; path: string; body: any }[] = []
let failWith: number | null = null
const plans = ['team', 'company', 'unlimited'].flatMap((plan) =>
  ['month', 'year'].map((period) => ({
    id: `prod_${plan}_${period}`,
    name: plan,
    is_archived: false,
    metadata: { crewmind_plan: plan, crewmind_period: period },
  })),
)
let clock = Date.now()
const tick = () => new Date((clock += 1000)).toISOString()

function sold(meta: Record<string, string>, product = 'prod_team_month'): Sub {
  const s: Sub = {
    id: randomUUID(),
    status: 'active',
    created_at: tick(),
    modified_at: null,
    current_period_end: new Date(Date.now() + 30 * 86400_000).toISOString(),
    cancel_at_period_end: false,
    ended_at: null,
    customer_id: randomUUID(),
    product_id: product,
    product: plans.find((p) => p.id === product),
    metadata: meta,
    pending_update: null,
  }
  subs.set(s.id, s)
  return s
}

globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = new URL(String(input?.url ?? input))
  if (url.host !== 'sandbox-api.polar.sh') return real(input, init)
  const path = url.pathname.replace('/v1', '')
  const method = init.method ?? 'GET'
  const body = init.body ? JSON.parse(init.body) : null
  asked.push({ method, path, body })
  const say = (b: unknown, status = 200) => Response.json(b, { status })
  if (method !== 'GET' && failWith) return say({ error: 'PaymentFailed' }, failWith)
  if (path === '/products/') return say({ items: plans })
  if (path === '/checkouts/') return say({ url: 'https://sandbox.polar.sh/checkout/x' }, 201)
  if (path === '/customer-sessions/') return say({ customer_portal_url: 'https://sandbox.polar.sh/portal' }, 201)
  if (path === '/subscriptions/') {
    const ws = url.searchParams.get('metadata[workspace_id]')
    return say({ items: [...subs.values()].filter((s) => s.metadata.workspace_id === ws) })
  }
  const s = subs.get(path.split('/')[2]!)
  if (!s) return say({ error: 'ResourceNotFound' }, 404)
  if (method === 'DELETE') Object.assign(s, { status: 'canceled', ended_at: tick(), modified_at: clock && new Date(clock).toISOString() })
  if (method === 'PATCH') {
    assert.ok(!(s.cancel_at_period_end && body.product_id), 'Polar refuses a product change on one that is ending')
    if ('cancel_at_period_end' in body) s.cancel_at_period_end = body.cancel_at_period_end
    if (body.pending_update === null) s.pending_update = null
    if (body.product_id && body.proration_behavior === 'next_period') s.pending_update = { product_id: body.product_id }
    else if (body.product_id) {
      Object.assign(s, { product_id: body.product_id, product: plans.find((p) => p.id === body.product_id), pending_update: null })
    }
    s.modified_at = tick()
  }
  return say(s)
}) as typeof fetch

/* ----------------------------------------------------------- the asking */

async function call(path: string, token: string, body?: unknown) {
  const r = await app.request(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}

async function somebody() {
  const s = randomUUID().slice(0, 8)
  slugs.push(`pays-${s}`)
  const them = await registerUser({
    email: `pays${s}@example.com`,
    password: 'correct-horse-battery-staple',
    name: 'Pays',
    workspace_name: `Pays ${s}`,
    workspace_slug: `pays-${s}`,
  })
  const ws = them.workspace_id!
  return {
    token: them.access_token,
    actor: them.actor_id,
    ws,
    meta: { workspace_id: ws, payer_id: them.actor_id, given: 'no' },
    plan: async () => (await owner<{ plan: string }[]>`select plan from workspace where id = ${ws}`)[0]!.plan,
  }
}

function deliver(type: string, data: unknown, how: { key?: string; at?: number } = {}) {
  const body = JSON.stringify({ type, data })
  const id = randomUUID()
  const at = String(how.at ?? Math.floor(Date.now() / 1000))
  const mac = createHmac('sha256', Buffer.from(how.key ?? KEY, 'base64'))
    .update(`${id}.${at}.${body}`)
    .digest('base64')
  return app.request('/hooks/polar', {
    method: 'POST',
    headers: { 'webhook-id': id, 'webhook-timestamp': at, 'webhook-signature': `v1,${mac}`, 'content-type': 'application/json' },
    body,
  })
}

/* ------------------------------------------------------------- the tests */

test('a first paid plan is a checkout, and nothing moves until Polar says it was paid', async () => {
  const me = await somebody()
  asked.length = 0
  const r = await call('/api/billing/plan', me.token, { plan: 'company', period: 'year' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.checkout, 'https://sandbox.polar.sh/checkout/x')
  assert.equal(await me.plan(), 'solo')
  const sent = asked.find((a) => a.path === '/checkouts/')!.body
  assert.deepEqual(sent.products, ['prod_company_year'])
  assert.deepEqual(sent.metadata, me.meta)
  assert.equal(sent.external_customer_id, me.actor)
  assert.equal('customer_ip_address' in sent, false, 'an address that is not one is not sent')

  /* Coming back having paid nothing changes nothing. */
  assert.equal((await call('/api/billing/sync', me.token, {})).body.paid, false)
  assert.equal(await me.plan(), 'solo')

  /* Paid, and found on the way back though no webhook has come. */
  sold(me.meta, 'prod_company_year')
  assert.equal((await call('/api/billing/sync', me.token, {})).body.paid, true)
  assert.equal(await me.plan(), 'company')
})

test('a webhook moves the plan only when Polar signed it, lately, and an old one is not gone back to', async () => {
  const me = await somebody()
  const s = sold(me.meta)
  assert.equal((await deliver('subscription.created', s, { key: Buffer.from('another').toString('base64') })).status, 403)
  assert.equal((await deliver('subscription.created', s, { at: Math.floor(Date.now() / 1000) - 600 })).status, 403)
  assert.equal(await me.plan(), 'solo')
  assert.equal((await deliver('subscription.created', s)).status, 202)
  assert.equal(await me.plan(), 'team')

  /* A payment refused once keeps the plan while Polar tries again. */
  assert.equal((await deliver('subscription.updated', { ...s, status: 'past_due', modified_at: tick() })).status, 202)
  assert.equal(await me.plan(), 'team')

  const over = { ...s, status: 'canceled', ended_at: tick(), modified_at: tick() }
  assert.equal((await deliver('subscription.revoked', over)).status, 202)
  assert.equal(await me.plan(), 'solo')
  assert.equal((await deliver('subscription.updated', s)).status, 202, 'late, and accepted')
  assert.equal(await me.plan(), 'solo', 'but older than what is known')

  assert.equal((await deliver('order.paid', {})).status, 202, 'what is not ours is accepted and left')
  assert.equal((await deliver('subscription.updated', { ...s, metadata: {} })).status, 202)
})

test('dearer is charged now, cheaper and cancelling wait, and both can be taken back', async () => {
  const me = await somebody()
  const s = sold(me.meta)
  await deliver('subscription.created', s)
  const last = () => asked.filter((a) => a.method === 'PATCH').at(-1)!.body

  assert.equal((await call('/api/billing/plan', me.token, { plan: 'company', period: 'month' })).body.plan, 'company')
  assert.deepEqual(last(), { product_id: 'prod_company_month', proration_behavior: 'invoice' })

  assert.equal((await call('/api/billing/plan', me.token, { plan: 'team', period: 'month' })).body.plan, 'company')
  assert.deepEqual(last(), { product_id: 'prod_team_month', proration_behavior: 'next_period' })
  assert.deepEqual((await call('/api/billing', me.token)).body.subscription.next, { plan: 'team', period: 'month' })

  assert.equal((await call('/api/billing/plan', me.token, { plan: 'solo' })).body.plan, 'company')
  assert.equal(await me.plan(), 'company', 'what was paid for stays')
  assert.equal((await call('/api/billing', me.token)).body.subscription.cancel_at_period_end, true)

  /* Kept: neither the cancellation nor the move down is left waiting. */
  assert.equal((await call('/api/billing/keep', me.token, {})).status, 200)
  const kept = (await call('/api/billing', me.token)).body.subscription
  assert.equal(kept.cancel_at_period_end, false)
  assert.equal(kept.next, null)

  /* A card refused on the way up: the plan is as it was, and so is an ending. */
  await call('/api/billing/plan', me.token, { plan: 'solo' })
  await call('/api/billing/plan', me.token, { plan: 'unlimited', period: 'month' })
  assert.equal(await me.plan(), 'unlimited', 'and an ending one can still go up')
  failWith = 402
  const no = await call('/api/billing/plan', me.token, { plan: 'unlimited', period: 'year' }).finally(() => (failWith = null))
  assert.equal(no.status, 502)
  assert.equal(no.body.error.code, 'payment_failed')
  assert.equal((await call('/api/billing', me.token)).body.subscription.period, 'month')
})

test('only the payer changes what their card is charged or opens their invoices, and cancelling is any owner’s', async () => {
  const me = await somebody()
  const other = await somebody()
  await deliver('subscription.created', sold({ ...me.meta, payer_id: other.actor }))
  assert.equal((await call('/api/billing', me.token)).body.subscription.manage, false)
  assert.equal((await call('/api/billing/plan', me.token, { plan: 'company', period: 'month' })).body.error.code, 'not_payer')
  assert.equal((await call('/api/billing/portal', me.token, {})).status, 403)
  assert.equal((await call('/api/billing/plan', me.token, { plan: 'solo' })).status, 200)
  assert.equal((await call('/api/billing/keep', me.token, {})).status, 403)
})

test('a plan that was given ends where one is paid for', async () => {
  const me = await somebody()
  const now = new Date().toISOString()
  await owner`select billing_apply(${`test_${me.ws}`}, ${me.ws}::uuid, 'test', 'test', 'company', 'month', 'active', null, false, null, ${now}::timestamptz)`
  assert.equal(await me.plan(), 'company')
  const s = sold({ ...me.meta, given: 'yes' })
  await deliver('subscription.created', s)
  assert.equal(await me.plan(), 'team')
  await deliver('subscription.revoked', { ...s, status: 'canceled', ended_at: tick(), modified_at: tick() })
  assert.equal(await me.plan(), 'solo')
})

test('deleting stops the paid plan first, and is refused when it cannot be', async () => {
  const me = await somebody()
  const s = sold(me.meta)
  await deliver('subscription.created', s)
  failWith = 500
  const stuck = await stopPaying([s.id], me.actor).finally(() => (failWith = null))
  assert.equal((stuck as any)?.error.code, 'billing')
  assert.equal(s.ended_at, null)
  assert.equal(await stopPaying([s.id, `test_${me.ws}`], me.actor), null)
  assert.notEqual(s.ended_at, null)
  assert.equal(await stopPaying([s.id], me.actor), null, 'one already ended is no reason to refuse')
})

test('the prices charged are the prices shown', () => {
  const shown = readFileSync(new URL('../../web/src/crewmind/plans.ts', import.meta.url), 'utf8')
  for (const [plan, p] of Object.entries(PRICES)) {
    const at = shown.slice(shown.indexOf(`key: '${plan}'`))
    assert.equal(Number(/month: (\d+)/.exec(at)![1]) * 100, p.month, plan)
    assert.equal(Number(/year: (\d+)/.exec(at)![1]) * 100, p.year, plan)
  }
  assert.equal(changesNow({ plan: 'team', period: 'month' }, { plan: 'team', period: 'year' }), true)
  assert.equal(changesNow({ plan: 'team', period: 'year' }, { plan: 'team', period: 'month' }), false)
  assert.equal(signed('', { id: 'a', at: '1', signature: '' }, ''), false)
})
