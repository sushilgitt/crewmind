import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Hono } from 'hono'
import { z } from 'zod'
import { withActorEverywhere, withoutActor, type Tx } from '../db.js'
import type { Refusal } from '../editionShape.js'

/*
 * Paddle, which sells CrewMind's paid plans.
 *
 * Paddle is the merchant: its checkout, opened on our own `/pricing/pay`,
 * takes the card; it collects the tax and charges each renewal. What it
 * says about a subscription is the only thing that moves a workspace onto
 * or off a paid plan, and it is applied one way, `hear`, whether it came in
 * a signed webhook or was read from its API. `billing_apply` (migration
 * 110) ignores a state older than the one kept, so hearing the same thing
 * twice changes nothing.
 *
 * On where `BILLING_MODE=paddle`. The key says which Paddle it is for: one
 * that begins `pdl_sdbx_` is the sandbox's, where no money moves.
 */

export type Paid = 'team' | 'company' | 'unlimited'
export type Period = 'month' | 'year'
export type Bought = { plan: Paid; period: Period }

/** What each plan costs, in US cents: the prices of `web/src/crewmind/plans.ts`, held to them by a test. */
export const PRICES: Record<Paid, Record<Period, number>> = {
  team: { month: 10_00, year: 100_00 },
  company: { month: 40_00, year: 400_00 },
  unlimited: { month: 120_00, year: 1200_00 },
}

export const paddleKey = () => (process.env.PADDLE_API_KEY ?? '').trim()
export const paddleIsSandbox = () => paddleKey().startsWith('pdl_sdbx_')
const clientToken = () => (process.env.PADDLE_CLIENT_TOKEN ?? '').trim()
/** Whether there is enough to sell with: the key, and the token the checkout page opens with. */
export const paddleReady = () => !!paddleKey() && !!clientToken()
const base = () => (paddleIsSandbox() ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com')

/** Paddle answered no, or not at all (`status` 0). */
export class PaddleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Paddle answered ${status || 'nothing'}: ${code}`)
  }
}

export async function paddle<T>(method: string, path: string, shape: z.ZodType<T>, body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${base()}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${paddleKey()}`,
        'paddle-version': '1',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      /* A change that is charged for at once is answered after the card is. */
      signal: AbortSignal.timeout(45_000),
    })
  } catch (e) {
    throw new PaddleError(0, e instanceof Error ? e.name : 'unreachable')
  }
  const said: unknown = await r.json().catch(() => null)
  if (!r.ok) {
    /* The kind of refusal and which fields, never what was sent. */
    const e = (said as { error?: { code?: string; errors?: { field?: string; message?: string }[] } } | null)?.error
    const fields = Array.isArray(e?.errors) ? e.errors.map((d) => `${d.field ?? ''} ${d.message ?? ''}`).join('; ') : ''
    throw new PaddleError(r.status, [e?.code ?? 'error', fields].filter(Boolean).join(': '))
  }
  const read = z.object({ data: shape }).safeParse(said)
  if (!read.success) throw new PaddleError(r.status, `an answer of another shape: ${read.error.issues[0]?.path.join('.') ?? ''}`)
  return read.data.data
}

/* -------------------------------------------------------------- prices */

const Custom = z.record(z.string(), z.unknown()).nullable()
const Money = z.object({ amount: z.string(), currency_code: z.string() })
export const Price = z.object({
  id: z.string(),
  product_id: z.string(),
  description: z.string(),
  name: z.string().nullable(),
  unit_price: Money,
  unit_price_overrides: z.array(z.object({ country_codes: z.array(z.string()), unit_price: Money })),
  billing_cycle: z.object({ interval: z.string(), frequency: z.number() }).nullable(),
  custom_data: Custom,
})
export type Price = z.infer<typeof Price>

/** Which plan and period a price is, by what `paddleSetup.ts` wrote on it. */
export function planOfPrice(p: { custom_data?: Record<string, unknown> | null | undefined }): Bought | null {
  const plan = z.enum(['team', 'company', 'unlimited']).safeParse(p.custom_data?.crewmind_plan)
  const period = z.enum(['month', 'year']).safeParse(p.custom_data?.crewmind_period)
  return plan.success && period.success ? { plan: plan.data, period: period.data } : null
}

export const prices = () => paddle('GET', '/prices?status=active&type=standard&per_page=200', z.array(Price))

