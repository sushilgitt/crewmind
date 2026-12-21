import { Hono } from 'hono'
import { z } from 'zod'
import { withActor, type Tx } from '../db.js'
import { allow, type AuthContext } from '../auth/context.js'
import { FREE } from './ceilings.js'
import { letter, mailOn, send } from '../mail.js'
import { env } from '../env.js'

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
 *
 * In production, until a provider takes the money, the mode is `approval`:
 * a workspace's owner asking for a dearer plan leaves a request
 * (`plan_request`, migration 509) that one of the server's owners approves
 * or declines, in Settings → Plan. Approved, the plan moves as a press
 * would have moved it. Down, and back to Free, need nobody's leave.
 */

type Vars = { ctx: AuthContext }
export const billing = new Hono<{ Variables: Vars }>()

const PAID = ['team', 'company', 'unlimited'] as const
const PLANS = [FREE, ...PAID] as const
type Paid = (typeof PAID)[number]
type Period = 'month' | 'year'

export type BillingMode = 'test' | 'approval' | 'off'

/** How plans are paid for on this deployment. */
export function billingMode(): BillingMode {
  const said = (process.env.BILLING_MODE ?? '').trim().toLowerCase()
  if (said === 'test') return 'test'
  if (said === 'off') return 'off'
  if (said === 'approval') return 'approval'
  return process.env.NODE_ENV === 'production' ? 'approval' : 'test'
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

type Said = { plan: string; period: Period; status: 'active' | 'canceled'; periodEnd: Date | null; ended: Date | null }

/** The subscription written, inside a transaction somebody else opened. */
async function applyIn(tx: Tx, workspaceId: string, payerId: string, s: Said): Promise<string | null> {
  const id = testId(workspaceId)
  const [r] = await tx<{ plan: string | null }[]>`
    select billing_apply(
      ${id}, ${workspaceId}::uuid, ${`test_${payerId}`}, ${`test_${s.plan}_${s.period}`},
      ${s.plan}, ${s.period}, ${s.status}, ${s.periodEnd}::timestamptz, false, ${s.ended}::timestamptz,
      clock_timestamp()) as plan`
  await tx`select billing_payer(${id}, ${payerId}::uuid)`
  return r?.plan ?? null
}

async function apply(ctx: AuthContext, s: Said): Promise<string> {
  return withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const said = await applyIn(tx, ctx.workspaceId, ctx.actorId, s)
    /* A plan moved by a press leaves nothing to wait for. */
    await tx`select plan_request_withdraw()`
    const [w] = await tx<{ plan: string }[]>`select plan from workspace where id = ${ctx.workspaceId}`
    return said ?? w?.plan ?? FREE
  })
}

/** When a subscription begun now is next due. */
function due(period: Period): Date {
  const end = new Date()
  if (period === 'year') end.setFullYear(end.getFullYear() + 1)
  else end.setMonth(end.getMonth() + 1)
  return end
}

const testProvider: Provider = {
  async change({ ctx, plan, period }) {
    return { plan: await apply(ctx, { plan, period, status: 'active', periodEnd: due(period), ended: null }) }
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

/** What the screen is told: a press changes the plan (`test`), an upgrade is asked for (`approval`), or nothing does (`off`). */
const modeFor = (ctx: AuthContext): BillingMode => (providerFor(ctx) ? 'test' : billingMode())

const rank = (plan: string) => (PLANS as readonly string[]).indexOf(plan)
const NAMES: Record<string, string> = { solo: 'Free', team: 'Team', company: 'Company', unlimited: 'Unlimited' }
const named = (plan: string) => NAMES[plan] ?? plan

type Waiting = {
  id: string
  workspace_id: string
  workspace_name: string
  workspace_slug: string
  current_plan: string
  plan: string
  period: Period
  asked_at: Date
  asked_by_name: string | null
  asked_by_email: string | null
  people: number
}

/* A letter that could not be sent never undoes what was decided. */
async function tell(to: string | null, subject: string, lines: string[], button: { label: string; url: string }) {
  if (!to) return
  try {
    if (await mailOn()) await send({ to, subject, ...letter(lines, button) })
  } catch (e) {
    console.error('[billing] A letter about a plan request was not sent:', e instanceof Error ? e.message : e)
  }
}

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
    const [request] = await tx<{ id: string; plan: string; period: Period; asked_at: Date }[]>`select * from plan_request_of()`
    return { w, sub, request: request ?? null }
  })

