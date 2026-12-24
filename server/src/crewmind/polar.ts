import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Hono } from 'hono'
import { z } from 'zod'
import { withActorEverywhere, withoutActor, type Tx } from '../db.js'
import type { Refusal } from '../editionShape.js'

/*
 * Polar, which sells CrewMind's paid plans.
 *
 * Polar is the merchant: it shows the checkout, holds the card, collects
 * the tax and charges each renewal. What it says about a subscription is
 * the only thing that moves a workspace onto or off a paid plan, and it is
 * applied one way, `hear`, whether it came in a signed webhook or was read
 * from its API. `billing_apply` (migration 110) ignores a state older than
 * the one kept, so hearing the same thing twice changes nothing.
 *
 * On where `BILLING_MODE=polar`. `POLAR_SERVER` says which Polar: the
 * sandbox, where no money moves, unless it is `production`. A token works
 * in one and not in the other.
 */

const VERSION = '2026-10'

export type Paid = 'team' | 'company' | 'unlimited'
export type Period = 'month' | 'year'

/** What each plan costs, in US cents: the prices of `web/src/crewmind/plans.ts`, held to them by a test. */
export const PRICES: Record<Paid, Record<Period, number>> = {
  team: { month: 25_00, year: 250_00 },
  company: { month: 99_00, year: 990_00 },
  unlimited: { month: 249_00, year: 2490_00 },
}

export const polarToken = () => (process.env.POLAR_ACCESS_TOKEN ?? '').trim()
export const polarIsSandbox = () => (process.env.POLAR_SERVER ?? '').trim().toLowerCase() !== 'production'
const base = () => (polarIsSandbox() ? 'https://sandbox-api.polar.sh' : 'https://api.polar.sh')

/** Polar answered no, or not at all (`status` 0). */
export class PolarError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Polar answered ${status || 'nothing'}: ${code}`)
  }
}

export async function polar<T>(method: string, path: string, shape: z.ZodType<T>, body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${base()}/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${polarToken()}`,
        'polar-version': VERSION,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (e) {
    throw new PolarError(0, e instanceof Error ? e.name : 'unreachable')
  }
  const said: unknown = await r.json().catch(() => null)
  if (!r.ok) {
    /* The kind of refusal and which fields, never what was sent. */
    const e = said as { error?: string; detail?: unknown } | null
    const fields = Array.isArray(e?.detail)
      ? e.detail.map((d: { loc?: unknown[]; msg?: string }) => `${(d.loc ?? []).join('.')} ${d.msg ?? ''}`).join('; ')
      : ''
    throw new PolarError(r.status, [e?.error ?? 'error', fields].filter(Boolean).join(': '))
  }
  const read = shape.safeParse(said)
  if (!read.success) throw new PolarError(r.status, `an answer of another shape: ${read.error.issues[0]?.path.join('.') ?? ''}`)
  return read.data
}

/* ------------------------------------------------------------ products */

const Meta = z.record(z.string(), z.unknown())
export const Product = z.object({ id: z.string(), name: z.string(), is_archived: z.boolean(), metadata: Meta })
export type Product = z.infer<typeof Product>
const listOf = <T>(item: z.ZodType<T>) => z.object({ items: z.array(item) })

/** Which plan and period a product is, by what `polarSetup.ts` wrote on it. */
export function planOfProduct(p: { metadata: Record<string, unknown> }): { plan: Paid; period: Period } | null {
  const plan = z.enum(['team', 'company', 'unlimited']).safeParse(p.metadata.crewmind_plan)
  const period = z.enum(['month', 'year']).safeParse(p.metadata.crewmind_period)
  return plan.success && period.success ? { plan: plan.data, period: period.data } : null
}

export const products = async (): Promise<Product[]> =>
  (await polar('GET', '/products/?limit=100&is_archived=false', listOf(Product))).items

let kept: { at: number; from: string; list: Product[] } | null = null
async function catalogue(): Promise<Product[]> {
  const from = `${base()} ${polarToken()}`
  if (!kept || kept.from !== from || Date.now() - kept.at > 10 * 60_000) kept = { at: Date.now(), from, list: await products() }
  return kept.list
}

async function productFor(plan: Paid, period: Period): Promise<string> {
  const found = (await catalogue()).find((p) => {
    const is = planOfProduct(p)
    return is?.plan === plan && is.period === period
  })
  if (!found) {
    kept = null
    throw new PolarError(404, `no product for ${plan} by the ${period}: run crewmind/polarSetup`)
  }
  return found.id
}

/* ------------------------------------------------------- subscriptions */

export const Subscription = z.object({
  id: z.string(),
  status: z.string(),
  created_at: z.string(),
  modified_at: z.string().nullable(),
  current_period_end: z.string().nullable(),
  cancel_at_period_end: z.boolean(),
  ended_at: z.string().nullable(),
  customer_id: z.string(),
  product_id: z.string(),
  product: z.object({ metadata: Meta }),
  metadata: Meta,
  pending_update: z.object({ product_id: z.string().nullable() }).nullish(),
})
export type Subscription = z.infer<typeof Subscription>