let kept: { at: number; from: string; list: Price[] } | null = null
async function priceFor({ plan, period }: Bought): Promise<Price> {
  const from = paddleKey()
  if (!kept || kept.from !== from || Date.now() - kept.at > 10 * 60_000) kept = { at: Date.now(), from, list: await prices() }
  const found = kept.list.find((p) => {
    const is = planOfPrice(p)
    return is?.plan === plan && is.period === period
  })
  if (!found) {
    kept = null
    throw new PaddleError(404, `no price for ${plan} by the ${period}: run crewmind/paddleSetup`)
  }
  return found
}

/**
 * One plan, as a line to be sold. The price itself carries the free trial;
 * without one, the same price is written out with no trial in it, so that
 * somebody who has had theirs is not given another by leaving and coming
 * back, or by changing plan.
 */
async function lineFor(what: Bought, trial: boolean): Promise<Record<string, unknown>> {
  const p = await priceFor(what)
  if (trial) return { price_id: p.id, quantity: 1 }
  return {
    quantity: 1,
    price: {
      product_id: p.product_id,
      description: p.description,
      name: p.name,
      billing_cycle: p.billing_cycle,
      trial_period: null,
      unit_price: p.unit_price,
      unit_price_overrides: p.unit_price_overrides,
      quantity: { minimum: 1, maximum: 1 },
      custom_data: p.custom_data,
    },
  }
}

/* ------------------------------------------------------- subscriptions */

export const Subscription = z.object({
  id: z.string(),
  status: z.string(),
  updated_at: z.string(),
  canceled_at: z.string().nullable(),
  current_billing_period: z.object({ starts_at: z.string(), ends_at: z.string() }).nullable(),
  scheduled_change: z.object({ action: z.string() }).nullable(),
  customer_id: z.string(),
  items: z.array(z.object({ price: z.object({ product_id: z.string(), custom_data: Custom.optional() }) })).min(1),
  custom_data: Custom,
})
export type Subscription = z.infer<typeof Subscription>

const LIVE = new Set(['active', 'trialing', 'past_due'])

/** Whether a subscription's id is Paddle's, not one `billing.ts` made with no charge behind it. */
export const isPaddles = (id: string) => !id.startsWith('test_')

export const isEnding = (s: Subscription) => s.scheduled_change?.action === 'cancel'
export const endOf = (s: Subscription) => s.current_billing_period?.ends_at ?? null

/**
 * What a subscription gives now, and what waits for its renewal.
 *
 * Paddle has no change that waits: a cheaper plan is put on the
 * subscription at once, uncharged, and is what the renewal charges for.
 * What was paid for is written beside it (`hold_*`) with the moment it runs
 * out, and is what the workspace is on until a period begins after that.
 */
export function standing(s: Subscription): { is: Bought; next: Bought | null } | null {
  const sold = planOfPrice(s.items[0]!.price)
  if (!sold) return null
  const d = s.custom_data
  const held = planOfPrice({ custom_data: { crewmind_plan: d?.hold_plan, crewmind_period: d?.hold_period } })
  const until = typeof d?.hold_until === 'string' ? Date.parse(d.hold_until) : Number.NaN
  const began = s.current_billing_period ? Date.parse(s.current_billing_period.starts_at) : Number.NaN
  return held && began < until ? { is: held, next: sold } : { is: sold, next: null }
}

/**
 * What Paddle said about a subscription, applied to its workspace. Null for
 * one that is not a workspace's plan.
 */
export async function hear(s: Subscription): Promise<string | null> {
  const ws = z.uuid().safeParse(s.custom_data?.workspace_id)
  const is = standing(s)?.is
  if (!ws.success || !is) return null
  const payer = z.uuid().safeParse(s.custom_data?.payer_id)
  const live = LIVE.has(s.status)
  return withoutActor(async (tx) => {
    const say = (id: string, status: string, end: string | null, cancel: boolean, ended: string | null, modified: string) => tx<
      { plan: string | null }[]
    >`
      select billing_apply(${id}, ${ws.data}::uuid, ${s.customer_id}, ${s.items[0]!.price.product_id}, ${is.plan}, ${is.period}, ${status},
        ${end}::timestamptz, ${cancel}, ${ended}::timestamptz, ${modified}::timestamptz) as plan`
    /* A plan given with no charge ends where one is paid for, or it would
       be there to go back to once the paid one is cancelled. */
    if (live && s.custom_data?.given === 'yes') {
      const now = new Date().toISOString()
      await say(`test_${ws.data}`, 'canceled', null, false, now, now)
    }
    const [r] = await say(s.id, s.status, endOf(s), isEnding(s), s.canceled_at, s.updated_at)
    if (payer.success) await tx`select billing_payer(${s.id}, ${payer.data}::uuid)`
    return r?.plan ?? null
  })
}

