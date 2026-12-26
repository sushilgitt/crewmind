import { Hono } from 'hono'
import { z } from 'zod'
import { withActor, type Tx } from '../db.js'
import { allow, type AuthContext } from '../auth/context.js'
import { FREE } from './ceilings.js'
import { letter, mailOn, send } from '../mail.js'
import { env } from '../env.js'
import * as paddle from './paddle.js'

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
 * `paddle` is the one that takes money (`paddle.ts`): a workspace with no
 * subscription is sent to Paddle's checkout, and one with a subscription is
 * moved there. The plan follows what Paddle then says. On only when
 * `BILLING_MODE=paddle` says so.
 *
 * The test provider charges nobody: a press changes the plan at once. It
 * is on outside production, and in production only when `BILLING_MODE=test`
 * says so.
 *
 * The server's own owners are the exception: they change the plan of a
 * workspace they own whatever the mode, with no charge. Whoever runs the
 * server is not its customer, and would otherwise be held to the free plan
 * on their own machine with no way off it. A subscription they pay for at
 * Paddle is still moved there, or it would go on charging.
 *
 * In production, until `BILLING_MODE` says otherwise, the mode is `approval`:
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

export type BillingMode = 'paddle' | 'test' | 'approval' | 'off'

/** How plans are paid for on this deployment. */
export function billingMode(): BillingMode {
  const said = (process.env.BILLING_MODE ?? '').trim().toLowerCase()
  if (said === 'paddle') return paddle.paddleReady() ? 'paddle' : 'off'
  if (said === 'test') return 'test'
  if (said === 'off') return 'off'
  if (said === 'approval') return 'approval'
  return process.env.NODE_ENV === 'production' ? 'approval' : 'test'
}

/** A change nobody is charged for: `change` leaves the workspace on the plan asked for. */
type Provider = {
  change(ask: { ctx: AuthContext; plan: Paid; period: Period }): Promise<{ plan: string }>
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

/** What the screen is told: a press changes the plan (`test`), it is paid for (`paddle`), an upgrade is asked for (`approval`), or nothing does (`off`). */
const modeFor = (ctx: AuthContext, sub?: Sub): BillingMode => (paidFor(sub) ? 'paddle' : providerFor(ctx) ? 'test' : billingMode())

type Sub = {
  id: string
  customer_id: string
  payer_id: string | null
  plan: string
  period: Period
  status: string
  current_period_end: Date | null
  cancel_at_period_end: boolean
  live: boolean
}

/** Whether this is a subscription somebody is being charged for at Paddle. */
const paidFor = (sub: Sub | undefined): sub is Sub & { live: true } => !!sub && sub.live && paddle.isPaddles(sub.id)

const rank = (plan: string) => (PLANS as readonly string[]).indexOf(plan)
const NAMES: Record<string, string> = { solo: 'Free', team: 'Starter', company: 'Pro', unlimited: 'Advanced' }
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
    const [sub] = await tx<Sub[]>`
      select b.id, b.customer_id, b.payer_id, b.plan, b.period, b.status, b.current_period_end, b.cancel_at_period_end,
             billing_live(b.status) as live
      from billing_of(${ctx.workspaceId}::uuid) b`
    const [request] = await tx<{ id: string; plan: string; period: Period; asked_at: Date }[]>`select * from plan_request_of()`
    return { w, sub, request: request ?? null }
  })

const NOT_PAYER = {
  error: { code: 'not_payer', message: 'Somebody else pays for this plan, so only they can change it. You can cancel it here.' },
} as const

/* Paddle said no, or nothing: logged with its reason, and told in words. */
const refused = (e: unknown) => {
  if (!(e instanceof paddle.PaddleError)) throw e
  if (e.code === paddle.WAITS) {
    return {
      error: {
        code: 'waits',
        message: 'That change can only start once the period you paid for ends. Cancel this plan, then choose the new one when it ends.',
      },
    } as const
  }
  console.error('[billing]', e.message)
  return e.status === 402 || /payment|declined/i.test(e.code)
    ? ({
        error: {
          code: 'payment_failed',
          message: 'The payment didn’t go through, so the plan is as it was. Check your card in Manage billing.',
        },
      } as const)
    : ({
        error: { code: 'billing', message: 'The payment service didn’t answer as expected. Nothing was changed. Try again in a minute.' },
      } as const)
}

/** Where the owner comes back to: the plan's own screen. */
async function planScreen(ctx: AuthContext): Promise<string> {
  const [w] = await withActor(
    ctx.actorId,
    ctx.workspaceId,
    (tx) => tx<{ slug: string }[]>`select slug::text as slug from workspace where id = ${ctx.workspaceId}`,
  )
  return `/${w?.slug ?? ''}/settings/plan`
}

/** Who is paying, as Paddle is told: a name, and the address they confirmed. */
async function payerOf(ctx: AuthContext): Promise<{ name: string | null; email: string } | null> {
  const [me] = await withActor(
    ctx.actorId,
    ctx.workspaceId,
    (tx) => tx<{ name: string | null; email: string }[]>`
      select a.name, u.email::text as email from actor a join app_user u on u.actor_id = a.id where a.id = ${ctx.actorId}`,
  )
  return me ?? null
}

