import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { closeDb } from './helpers.js'

/*
 * Plans paid for through Paddle (`src/crewmind/paddle.ts`), against a
 * Paddle made here: the requests CrewMind sends are answered in this file,
 * and nothing leaves the machine.
 */
const KEY = 'pdl_ntfset_a-key-only-this-test-knows'
Object.assign(process.env, {
  BILLING_MODE: 'paddle',
  PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
  PADDLE_CLIENT_TOKEN: 'test_token',
  PADDLE_WEBHOOK_SECRET: KEY,
})
const { env } = await import('../src/env.js')
Object.assign(env, { appUrl: 'https://crewmind.test' })
const { app } = await import('../src/http/routes.js')
const { registerUser } = await import('../src/auth/flows.js')
const { PRICES, changesNow, signed, standing, stopPaying } = await import('../src/crewmind/paddle.js')

const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
const real = globalThis.fetch
const slugs: string[] = []
after(async () => {
  globalThis.fetch = real
  await owner`update workspace set deleted_at = now() where slug = any(${slugs})`
  await owner.end()
  await closeDb()
})

/* ----------------------------------------------------------- the Paddle */

type Sub = Record<string, any>
const DAY = 86400_000
const subs = new Map<string, Sub>()
const customers = new Set<string>()
const asked: { method: string; path: string; body: any }[] = []
let failWith: number | null = null
/* Only the moves that are charged for. */
let declined = false
const prices = ['team', 'company', 'unlimited'].flatMap((plan) =>
  ['month', 'year'].map((period) => ({
    id: `pri_${plan}_${period}`,
    product_id: `pro_${plan}`,
    description: plan,
    name: period,
    unit_price: { amount: '1000', currency_code: 'USD' },
    unit_price_overrides: [{ country_codes: ['GB'], unit_price: { amount: '800', currency_code: 'GBP' } }],
    billing_cycle: { interval: period, frequency: 1 },
    trial_period: { interval: 'day', frequency: 7 },
    custom_data: { crewmind_plan: plan, crewmind_period: period },
  })),
)
let clock = Date.now()
const tick = () => new Date((clock += 1000)).toISOString()
const priceOf = (id: string) => prices.find((p) => p.id === id)!

function sold(meta: Record<string, string>, customer: string, price = 'pri_team_month', status = 'active'): Sub {
  customers.add(customer)
  const s: Sub = {
    id: `sub_${randomUUID()}`,
    status,
    updated_at: tick(),
    canceled_at: null,
    current_billing_period: { starts_at: new Date(Date.now() - DAY).toISOString(), ends_at: new Date(Date.now() + 29 * DAY).toISOString() },
    scheduled_change: null,
    customer_id: customer,
    items: [{ price: priceOf(price) }],
    custom_data: meta,
  }
  subs.set(s.id, s)
  return s
}
/** The period paid for runs out and the next is charged for. */
function renew(s: Sub) {
  const from = s.current_billing_period.ends_at
  s.current_billing_period = { starts_at: from, ends_at: new Date(Date.parse(from) + 30 * DAY).toISOString() }
  s.updated_at = tick()
}

globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = new URL(String(input?.url ?? input))
  if (url.host !== 'sandbox-api.paddle.com') return real(input, init)
  const path = url.pathname
  const method = init.method ?? 'GET'
  const body = init.body ? JSON.parse(init.body) : null
  asked.push({ method, path, body })
  const say = (data: unknown, status = 200) => Response.json({ data }, { status })
  const no = (code: string, status: number) => Response.json({ error: { code } }, { status })
  if (method !== 'GET' && failWith) return no('internal_error', failWith)
  if (path === '/prices') return say(prices)
  if (path === '/customers' && method === 'GET') {
    const id = `ctm_${url.searchParams.get('email')}`
    return say(customers.has(id) ? [{ id }] : [])
  }
  if (path === '/customers') {
    customers.add(`ctm_${body.email}`)
    return say({ id: `ctm_${body.email}` }, 201)
  }
  if (path.endsWith('/portal-sessions')) return say({ urls: { general: { overview: 'https://customer-portal.paddle.com/x' } } }, 201)
  if (path === '/transactions') return say({ checkout: { url: `${body.checkout.url}&_ptxn=txn_x` } }, 201)
  if (path === '/subscriptions') return say([...subs.values()].filter((s) => s.customer_id === url.searchParams.get('customer_id')))
  const s = subs.get(decodeURIComponent(path.split('/')[2]!))
  if (!s) return no('entity_not_found', 404)
  if (path.endsWith('/cancel')) {
    if (s.status === 'canceled') return no('subscription_is_canceled_action_invalid', 400)
    if (body.effective_from === 'immediately') Object.assign(s, { status: 'canceled', canceled_at: tick() })
    else s.scheduled_change = { action: 'cancel' }
    s.updated_at = tick()
  }
  if (method === 'PATCH') {
    /* What Paddle's own docs say it refuses. */
    if (body.items && s.scheduled_change) return no('subscription_locked_pending_changes', 400)
    if (s.status === 'trialing' && 'custom_data' in body) return no('subscription_trialing_items_update_invalid', 400)
    if (s.status === 'trialing' && body.items && body.proration_billing_mode !== 'do_not_bill') return no('proration_in_trial', 400)
    if (declined && body.proration_billing_mode === 'prorated_immediately') return no('subscription_payment_declined', 400)
    if ('scheduled_change' in body) s.scheduled_change = null
    if (body.items) {
      const i = body.items[0]
      const price = i.price_id ? priceOf(i.price_id) : i.price
      if (s.items[0].price.billing_cycle.interval !== price.billing_cycle.interval) assert.notEqual(body.proration_billing_mode, 'prorated_next_billing_period')
      s.items = [{ price }]
    }
    if (body.custom_data) s.custom_data = { ...s.custom_data, ...body.custom_data }
    s.updated_at = tick()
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
  const email = `pays${s}@example.com`
  return {
    token: them.access_token,
    email,
    customer: `ctm_${email}`,
    actor: them.actor_id,
    ws,
    meta: { workspace_id: ws, payer_id: them.actor_id, given: 'no' },
    plan: async () => (await owner<{ plan: string }[]>`select plan from workspace where id = ${ws}`)[0]!.plan,
  }
}

