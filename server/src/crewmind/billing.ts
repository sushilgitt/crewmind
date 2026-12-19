import { Hono } from 'hono'
import { z } from 'zod'
import { withActor } from '../db.js'
import { allow, type AuthContext } from '../auth/context.js'
import { FREE } from './ceilings.js'

/*
 * A workspace's plan, and its owner moving it up or down.
 *
 * The plan itself is the database's: `billing_subscription` holds what was
 * last said about a workspace's subscription and `billing_apply` moves the
 * workspace's plan to follow it (migrations 110 and 199). Those were written
 * for a payment provider's signed webhooks; here the same function is
 * called by a provider behind the `Provider` shape below, so whichever one
 * takes the money, the plan changes one way.
 *
 * Only the test provider exists so far. It charges nobody: a press changes
 * the plan at once. It is on outside production, and in production only
 * when `BILLING_MODE=test` says so; otherwise nothing changes a plan until a
 * real provider is written, and the screen says billing is not set up.
 *
 * The server's own owners are the exception: they change the plan of a
 * workspace they own whatever the mode, with no charge. Whoever runs the
 * server is not its customer, and would otherwise be held to the free plan
 * on their own machine with no way off it.
 */

type Vars = { ctx: AuthContext }
export const billing = new Hono<{ Variables: Vars }>()

const PAID = ['team', 'company', 'unlimited'] as const
const PLANS = [FREE, ...PAID] as const
type Paid = (typeof PAID)[number]
type Period = 'month' | 'year'

export type BillingMode = 'test' | 'off'

/** How plans are paid for on this deployment. */
export function billingMode(): BillingMode {
  const said = (process.env.BILLING_MODE ?? '').trim().toLowerCase()
  if (said === 'test') return 'test'
  if (said === 'off') return 'off'
  return process.env.NODE_ENV === 'production' ? 'off' : 'test'
}

/**
 * Whoever takes the money. `change` leaves the workspace on the plan asked
 * for, or answers where the owner's browser goes to pay (`checkout`), and
 * the plan follows once the provider says it was paid.
 */
type Provider = {
  change(ask: { ctx: AuthContext; plan: Paid; period: Period }): Promise<{ plan: string } | { checkout: string }>
  /** Back to the free plan. */
  cancel(ask: { ctx: AuthContext; current: string }): Promise<{ plan: string }>
}

/* One subscription a workspace, moved rather than replaced. */
const testId = (workspaceId: string) => `test_${workspaceId}`

async function apply(
  ctx: AuthContext,
  s: { plan: string; period: Period; status: 'active' | 'canceled'; periodEnd: Date | null; ended: Date | null },
): Promise<string> {
  const id = testId(ctx.workspaceId)
  return withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [r] = await tx<{ plan: string | null }[]>`
      select billing_apply(
        ${id}, ${ctx.workspaceId}::uuid, ${`test_${ctx.actorId}`}, ${`test_${s.plan}_${s.period}`},
        ${s.plan}, ${s.period}, ${s.status}, ${s.periodEnd}::timestamptz, false, ${s.ended}::timestamptz,
        clock_timestamp()) as plan`
    await tx`select billing_payer(${id}, ${ctx.actorId}::uuid)`
    const [w] = await tx<{ plan: string }[]>`select plan from workspace where id = ${ctx.workspaceId}`
    return r?.plan ?? w?.plan ?? FREE
  })
}

const testProvider: Provider = {
  async change({ ctx, plan, period }) {
    const end = new Date()
    if (period === 'year') end.setFullYear(end.getFullYear() + 1)
    else end.setMonth(end.getMonth() + 1)
    return { plan: await apply(ctx, { plan, period, status: 'active', periodEnd: end, ended: null }) }
  },
  async cancel({ ctx, current }) {
    /* The subscription names a paid plan even as it ends: the one the
       workspace was on, or Team where it was on none of them. */
    const was = (PAID as readonly string[]).includes(current) ? current : 'team'
    return { plan: await apply(ctx, { plan: was, period: 'month', status: 'canceled', periodEnd: null, ended: new Date() }) }
  },
}