/** The workspace's plan, what it holds of it, and what it pays. Its owner's. */
billing.get('/billing', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  let now = await facts(ctx)
  if (!now.w) return c.json({ error: { code: 'not_found' } }, 404)
  /* What is paid for, as Paddle has it now: a move down that waits is only
     known there, and a webhook that never came is made good here. The
     screen is drawn from what is kept when Paddle does not answer. */
  let next: { plan: string; period: Period } | null = null
  if (paidFor(now.sub) && paddle.paddleKey()) {
    try {
      next = paddle.standing(await paddle.read(now.sub.id))?.next ?? null
      now = await facts(ctx)
    } catch (e) {
      if (!(e instanceof paddle.PaddleError)) throw e
      console.error('[billing]', e.message)
    }
  }
  const { w, sub, request } = now
  if (!w) return c.json({ error: { code: 'not_found' } }, 404)
  /* To the server's owners, in whichever workspace they are looking from. */
  const waiting = allow(ctx, 'instance')
    ? await withActor(ctx.actorId, ctx.workspaceId, (tx) => tx<Waiting[]>`select * from plan_requests_waiting()`)
    : null
  return c.json({
    plan: w.plan,
    mode: modeFor(ctx, sub),
    /* Paddle's sandbox: a test card pays and no money moves. */
    sandbox: modeFor(ctx, sub) === 'paddle' && paddle.paddleIsSandbox(),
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
            /* A move down waiting for the renewal. */
            next,
            /* Whether there is a card and invoices to open, and they are this person's. */
            manage: paddle.isPaddles(sub.id) && (sub.payer_id === null || sub.payer_id === ctx.actorId),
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
 * more until it is under it. A plan being paid for can always be cancelled,
 * however many people there are: nobody is charged because of who is here.
 */
billing.post('/billing/plan', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  const body = z
    .object({ plan: z.enum(PLANS), period: z.enum(['month', 'year']).default('month') })
    .safeParse(await c.req.json().catch(() => ({})))
  if (!body.success) return c.json({ error: { code: 'invalid', message: 'Choose one of the plans.' } }, 400)
  const { plan, period } = body.data

  const { w, sub } = await facts(ctx)
  if (!w) return c.json({ error: { code: 'not_found' } }, 404)

  if (paidFor(sub) && plan === FREE) {
    try {
      const s = await paddle.cancel(sub.id)
      return c.json({ plan: w.plan, ends_at: paddle.endOf(s) })
    } catch (e) {
      return c.json(refused(e), 502)
    }
  }

  const mode = modeFor(ctx, sub)
  /* Asked for, where upgrades wait for the server's owner: up is a request,
     down and the other period of the same plan are a press. */
  const asks = mode === 'approval'
  const takes = asks ? testProvider : providerFor(ctx)
  if (!takes && mode !== 'paddle') {
    return c.json(
      { error: { code: 'billing_off', message: 'Billing isn’t set up yet, so plans can’t be changed here. Write to us and we’ll help.' } },
      503,
    )
  }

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

  if (mode === 'paddle' && plan !== FREE) {
    try {
      if (paidFor(sub)) {
        if (sub.payer_id && sub.payer_id !== ctx.actorId) return c.json(NOT_PAYER, 403)
        await paddle.move(sub.id, { plan, period })
        const now = await facts(ctx)
        return c.json({ plan: now.w?.plan ?? w.plan })
      }
      /* Paid for already and not heard of yet: never sold a second time. */
      const me = await payerOf(ctx)
      if (!me) return c.json({ error: { code: 'forbidden' } }, 403)
      if ((await paddle.sync(ctx.workspaceId, me.email)).length) {
        const now = await facts(ctx)
        return c.json({ plan: now.w?.plan ?? w.plan })
      }
      const url = await paddle.checkout({
        workspaceId: ctx.workspaceId,
        payer: { id: ctx.actorId, ...me },
        plan,
        period,
        given: !!sub?.live,
        origin: env.appUrl,
        back: await planScreen(ctx),
      })
      return c.json({ plan: w.plan, checkout: url })
    } catch (e) {
      return c.json(refused(e), 502)
    }
  }
  /* Free, from a plan that was given: nothing to stop at Paddle. */
  const press = takes ?? testProvider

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

  const done = plan === FREE ? await press.cancel({ ctx, current: w.plan }) : await press.change({ ctx, plan: plan as Paid, period })
  return c.json(done)
})

/** Back from paying: asks Paddle what was paid for, rather than waiting on its webhook. */
billing.post('/billing/sync', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  if (billingMode() !== 'paddle') return c.json({ paid: false })
  try {
    return c.json({ paid: (await paddle.sync(ctx.workspaceId, (await payerOf(ctx))?.email ?? null)).some((s) => s.status !== 'past_due') })
  } catch (e) {
    return c.json(refused(e), 502)
  }
})

/** Keeping the plan as it is: a cancellation or a move down taken back before it happens. The payer's, since it charges them again. */
billing.post('/billing/keep', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  const { sub } = await facts(ctx)
  if (!paidFor(sub)) return c.json({ error: { code: 'not_found', message: 'There’s no paid plan to keep.' } }, 404)
  if (sub.payer_id && sub.payer_id !== ctx.actorId) return c.json(NOT_PAYER, 403)
  try {
    await paddle.keep(sub.id)
    return c.json({ ok: true })
  } catch (e) {
    return c.json(refused(e), 502)
  }
})

/** Paddle's page for the card, the invoices and the receipts. Whoever pays, and nobody else. */
billing.post('/billing/portal', async (c) => {
  const ctx = c.get('ctx')
  if (!mayBill(ctx)) return c.json(ownersOnly, 403)
  const { sub } = await facts(ctx)
  if (!sub || !paddle.isPaddles(sub.id)) return c.json({ error: { code: 'not_found', message: 'There’s no paid plan to keep.' } }, 404)
  if (sub.payer_id && sub.payer_id !== ctx.actorId) return c.json(NOT_PAYER, 403)
  try {
    return c.json({ url: await paddle.portal(sub.customer_id) })
  } catch (e) {
    return c.json(refused(e), 502)
  }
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