const at = (id: string) => `/subscriptions/${encodeURIComponent(id)}`

/** A subscription as Paddle has it now, applied on the way past. */
export async function read(id: string): Promise<Subscription> {
  const s = await paddle('GET', at(id), Subscription)
  await hear(s)
  return s
}

async function change(id: string, body: Record<string, unknown>): Promise<Subscription> {
  const s = await paddle('PATCH', at(id), Subscription, body)
  await hear(s)
  return s
}

/* ------------------------------------------------------------- the payer */

const Customer = z.object({ id: z.string() })

/** Paddle's record of somebody, by the address they confirmed here. */
async function customerOf(email: string): Promise<string | null> {
  const [c] = await paddle('GET', `/customers?status=active&email=${encodeURIComponent(email)}`, z.array(Customer))
  return c?.id ?? null
}

async function customerFor(payer: { email: string; name: string | null }): Promise<string> {
  const had = await customerOf(payer.email)
  if (had) return had
  return (await paddle('POST', '/customers', Customer, { email: payer.email, ...(payer.name ? { name: payer.name } : {}) })).id
}

const allOf = (customerId: string) =>
  paddle('GET', `/subscriptions?per_page=200&customer_id=${encodeURIComponent(customerId)}`, z.array(Subscription))

async function liveFor(customerId: string, workspaceId: string): Promise<Subscription[]> {
  const theirs = (await allOf(customerId)).filter((s) => s.custom_data?.workspace_id === workspaceId)
  for (const s of theirs) await hear(s)
  return theirs.filter((s) => LIVE.has(s.status))
}

/** What this person pays for the workspace at Paddle, applied: what a webhook that has not come yet would say. */
export async function sync(workspaceId: string, email: string | null): Promise<Subscription[]> {
  const customer = email ? await customerOf(email) : null
  return customer ? liveFor(customer, workspaceId) : []
}

/** Where the owner pays: our own page, which opens Paddle's checkout for one plan, for this workspace. */
export async function checkout(ask: {
  workspaceId: string
  payer: { id: string; email: string; name: string | null }
  plan: Paid
  period: Period
  given: boolean
  /** Our own address, and the path on it to come back to. */
  origin: string
  back: string
}): Promise<string> {
  const customer_id = await customerFor(ask.payer)
  /* One free trial a person, however many workspaces they pay for. */
  const first = (await allOf(customer_id)).length === 0
  const t = await paddle('POST', '/transactions', z.object({ checkout: z.object({ url: z.url() }) }), {
    items: [await lineFor(ask, first)],
    customer_id,
    /* Copied by Paddle onto the subscription, which is how it says whose it is. */
    custom_data: { workspace_id: ask.workspaceId, payer_id: ask.payer.id, given: ask.given ? 'yes' : 'no' },
    checkout: { url: `${ask.origin}${PAY}?back=${encodeURIComponent(ask.back)}` },
  })
  return t.checkout.url
}

const RANK: Record<string, number> = { team: 1, company: 2, unlimited: 3 }

/** Whether a change takes effect now, with the difference charged, or when the paid period ends. */
export const changesNow = (from: { plan: string; period: string }, to: Bought): boolean => {
  const up = RANK[to.plan]! - (RANK[from.plan] ?? 0)
  return up > 0 || (up === 0 && from.period === 'month' && to.period === 'year')
}

/** A move that can only happen once what was paid for has run out: Paddle starts a new period the moment its length changes. */
export const WAITS = 'waits_for_the_end'

const NO_HOLD = { hold_plan: null, hold_period: null, hold_until: null }

/** The plan put on a subscription with nothing charged, and what was paid for kept beside it until the renewal, if anything was. */
const put = async (s: Subscription, what: Bought, paidFor: Bought | null) =>
  change(s.id, {
    items: [await lineFor(what, false)],
    proration_billing_mode: 'do_not_bill',
    custom_data: {
      ...s.custom_data,
      ...(paidFor ? { hold_plan: paidFor.plan, hold_period: paidFor.period, hold_until: endOf(s) } : NO_HOLD),
    },
  })