/** The workspace's plan, what it holds of it, and what it pays. Its owner's. */
billing.get('/billing', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  const { w, sub, request } = await facts(ctx)
  if (!w) return c.json({ error: { code: 'not_found' } }, 404)
  /* To the server's owners, in whichever workspace they are looking from. */
  const waiting = allow(ctx, 'instance')
    ? await withActor(ctx.actorId, ctx.workspaceId, (tx) => tx<Waiting[]>`select * from plan_requests_waiting()`)
    : null
  return c.json({
    plan: w.plan,
    mode: modeFor(ctx),
    /* What this workspace asked for and is waiting to hear about. */
    request: request ? { plan: request.plan, period: request.period, asked_at: request.asked_at.toISOString() } : null,
    /* Every request on the server, for its owners to answer; null to anybody else. */
    requests: waiting
      ? waiting.map((r) => ({
          id: r.id,
          workspace: { name: r.workspace_name, slug: r.workspace_slug, plan: r.current_plan, people: r.people },
          plan: r.plan,
          period: r.period,
          asked_at: r.asked_at.toISOString(),
          asked_by: { name: r.asked_by_name, email: r.asked_by_email },
        }))
      : null,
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

  const mode = modeFor(ctx)
  /* Asked for, where upgrades wait for the server's owner: up is a request,
     down and the other period of the same plan are a press. */
  const asks = mode === 'approval'
  const takes = asks ? testProvider : providerFor(ctx)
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

  if (asks && rank(plan) > rank(w.plan)) {
    const id = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
      const [r] = await tx<{ id: string | null }[]>`select plan_request_ask(${plan}, ${period}) as id`
      return r?.id ?? null
    })
    if (!id) return c.json(ownersOnly, 403)
    const owners = await withActor(ctx.actorId, ctx.workspaceId, (tx) => tx<{ email: string }[]>`select email from plan_request_tells()`)
    const [ws] = await withActor(
      ctx.actorId,
      ctx.workspaceId,
      (tx) => tx<{ name: string }[]>`select name from workspace where id = ${ctx.workspaceId}`,
    )
    for (const o of owners) {
      await tell(
        o.email,
        `${ws?.name ?? 'A workspace'} asked for the ${named(plan)} plan`,
        [
          `The workspace ${ws?.name ?? ''} is on ${named(w.plan)} and its owner asked to move to ${named(plan)}, by the ${period}.`,
          'Approve or decline it in Settings → Plan. Nothing changes for them until you do.',
        ],
        { label: 'Open CrewMind', url: env.appUrl },
      )
    }
    return c.json({ plan: w.plan, requested: { plan, period } }, 202)
  }

  const done = plan === FREE ? await takes.cancel({ ctx, current: w.plan }) : await takes.change({ ctx, plan: plan as Paid, period })
  return c.json(done)
})

/** The owner thinking better of what they asked for. */
billing.delete('/billing/request', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  await withActor(ctx.actorId, ctx.workspaceId, (tx) => tx`select plan_request_withdraw()`)
  return c.json({ ok: true })
})

/**
 * One of the server's owners answering a request: approved, the workspace
 * moves to the plan asked for, in the transaction that marks the request;
 * declined, it stays where it is. Whoever asked is told by email either way.
 */
billing.post('/billing/requests/:id', async (c) => {
  const ctx = c.get('ctx')
  if (ctx.viaMcp || !allow(ctx, 'instance')) {
    return c.json({ error: { code: 'forbidden', message: 'Only the server’s owner can answer a plan request.' } }, 403)
  }
  const id = z.string().uuid().safeParse(c.req.param('id'))
  const body = z.object({ approve: z.boolean() }).safeParse(await c.req.json().catch(() => ({})))
  if (!id.success || !body.success) return c.json({ error: { code: 'invalid', message: 'Say whether to approve the request.' } }, 400)
  const approve = body.data.approve

  type Decided = {
    workspace_id: string
    workspace_name: string
    workspace_slug: string
    asked_by: string | null
    asked_by_email: string | null
    plan: string
    period: Period
  }
  const r = await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    const [d] = await tx<Decided[]>`select * from plan_request_decide(${id.data}::uuid, ${approve})`
    if (!d) return null
    if (approve) {
      await applyIn(tx, d.workspace_id, d.asked_by ?? ctx.actorId, {
        plan: d.plan,
        period: d.period,
        status: 'active',
        periodEnd: due(d.period),
        ended: null,
      })
    }
    return d
  })
  if (!r) return c.json({ error: { code: 'not_found', message: 'That request isn’t waiting any more.' } }, 404)

  await tell(
    r.asked_by_email,
    approve ? `${r.workspace_name} is now on the ${named(r.plan)} plan` : `Your request for the ${named(r.plan)} plan was declined`,
    approve
      ? [`Your request was approved: ${r.workspace_name} is on the ${named(r.plan)} plan, and what it includes is on now.`]
      : [`Your request to move ${r.workspace_name} to the ${named(r.plan)} plan was declined, and the workspace stays on its plan.`],
    { label: 'Open CrewMind', url: `${env.appUrl}/${r.workspace_slug}/settings/plan` },
  )
  return c.json({ ok: true, approved: approve, workspace: r.workspace_slug, plan: approve ? r.plan : null })
})