/** Who takes this person's press: the test provider where it is on, and always for the server's owners. */
const providerFor = (ctx: AuthContext): Provider | null => (billingMode() === 'test' || allow(ctx, 'instance') ? testProvider : null)

const ownersOnly = { error: { code: 'forbidden', message: 'Only the workspace’s owner can see or change its plan.' } } as const

const mayBill = (ctx: AuthContext) => !ctx.viaMcp && allow(ctx, 'workspace.billing')

type Facts = {
  plan: string
  people: number
  held: number
  people_max: number | null
  bytes: string
  bytes_max: string | null
}

const facts = (ctx: AuthContext) =>
  withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [w] = await tx<Facts[]>`
      select w.plan, workspace_people(w.id) as people, workspace_held(w.id) as held,
             plan_people(w.plan) as people_max,
             workspace_storage_bytes(w.id)::text as bytes, plan_bytes(w.plan)::text as bytes_max
      from workspace w where w.id = ${ctx.workspaceId}`
    const [sub] = await tx<
      { plan: string; period: Period; status: string; current_period_end: Date | null; cancel_at_period_end: boolean; live: boolean }[]
    >`select b.plan, b.period, b.status, b.current_period_end, b.cancel_at_period_end, billing_live(b.status) as live
      from billing_of(${ctx.workspaceId}::uuid) b`
    return { w, sub }
  })

/** The workspace's plan, what it holds of it, and what it pays. Its owner's. */
billing.get('/billing', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  const { w, sub } = await facts(ctx)
  if (!w) return c.json({ error: { code: 'not_found' } }, 404)
  return c.json({
    plan: w.plan,
    mode: providerFor(ctx) ? 'test' : 'off',
    usage: {
      people: w.people,
      /* People, and invitations to an address still waiting. */
      held: w.held,
      people_max: w.people_max,
      bytes: Number(w.bytes),
      bytes_max: w.bytes_max === null ? null : Number(w.bytes_max),
    },
    subscription:
      sub && sub.live
        ? {
            plan: sub.plan,
            period: sub.period,
            status: sub.status,
            renews_at: sub.current_period_end ? sub.current_period_end.toISOString() : null,
            cancel_at_period_end: sub.cancel_at_period_end,
          }
        : null,
  })
})

/**
 * Onto another plan — up, down, or back to the free one.
 *
 * Down is refused where the plan asked for holds fewer people than the
 * workspace has, invitations waiting counted: nobody is removed by a press
 * on a price. Storage over the new line is kept, and the workspace takes no
 * more until it is under it.
 */
billing.post('/billing/plan', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  const body = z
    .object({ plan: z.enum(PLANS), period: z.enum(['month', 'year']).default('month') })
    .safeParse(await c.req.json().catch(() => ({})))
  if (!body.success) return c.json({ error: { code: 'invalid', message: 'Choose one of the plans.' } }, 400)
  const { plan, period } = body.data

  const takes = providerFor(ctx)
  if (!takes) {
    return c.json(
      { error: { code: 'billing_off', message: 'Billing isn’t set up yet, so plans can’t be changed here. Write to us and we’ll help.' } },
      503,
    )
  }

  const { w, sub } = await facts(ctx)
  if (!w) return c.json({ error: { code: 'not_found' } }, 404)
  const samePeriod = plan === FREE || !sub?.live || sub.period === period
  if (w.plan === plan && samePeriod) return c.json({ plan: w.plan })

  const [room] = await withActor(ctx.actorId, ctx.workspaceId, (tx) => tx<{ most: number | null }[]>`select plan_people(${plan}) as most`)
  if (room && room.most !== null && w.held > room.most) {
    return c.json(
      {
        error: {
          code: 'too_many_people',
          message: `That plan holds ${room.most} people and this workspace has ${w.held}, counting invitations that are waiting. Remove people or cancel invitations first.`,
        },
      },
      409,
    )
  }

  const done = plan === FREE ? await takes.cancel({ ctx, current: w.plan }) : await takes.change({ ctx, plan: plan as Paid, period })
  return c.json(done)
})