/** Onto another paid plan. A dearer one is charged for at once, and stays as it was if that fails; a cheaper one waits for the renewal. */
export async function move(id: string, to: Bought): Promise<Subscription> {
  let s = await read(id)
  const now = standing(s)
  if (!now) throw new PaddleError(409, 'not a plan of ours')
  const trying = s.status === 'trialing'
  const up = changesNow(now.is, to)
  if (!trying && !up && now.is.period !== to.period) throw new PaddleError(409, WAITS)

  const ending = isEnding(s)
  /* Paddle changes nothing about one that is ending, so it is kept first. */
  if (ending) s = await change(id, { scheduled_change: null })
  try {
    /* Nothing has been paid in a trial, so any plan is a press; and Paddle
       takes nothing but the plan in one. */
    if (trying) return await change(id, { items: [await lineFor(to, true)], proration_billing_mode: 'do_not_bill' })
    if (!up) return await put(s, to, now.is)
    /* The difference is counted from what is on the subscription: what was
       paid for goes back on it before the dearer plan does. */
    if (now.next) s = await put(s, now.is, null)
    try {
      return await change(id, {
        items: [await lineFor(to, false)],
        proration_billing_mode: 'prorated_immediately',
        on_payment_failure: 'prevent_change',
      })
    } catch (e) {
      if (now.next) await put(s, now.next, now.is)
      throw e
    }
  } catch (e) {
    if (ending) await cancel(id)
    throw e
  }
}

/** No more renewals: the plan stays until what was paid for runs out. */
export async function cancel(id: string): Promise<Subscription> {
  const s = await paddle('POST', `${at(id)}/cancel`, Subscription, { effective_from: 'next_billing_period' })
  await hear(s)
  return s
}

/** The owner thinking better of a cancellation, or of a move down that is waiting. */
export async function keep(id: string): Promise<Subscription> {
  let s = await read(id)
  if (s.scheduled_change) s = await change(id, { scheduled_change: null })
  const now = standing(s)
  if (now?.next) s = await put(s, now.is, null)
  return s
}

/** Paddle's own page for the payer's card, invoices and receipts. */
export async function portal(customerId: string): Promise<string> {
  const s = await paddle(
    'POST',
    `/customers/${encodeURIComponent(customerId)}/portal-sessions`,
    z.object({ urls: z.object({ general: z.object({ overview: z.url() }) }) }),
    {},
  )
  return s.urls.general.overview
}

const NOT_STOPPED: Refusal = {
  error: { code: 'billing', message: 'The paid plan couldn’t be stopped, so nothing was deleted. Try again, or write to us.' },
}

/** Paid plans ended now, before the workspace or account they are for is deleted: `Edition.cancelSubscriptions`. */
export async function stopPaying(ids: string[], actorId: string): Promise<Refusal | null> {
  for (const id of ids.filter(isPaddles)) {
    try {
      await paddle('POST', `${at(id)}/cancel`, z.unknown(), { effective_from: 'immediately' })
    } catch (e) {
      /* Refused for one that has already ended is as good as done; asked, not assumed. */
      const ended = await paddle('GET', at(id), Subscription).then(
        (s) => s.status === 'canceled',
        () => false,
      )
      if (!ended) {
        console.error(`[billing] A paid plan was not stopped before a deletion (${id}):`, e instanceof Error ? e.message : e)
        return NOT_STOPPED
      }
    }
    await withActorEverywhere(actorId, (tx: Tx) => tx`select billing_revoked(${[id]}::text[])`)
  }
  return null
}

/* ------------------------------------------------------------ webhooks */

/** Whether a delivery is Paddle's: `ts=…;h1=…`, signed with our secret, in the last five minutes. */
export function signed(secret: string, header: string, body: string, now = Date.now()): boolean {
  const parts = header.split(';').map((p) => p.trim().split('='))
  const ts = parts.find(([k]) => k === 'ts')?.[1] ?? ''
  if (!secret || !/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300) return false
  const ours = createHmac('sha256', secret).update(`${ts}:${body}`).digest()
  return parts
    .filter(([k]) => k === 'h1')
    .map(([, v]) => Buffer.from(v ?? '', 'hex'))
    .some((g) => g.length === ours.length && timingSafeEqual(g, ours))
}

/** Two checkouts open at once can both be paid. Nothing here gives money back, so whoever runs the server is told. */
async function sayIfTwice(s: Subscription): Promise<void> {
  const ws = s.custom_data?.workspace_id
  if (typeof ws !== 'string') return
  const live = await liveFor(s.customer_id, ws).catch(() => [])
  if (live.length > 1) {
    console.error(`[billing] A workspace is paid for twice: cancel and refund one of ${live.map((x) => x.id).join(', ')} at Paddle.`)
  }
}

/* ------------------------------------------------------------- the page */

/** Under an address no workspace can have. Paddle's default payment link too. */
export const PAY = '/pricing/pay'