function deliver(type: string, data: unknown, how: { key?: string; at?: number } = {}) {
  const body = JSON.stringify({ event_type: type, data })
  const ts = how.at ?? Math.floor(Date.now() / 1000)
  const h1 = createHmac('sha256', how.key ?? KEY).update(`${ts}:${body}`).digest('hex')
  return app.request('/hooks/paddle', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${h1}` }, body })
}

/* ------------------------------------------------------------- the tests */

test('a first paid plan is a checkout with a trial, and nothing moves until Paddle says it was bought', async () => {
  const me = await somebody()
  asked.length = 0
  const r = await call('/api/billing/plan', me.token, { plan: 'company', period: 'year' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const to = new URL(r.body.checkout)
  assert.equal(to.pathname, '/pricing/pay')
  assert.match(to.searchParams.get('back')!, /^\/pays-[a-z0-9]+\/settings\/plan$/)
  assert.equal(await me.plan(), 'solo')
  const sent = asked.find((a) => a.path === '/transactions')!.body
  assert.deepEqual(sent.items, [{ price_id: 'pri_company_year', quantity: 1 }])
  assert.deepEqual(sent.custom_data, me.meta)
  assert.equal(sent.customer_id, me.customer)

  /* Coming back having bought nothing changes nothing. */
  assert.equal((await call('/api/billing/sync', me.token, {})).body.paid, false)
  assert.equal(await me.plan(), 'solo')

  /* Bought, and found on the way back though no webhook has come. */
  const s = sold(me.meta, me.customer, 'pri_company_year', 'trialing')
  assert.equal((await call('/api/billing/sync', me.token, {})).body.paid, true)
  assert.equal(await me.plan(), 'company')

  /* Left, and bought again: the same price, and no second trial. */
  Object.assign(s, { status: 'canceled', canceled_at: tick(), updated_at: tick() })
  await deliver('subscription.canceled', s)
  assert.equal(await me.plan(), 'solo')
  await call('/api/billing/plan', me.token, { plan: 'team', period: 'month' })
  const again = asked.filter((a) => a.path === '/transactions').at(-1)!.body.items[0]
  assert.equal(again.price.trial_period, null)
  assert.deepEqual(again.price.unit_price_overrides, prices[0]!.unit_price_overrides)
})

test('a webhook moves the plan only when Paddle signed it, lately, and an old one is not gone back to', async () => {
  const me = await somebody()
  const s = sold(me.meta, me.customer)
  assert.equal((await deliver('subscription.created', s, { key: 'another' })).status, 403)
  assert.equal((await deliver('subscription.created', s, { at: Math.floor(Date.now() / 1000) - 600 })).status, 403)
  assert.equal(await me.plan(), 'solo')
  assert.equal((await deliver('subscription.created', s)).status, 200)
  assert.equal(await me.plan(), 'team')

  /* A payment refused once keeps the plan while Paddle tries again. */
  assert.equal((await deliver('subscription.past_due', { ...s, status: 'past_due', updated_at: tick() })).status, 200)
  assert.equal(await me.plan(), 'team')

  assert.equal((await deliver('subscription.canceled', { ...s, status: 'canceled', canceled_at: tick(), updated_at: tick() })).status, 200)
  assert.equal(await me.plan(), 'solo')
  assert.equal((await deliver('subscription.updated', s)).status, 200, 'late, and accepted')
  assert.equal(await me.plan(), 'solo', 'but older than what is known')

  assert.equal((await deliver('transaction.paid', {})).status, 200, 'what is not ours is accepted and left')
  assert.equal((await deliver('subscription.updated', { ...s, custom_data: null })).status, 200)
})

test('dearer is charged now, cheaper and cancelling wait, and both can be taken back', async () => {
  const me = await somebody()
  const s = sold(me.meta, me.customer)
  await deliver('subscription.created', s)
  const last = () => asked.filter((a) => a.method === 'PATCH').at(-1)!.body
  const billing = async () => (await call('/api/billing', me.token)).body.subscription
  const to = (plan: string, period = 'month') => call('/api/billing/plan', me.token, { plan, period })

  assert.equal((await to('company')).body.plan, 'company')
  assert.equal(last().proration_billing_mode, 'prorated_immediately')
  assert.equal(last().on_payment_failure, 'prevent_change')
  assert.equal(last().items[0].price.trial_period, null, 'a change is not another trial')

  assert.equal((await to('team')).body.plan, 'company')
  assert.equal(last().proration_billing_mode, 'do_not_bill')
  assert.equal(await me.plan(), 'company', 'what was paid for stays')
  assert.deepEqual((await billing()).next, { plan: 'team', period: 'month' })

  assert.equal((await to('solo')).body.plan, 'company')
  assert.equal(await me.plan(), 'company')
  assert.equal((await billing()).cancel_at_period_end, true)

  /* Kept: neither the cancellation nor the move down is left waiting. */
  assert.equal((await call('/api/billing/keep', me.token, {})).status, 200)
  assert.equal((await billing()).cancel_at_period_end, false)
  assert.equal((await billing()).next, null)
  assert.equal(s.items[0].price.product_id, 'pro_company', 'and it is what the renewal charges for')

  /* Waiting, then renewed: the cheaper plan begins with the new period. */
  await to('team')
  renew(s)
  await deliver('subscription.updated', s)
  assert.equal(await me.plan(), 'team')
  assert.equal((await billing()).next, null)

  /* Up with a move down waiting: charged from what was paid for. */
  await to('company')
  await to('team')
  const from = asked.length
  await to('unlimited')
  assert.equal(await me.plan(), 'unlimited')
  const patches = asked.slice(from).filter((a) => a.method === 'PATCH').map((a) => [a.body.items[0].price.product_id, a.body.proration_billing_mode])
  assert.deepEqual(patches, [
    ['pro_company', 'do_not_bill'],
    ['pro_unlimited', 'prorated_immediately'],
  ])

  /* A card refused on the way up: the plan is as it was, and so is an ending. */
  await to('solo')
  declined = true
  const no = await to('unlimited', 'year').finally(() => (declined = false))
  assert.equal(no.status, 502)
  assert.equal(no.body.error.code, 'payment_failed')
  assert.equal((await billing()).period, 'month')
  assert.equal((await billing()).cancel_at_period_end, true)
  assert.equal((await to('unlimited', 'year')).status, 200, 'and an ending one can still go up')
  assert.equal((await billing()).period, 'year')

  /* Shorter and cheaper would lose what is left of the year. */
  assert.equal((await to('unlimited', 'month')).body.error.code, 'waits')
  assert.equal((await billing()).period, 'year')
})

test('in a trial any plan is a press that charges nothing', async () => {
  const me = await somebody()
  await deliver('subscription.created', sold(me.meta, me.customer, 'pri_company_month', 'trialing'))
  assert.equal((await call('/api/billing/plan', me.token, { plan: 'team', period: 'year' })).body.plan, 'team')
  const s = (await call('/api/billing', me.token)).body.subscription
  assert.equal(s.status, 'trialing')
  assert.equal(s.period, 'year')
  assert.equal(s.next, null)
})

test('only the payer changes what their card is charged or opens their invoices, and cancelling is any owner’s', async () => {
  const me = await somebody()
  const other = await somebody()
  await deliver('subscription.created', sold({ ...me.meta, payer_id: other.actor }, other.customer))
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
  const s = sold({ ...me.meta, given: 'yes' }, me.customer)
  await deliver('subscription.created', s)
  assert.equal(await me.plan(), 'team')
  await deliver('subscription.canceled', { ...s, status: 'canceled', canceled_at: tick(), updated_at: tick() })
  assert.equal(await me.plan(), 'solo')
})

test('deleting stops the paid plan first, and is refused when it cannot be', async () => {
  const me = await somebody()
  const s = sold(me.meta, me.customer)
  await deliver('subscription.created', s)
  failWith = 500
  const stuck = await stopPaying([s.id], me.actor).finally(() => (failWith = null))
  assert.equal((stuck as any)?.error.code, 'billing')
  assert.equal(s.status, 'active')
  assert.equal(await stopPaying([s.id, `test_${me.ws}`], me.actor), null)
  assert.equal(s.status, 'canceled')
  assert.equal(await stopPaying([s.id], me.actor), null, 'one already ended is no reason to refuse')
})

test('the checkout’s page runs its own script and Paddle’s, and nothing else', async () => {
  const r = await app.request('/pricing/pay?_ptxn=txn_x')
  assert.equal(r.status, 200)
  const html = await r.text()
  const inline = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!
  const csp = r.headers.get('content-security-policy')!
  assert.ok(csp.includes(`'sha256-${createHash('sha256').update(inline).digest('base64')}'`))
  assert.ok(csp.includes("default-src 'none'") && csp.includes("frame-ancestors 'none'"))
  assert.equal(r.headers.get('x-crewmind-written'), '1')
  assert.ok(!html.includes('apikey'), 'the key is never in a page')
  new Function(inline)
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
  assert.equal(signed('', 'ts=1;h1=', ''), false)
  assert.equal(standing({ items: [{ price: { product_id: 'x' } }], custom_data: null } as any), null)
})