const LIVE = new Set(['active', 'trialing', 'past_due'])

/** Whether a subscription's id is Polar's, not one `billing.ts` made with no charge behind it. */
export const isPolars = (id: string) => !id.startsWith('test_')

/**
 * What Polar said about a subscription, applied to its workspace. Null for
 * one that is not a workspace's plan.
 */
export async function hear(s: Subscription): Promise<string | null> {
  const ws = z.uuid().safeParse(s.metadata.workspace_id)
  const is = planOfProduct(s.product)
  if (!ws.success || !is) return null
  const payer = z.uuid().safeParse(s.metadata.payer_id)
  const live = LIVE.has(s.status)
  return withoutActor(async (tx) => {
    const say = (id: string, status: string, end: string | null, cancel: boolean, ended: string | null, modified: string) => tx<
      { plan: string | null }[]
    >`
      select billing_apply(${id}, ${ws.data}::uuid, ${s.customer_id}, ${s.product_id}, ${is.plan}, ${is.period}, ${status},
        ${end}::timestamptz, ${cancel}, ${ended}::timestamptz, ${modified}::timestamptz) as plan`
    /* A plan given with no charge ends where one is paid for, or it would
       be there to go back to once the paid one is cancelled. */
    if (live && s.metadata.given === 'yes') {
      const now = new Date().toISOString()
      await say(`test_${ws.data}`, 'canceled', null, false, now, now)
    }
    const [r] = await say(s.id, s.status, s.current_period_end, s.cancel_at_period_end, s.ended_at, s.modified_at ?? s.created_at)
    if (payer.success) await tx`select billing_payer(${s.id}, ${payer.data}::uuid)`
    return r?.plan ?? null
  })
}

const at = (id: string) => `/subscriptions/${encodeURIComponent(id)}`

/** A subscription as Polar has it now, applied on the way past. */
export async function read(id: string): Promise<Subscription> {
  const s = await polar('GET', at(id), Subscription)
  await hear(s)
  return s
}

async function change(id: string, body: Record<string, unknown>): Promise<Subscription> {
  const s = await polar('PATCH', at(id), Subscription, body)
  await hear(s)
  return s
}

/** The workspace's live subscriptions at Polar, applied: what a webhook that has not come yet would say. */
export async function sync(workspaceId: string): Promise<Subscription[]> {
  const { items } = await polar(
    'GET',
    `/subscriptions/?limit=20&metadata[workspace_id]=${encodeURIComponent(workspaceId)}`,
    listOf(Subscription),
  )
  const theirs = items.filter((s) => s.metadata.workspace_id === workspaceId)
  for (const s of theirs) await hear(s)
  return theirs.filter((s) => LIVE.has(s.status))
}

/** Where the owner pays: Polar's page for one plan, for this workspace. */
export async function checkout(ask: {
  workspaceId: string
  payer: { id: string; email: string | null; name: string | null }
  plan: Paid
  period: Period
  given: boolean
  ip: string | null
  back: string
}): Promise<string> {
  const c = await polar('POST', '/checkouts/', z.object({ url: z.url() }), {
    products: [await productFor(ask.plan, ask.period)],
    external_customer_id: ask.payer.id,
    ...(ask.payer.email ? { customer_email: ask.payer.email } : {}),
    ...(ask.payer.name ? { customer_name: ask.payer.name } : {}),
    ...(ask.ip ? { customer_ip_address: ask.ip } : {}),
    /* Copied by Polar onto the subscription, which is how it says whose it is. */
    metadata: { workspace_id: ask.workspaceId, payer_id: ask.payer.id, given: ask.given ? 'yes' : 'no' },
    success_url: `${ask.back}?paid=1`,
    return_url: ask.back,
  })
  return c.url
}

const RANK: Record<string, number> = { team: 1, company: 2, unlimited: 3 }

/** Whether a change takes effect now, with the difference charged, or when the paid period ends. */
export const changesNow = (from: { plan: string; period: string }, to: { plan: Paid; period: Period }): boolean => {
  const up = RANK[to.plan]! - (RANK[from.plan] ?? 0)
  return up > 0 || (up === 0 && from.period === 'month' && to.period === 'year')
}

/** Onto another paid plan. A dearer one is charged for at once, and stays as it was if that fails; a cheaper one waits for the renewal. */
export async function move(sub: { id: string; plan: string; period: string; ending: boolean }, to: { plan: Paid; period: Period }) {
  const product_id = await productFor(to.plan, to.period)
  /* Polar changes nothing about one that is ending, so it is kept first. */
  if (sub.ending) await change(sub.id, { cancel_at_period_end: false })
  try {
    return await change(sub.id, { product_id, proration_behavior: changesNow(sub, to) ? 'invoice' : 'next_period' })
  } catch (e) {
    if (sub.ending) await change(sub.id, { cancel_at_period_end: true })
    throw e
  }
}