/*
 * The page Paddle's checkout opens on. Its own, and not the app's: the
 * script it runs is Paddle's, which no page that holds a workspace lets in.
 * `_ptxn` in the address says what is being paid for and is read by that
 * script; `back` is only ever a plan screen of ours.
 */
const payScript = () => `
var m = /^\\/[a-z0-9-]+\\/settings\\/plan$/.exec(new URLSearchParams(location.search).get('back') || '')
var back = m ? m[0] : '/'
var link = document.getElementById('back')
link.href = back
var say = function (t) { document.getElementById('say').textContent = t }
if (!new URLSearchParams(location.search).get('_ptxn')) say('There is nothing to pay for here.')
else if (!window.Paddle) say('The checkout could not be loaded. Turn off any content blocker for this page and reload it.')
else {
  ${paddleIsSandbox() ? "Paddle.Environment.set('sandbox')" : ''}
  Paddle.Initialize({
    token: ${JSON.stringify(clientToken()).replace(/</g, '\\u003c')},
    checkout: { settings: { displayMode: 'overlay', variant: 'one-page', allowLogout: false, successUrl: location.origin + back + '?paid=1' } },
    eventCallback: function (e) {
      if (e.name === 'checkout.closed') say('The checkout was closed. Nothing more will be charged from this page.')
      if (e.name === 'checkout.error') say('The checkout could not be opened. Go back and try again.')
    }
  })
}
`

const payPage = (script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Checkout · CrewMind</title>
<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;box-sizing:border-box;text-align:center;font:16px/1.5 system-ui,sans-serif;color:#1c1c1e;background:#f7f7f8}a{color:inherit}@media(prefers-color-scheme:dark){body{color:#f2f2f3;background:#161618}}</style>
</head><body><p id="say" role="status">Opening the secure checkout…</p><a id="back" href="/">Back to CrewMind</a>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script>${script}</script></body></html>`

const PADDLES = 'https://*.paddle.com'

/** The checkout's page, and `POST /hooks/paddle`, where Paddle says what became of a subscription. */
export function mountPaddle(app: Hono<any>): void {
  app.get(PAY, (c) => {
    if (!paddleReady()) return c.json({ error: { code: 'not_found' } }, 404)
    const script = payScript()
    const hash = createHash('sha256').update(script).digest('base64')
    c.header(
      'content-security-policy',
      [
        "default-src 'none'",
        `script-src 'sha256-${hash}' ${PADDLES}`,
        `style-src 'unsafe-inline' ${PADDLES}`,
        `img-src 'self' data: ${PADDLES}`,
        `font-src ${PADDLES}`,
        `connect-src ${PADDLES}`,
        `frame-src ${PADDLES}`,
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    )
    c.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://buy.paddle.com")')
    c.header('x-content-type-options', 'nosniff')
    c.header('x-frame-options', 'DENY')
    c.header('referrer-policy', 'strict-origin-when-cross-origin')
    c.header('x-robots-tag', 'noindex')
    c.header('cache-control', 'no-store')
    /* Not the app's page: the service worker keeps no copy to open offline (`web/public/sw.js`). */
    c.header('x-crewmind-written', '1')
    if (process.env.NODE_ENV === 'production') c.header('strict-transport-security', 'max-age=31536000; includeSubDomains')
    return c.html(payPage(script))
  })

  app.post('/hooks/paddle', async (c) => {
    const secret = (process.env.PADDLE_WEBHOOK_SECRET ?? '').trim()
    if (!secret) return c.json({ error: { code: 'not_found' } }, 404)
    const body = await c.req.text()
    if (!signed(secret, c.req.header('paddle-signature') ?? '', body)) return c.json({ error: { code: 'forbidden' } }, 403)
    let said: unknown
    try {
      said = JSON.parse(body)
    } catch {
      return c.json({ error: { code: 'invalid' } }, 400)
    }
    const event = z.object({ event_type: z.string(), data: z.unknown() }).safeParse(said)
    if (!event.success) return c.json({ error: { code: 'invalid' } }, 400)
    /* Everything about a plan is a subscription's; the rest is Paddle's to keep. */
    if (event.data.event_type.startsWith('subscription.')) {
      const s = Subscription.safeParse(event.data.data)
      if (!s.success) {
        console.error(`[billing] ${event.data.event_type} from Paddle was of another shape:`, s.error.issues[0]?.path.join('.'))
        return c.json({ error: { code: 'invalid' } }, 400)
      }
      await hear(s.data)
      /* Not waited for: Paddle wants its answer within five seconds. */
      if (event.data.event_type === 'subscription.created') void sayIfTwice(s.data)
    }
    return c.json({ ok: true })
  })
}