/** No more renewals: the plan stays until what was paid for runs out. */
export const cancel = (id: string) => change(id, { cancel_at_period_end: true })

/** The owner thinking better of a cancellation, or of a move down that is waiting. */
export async function keep(id: string): Promise<Subscription> {
  let s = await read(id)
  /* One at a time: Polar takes one kind of change in a request. */
  if (s.cancel_at_period_end) s = await change(id, { cancel_at_period_end: false })
  if (s.pending_update) s = await change(id, { pending_update: null })
  return s
}

/** What a waiting move down is to, if one is waiting. */
export async function waitingFor(s: Subscription): Promise<{ plan: Paid; period: Period } | null> {
  const id = s.pending_update?.product_id
  if (!id) return null
  const p = (await catalogue()).find((x) => x.id === id)
  return p ? planOfProduct(p) : null
}

/** Polar's own page for the payer's card, invoices and receipts. */
export async function portal(customerId: string, back: string): Promise<string> {
  const s = await polar('POST', '/customer-sessions/', z.object({ customer_portal_url: z.url() }), {
    customer_id: customerId,
    return_url: back,
  })
  return s.customer_portal_url
}

const NOT_STOPPED: Refusal = {
  error: { code: 'billing', message: 'The paid plan couldn’t be stopped, so nothing was deleted. Try again, or write to us.' },
}

/** Paid plans ended now, before the workspace or account they are for is deleted: `Edition.cancelSubscriptions`. */
export async function stopPaying(ids: string[], actorId: string): Promise<Refusal | null> {
  const paid = ids.filter(isPolars)
  for (const id of paid) {
    try {
      await polar('DELETE', at(id), z.unknown())
    } catch (e) {
      /* Refused for one that has already ended is as good as done; asked, not assumed. */
      const ended = await polar('GET', at(id), Subscription).then(
        (s) => s.ended_at !== null,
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

/** Whether a delivery is Polar's: signed with our secret, in the last five minutes. */
export function signed(secret: string, h: { id: string; at: string; signature: string }, body: string, now = Date.now()): boolean {
  if (!secret || !h.id || !/^\d+$/.test(h.at)) return false
  if (Math.abs(now / 1000 - Number(h.at)) > 300) return false
  /* A secret made since September 2026 is the Standard Webhooks key in
     base64; one made before is used as it is written. */
  const keys = [Buffer.from(secret.replace(/^whsec_/, ''), 'base64'), Buffer.from(secret, 'utf8')].filter((k) => k.length > 0)
  const given = h.signature
    .split(' ')
    .filter((s) => s.startsWith('v1,'))
    .map((s) => Buffer.from(s.slice(3), 'base64'))
  return keys.some((key) => {
    const ours = createHmac('sha256', key).update(`${h.id}.${h.at}.${body}`).digest()
    return given.some((g) => g.length === ours.length && timingSafeEqual(g, ours))
  })
}

/** `POST /hooks/polar`, where Polar says what became of a subscription. */
export function mountPolar(app: Hono<any>): void {
  app.post('/hooks/polar', async (c) => {
    const secret = (process.env.POLAR_WEBHOOK_SECRET ?? '').trim()
    if (!secret) return c.json({ error: { code: 'not_found' } }, 404)
    const body = await c.req.text()
    const h = {
      id: c.req.header('webhook-id') ?? '',
      at: c.req.header('webhook-timestamp') ?? '',
      signature: c.req.header('webhook-signature') ?? '',
    }
    if (!signed(secret, h, body)) return c.json({ error: { code: 'forbidden' } }, 403)
    let said: unknown
    try {
      said = JSON.parse(body)
    } catch {
      return c.json({ error: { code: 'invalid' } }, 400)
    }
    const event = z.object({ type: z.string(), data: z.unknown() }).safeParse(said)
    if (!event.success) return c.json({ error: { code: 'invalid' } }, 400)
    /* Everything about a plan is a subscription's; the rest is Polar's to keep. */
    if (event.data.type.startsWith('subscription.')) {
      const s = Subscription.safeParse(event.data.data)
      if (!s.success) {
        console.error(`[billing] ${event.data.type} from Polar was of another shape:`, s.error.issues[0]?.path.join('.'))
        return c.json({ error: { code: 'invalid' } }, 400)
      }
      await hear(s.data)
      /* Two checkouts open at once can both be paid. Nothing here gives money
         back, so whoever runs the server is told. */
      if (event.data.type === 'subscription.created' && typeof s.data.metadata.workspace_id === 'string') {
        const live = await sync(s.data.metadata.workspace_id).catch(() => [])
        if (live.length > 1) {
          console.error(`[billing] A workspace is paid for twice: cancel and refund one of ${live.map((x) => x.id).join(', ')} at Polar.`)
        }
      }
    }
    return c.body(null, 202)
  })
}
