import { useCallback, useEffect, useRef, useState } from 'react'
import { api, Refused } from '../data/api.js'
import { Hairline, Panel, SectionHead, quietLook } from '../ui/kit.jsx'
import { Line } from '../ui/WorkspaceSettings.jsx'
import { PLANS, TRIAL_DAYS, planNamed, priceOf, rankOf, type Period, type PlanKey } from './plans.js'

/*
 * The workspace's plan, in its settings — its owner's.
 *
 * What the workspace is on and how much of it is used, then the four plans
 * with the press that moves to each: up, down, or back to Free. The server
 * decides (`crewmind/billing.ts`): it refuses a plan that holds fewer
 * people than the workspace has, and says so in words shown here.
 *
 * Where upgrades are asked for (`mode: 'approval'`), the press up leaves a
 * request and the row says it is waiting; down is still a press. To one of
 * the server's owners the screen also lists every request on the server,
 * with the two answers.
 *
 * Where plans are paid for (`mode: 'paddle'`), the first press up goes to
 * Paddle's checkout and comes back here with `?paid=1`; after that a press
 * moves the subscription. Dearer is charged for at once, cheaper and Free
 * wait for the end of what was paid for, and can be taken back until then.
 */
type Billing = {
  plan: string
  mode: 'paddle' | 'test' | 'approval' | 'off'
  sandbox: boolean
  request: { plan: string; period: Period; asked_at: string } | null
  requests:
    | {
        id: string
        workspace: { name: string; slug: string; plan: string; people: number }
        plan: string
        period: Period
        asked_at: string
        asked_by: { name: string | null; email: string | null }
      }[]
    | null
  usage: { people: number; held: number; people_max: number | null; bytes: number; bytes_max: number | null }
  subscription: {
    plan: string
    period: Period
    status: string
    renews_at: string | null
    cancel_at_period_end: boolean
    next: { plan: string; period: Period } | null
    manage: boolean
  } | null
}

const pill =
  'inline-flex h-8 shrink-0 cursor-pointer items-center rounded-full px-4 text-sm font-medium transition-transform active:scale-[0.97] disabled:cursor-default disabled:opacity-40'

/** Bytes as people say them: "120 MB", "1.5 GB". */
function size(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let n = bytes
  let u = 0
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024
    u++
  }
  return `${n >= 10 || u === 0 ? Math.round(n) : Math.round(n * 10) / 10} ${units[u]}`
}

function Meter({ used, most }: { used: number; most: number | null }) {
  if (most === null) return null
  const part = Math.min(1, most === 0 ? 1 : used / most)
  return (
    <span aria-hidden className="block h-1.5 w-[120px] overflow-hidden rounded-full bg-sunken">
      <span
        className="block h-full rounded-full"
        style={{ width: `${Math.max(2, part * 100)}%`, background: part >= 1 ? 'var(--danger)' : 'var(--accent)' }}
      />
    </span>
  )
}

export function Plan({ onChanged }: { onChanged?: () => Promise<void> | void }) {
  const [billing, setBilling] = useState<Billing | null>(null)
  const [failed, setFailed] = useState(false)
  const [period, setPeriod] = useState<Period>('month')
  /* The plan a press is moving to, while the server answers. */
  const [moving, setMoving] = useState<PlanKey | null>(null)
  /* A move down, asked about before it is made. */
  const [asking, setAsking] = useState<PlanKey | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  /* The request being answered or withdrawn, while the server answers. */
  const [answering, setAnswering] = useState<string | null>(null)
  /* Back from the checkout, until the payment is heard of. */
  const [cameBack] = useState(() => new URLSearchParams(location.search).has('paid'))
  const [paying, setPaying] = useState<'waiting' | 'done' | 'late' | null>(null)

  const load = useCallback(async () => {
    try {
      const b = await api<Billing>('/billing')
      setBilling(b)
      setFailed(false)
      return b
    } catch {
      setFailed(true)
      return null
    }
  }, [])
  useEffect(() => {
    void load().then((b) => {
      if (b?.subscription) setPeriod(b.subscription.period)
    })
  }, [load])

  /* The address says somebody has just paid. It is only a reason to ask:
     what the plan is, the server says. A payment can take a few seconds to
     be a subscription, so it is asked for a little while. */
  const changed = useRef(onChanged)
  changed.current = onChanged
  useEffect(() => {
    if (!cameBack) return
    history.replaceState(history.state, '', location.pathname)
    let gone = false
    void (async () => {
      setPaying('waiting')
      for (let i = 0; i < 12 && !gone; i++) {
        const r = await api<{ paid: boolean }>('/billing/sync', { method: 'POST' }).catch(() => ({ paid: false }))
        if (r.paid) {
          const b = await load()
          if (b?.subscription) setPeriod(b.subscription.period)
          await changed.current?.()
          setPaying('done')
          return
        }
        await new Promise((go) => setTimeout(go, 2500))
      }
      if (!gone) setPaying('late')
    })()
    return () => {
      gone = true
    }
  }, [load, cameBack])

  /* Something of the subscription's, with one press: keeping it, or Paddle's page for the card. */
  async function press(which: 'keep' | 'portal') {
    setAnswering(which)
    setSaid(null)
    try {
      const r = await api<{ url?: string }>(`/billing/${which}`, { method: 'POST' })
      if (r.url) {
        location.assign(r.url)
        return
      }
      await load()
    } catch (e) {
      setSaid(e instanceof Refused && e.message ? e.message : 'That didn’t work. Try again.')
    }
    setAnswering(null)
  }

  async function move(to: PlanKey) {
    setMoving(to)
    setAsking(null)
    setSaid(null)
    try {
      const r = await api<{ checkout?: string }>('/billing/plan', { method: 'POST', body: JSON.stringify({ plan: to, period }) })
      if (r.checkout) {
        location.assign(r.checkout)
        return
      }
      await load()
      /* What the plan allows changed: the shell reads who may do what again. */
      await onChanged?.()
    } catch (e) {
      setSaid(e instanceof Refused && e.message ? e.message : 'The plan couldn’t be changed. Try again.')
    } finally {
      setMoving(null)
    }
  }

  async function withdraw() {
    setAnswering('mine')
    setSaid(null)
    try {
      await api('/billing/request', { method: 'DELETE' })
      await load()
    } catch (e) {
      setSaid(e instanceof Refused && e.message ? e.message : 'The request couldn’t be cancelled. Try again.')
    } finally {
      setAnswering(null)
    }
  }

  async function answer(id: string, approve: boolean) {
    setAnswering(id)
    setSaid(null)
    try {
      await api(`/billing/requests/${id}`, { method: 'POST', body: JSON.stringify({ approve }) })
      await load()
      /* It may have been this very workspace's. */
      await onChanged?.()
    } catch (e) {
      setSaid(e instanceof Refused && e.message ? e.message : 'The request couldn’t be answered. Try again.')
      await load()
    } finally {
      setAnswering(null)
    }
  }

  if (failed && !billing) {
    return (
      <section className="mt-9 flex flex-col gap-3">
        <SectionHead>Plan</SectionHead>
        <Panel>
          <Line label="The plan couldn’t be read" hint="Check your connection and try again.">
            <button className={pill} style={quietLook} onClick={() => void load()}>
              Try again
            </button>
          </Line>
        </Panel>
      </section>
    )
  }
  if (!billing) return null

  const current = planNamed(billing.plan)
  const sub = billing.subscription
  const off = billing.mode === 'off'
  const asks = billing.mode === 'approval'
  const pays = billing.mode === 'paddle'
  const trying = pays && sub?.status === 'trialing'
  const ending = pays && !!sub?.cancel_at_period_end
  const next = pays && !ending ? (sub?.next ?? null) : null
  const waiting = billing.request
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
  const renews = sub?.renews_at
    ? new Date(sub.renews_at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
    : null

  return (
    <div data-testid="plan-settings">
      {paying && (
        <p role="status" className="mt-9 text-sm leading-[1.5] text-ink-2" data-testid="plan-paying" data-state={paying}>
          {paying === 'waiting'
            ? 'Confirming your payment…'
            : paying === 'done'
              ? `Thank you. This workspace is on the ${current?.name ?? billing.plan} plan.`
              : 'Your payment hasn’t been confirmed yet. If you paid, the plan changes by itself within a few minutes.'}
        </p>
      )}
      <section className="mt-9 flex flex-col gap-3">
        <SectionHead>Current plan</SectionHead>
        <Panel>
          <Line
            testId="plan-current"
            label={<span className="font-medium">{current?.name ?? billing.plan}</span>}
            hint={
              sub
                ? `${trying ? 'Free trial, then ' : ''}${priceOf(current ?? PLANS[0]!, sub.period)} a ${sub.period}${renews ? (ending ? ` · cancelled, ends ${renews}` : trying ? ` from ${renews}` : ` · renews ${renews}`) : ''}`
                : (current?.month ?? 0) === 0
                  ? 'No charge.'
                  : 'No charge: this workspace was given this plan.'
            }
          >
            {pays && sub?.manage && (
              <button
                data-testid="plan-manage"
                disabled={answering !== null}
                className={pill}
                style={quietLook}
                onClick={() => void press('portal')}
              >
                {answering === 'portal' ? 'Opening…' : 'Manage billing'}
              </button>
            )}
          </Line>
          {sub?.status === 'past_due' && (
            <>
              <Hairline inset={16} />
              <Line
                testId="plan-past-due"
                label={<span className="text-danger">The last payment didn’t go through</span>}
                hint="It will be tried again. Update your card in Manage billing to keep the plan."
              />
            </>
          )}
          {(ending || next) && (
            <>
              <Hairline inset={16} />
              <Line
                testId="plan-ending"
                label={
                  ending
                    ? `Moves to Free${renews ? ` on ${renews}` : ''}`
                    : `Moves to ${planNamed(next!.plan)?.name ?? next!.plan}, ${next!.period === 'year' ? 'yearly' : 'monthly'}${renews ? `, on ${renews}` : ''}`
                }
                hint={`Until then everything in ${current?.name ?? billing.plan} stays on.`}
              >
                {sub?.manage && (
                  <button
                    data-testid="plan-keep"
                    disabled={answering !== null}
                    className={pill}
                    style={quietLook}
                    onClick={() => void press('keep')}
                  >
                    {answering === 'keep' ? 'Saving…' : `Keep ${current?.name ?? 'this plan'}`}
                  </button>
                )}
              </Line>
            </>
          )}
          <Hairline inset={16} />
          <Line
            label="People"
            hint={
              billing.usage.held > billing.usage.people
                ? `${billing.usage.held - billing.usage.people} invitation${billing.usage.held - billing.usage.people === 1 ? '' : 's'} waiting, counted`
                : undefined
            }
          >
            <span className="text-sm text-ink-2" data-testid="plan-people">
              {billing.usage.held}
              {billing.usage.people_max === null ? ' · no limit' : ` of ${billing.usage.people_max}`}
            </span>
            <Meter used={billing.usage.held} most={billing.usage.people_max} />
          </Line>
          <Hairline inset={16} />
          <Line label="Storage">
            <span className="text-sm text-ink-2" data-testid="plan-storage">
              {size(billing.usage.bytes)}
              {billing.usage.bytes_max === null ? '' : ` of ${size(billing.usage.bytes_max)}`}
            </span>
            <Meter used={billing.usage.bytes} most={billing.usage.bytes_max} />
          </Line>
        </Panel>
      </section>

      {billing.requests && (
        <section className="mt-9 flex flex-col gap-3" data-testid="plan-requests">
          <SectionHead>Upgrade requests</SectionHead>
          <p className="text-sm leading-[1.5] text-ink-3">
            You own this server, so workspaces’ requests for a higher plan come to you. Approving one moves that workspace to the plan at
            once.
          </p>
          <Panel>
            {billing.requests.length === 0 && <Line testId="plan-requests-none" label="No requests are waiting" />}
            {billing.requests.map((r, i) => (
              <div key={r.id} className="contents" data-testid={`plan-request-${r.workspace.slug}`}>
                {i > 0 && <Hairline inset={16} />}
                <Line
                  label={
                    <span className="flex flex-wrap items-baseline gap-2">
                      <span className="font-medium">{r.workspace.name}</span>
                      <span className="text-ink-2">
                        {planNamed(r.workspace.plan)?.name ?? r.workspace.plan} → {planNamed(r.plan)?.name ?? r.plan},{' '}
                        {r.period === 'year' ? 'yearly' : 'monthly'}
                      </span>
                    </span>
                  }
                  hint={`Asked by ${r.asked_by.name ?? 'somebody'}${r.asked_by.email ? ` (${r.asked_by.email})` : ''} on ${day(r.asked_at)} · ${r.workspace.people} ${r.workspace.people === 1 ? 'person' : 'people'}`}
                >
                  <button
                    data-testid={`plan-decline-${r.workspace.slug}`}
                    disabled={answering !== null}
                    className={pill}
                    style={quietLook}
                    onClick={() => void answer(r.id, false)}
                  >
                    Decline
                  </button>
                  <button
                    data-testid={`plan-approve-${r.workspace.slug}`}
                    disabled={answering !== null}
                    className={pill}
                    style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
                    onClick={() => void answer(r.id, true)}
                  >
                    {answering === r.id ? 'Saving…' : 'Approve'}
                  </button>
                </Line>
              </div>
            ))}
          </Panel>
        </section>
      )}

      <section className="mt-9 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SectionHead>Change plan</SectionHead>
          <span className="ml-auto inline-flex gap-1 rounded-full p-1" style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}>
            {(['month', 'year'] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={period === p}
                data-testid={`plan-period-${p}`}
                onClick={() => setPeriod(p)}
                className="h-7 cursor-pointer rounded-full px-3 text-sm font-medium"
                style={period === p ? { background: 'var(--accent)', color: 'var(--on-accent)' } : { color: 'var(--ink-2)' }}
              >
                {p === 'month' ? 'Monthly' : 'Yearly'}
              </button>
            ))}
          </span>
        </div>
        {billing.mode === 'test' && (
          <p className="text-sm leading-[1.5] text-ink-3" data-testid="plan-test-mode">
            {billing.requests
              ? 'You own this server, so changing this workspace’s plan takes effect at once and nobody is charged.'
              : 'Billing is in test mode: changing the plan takes effect at once and nobody is charged.'}
          </p>
        )}
        {asks && (
          <p className="text-sm leading-[1.5] text-ink-3" data-testid="plan-approval">
            {waiting
              ? `You asked for ${planNamed(waiting.plan)?.name ?? waiting.plan} on ${day(waiting.asked_at)}. It is waiting for approval, and you’ll get an email when it is answered.`
              : 'Upgrades are approved by CrewMind: request a plan and you’ll get an email when it is on. Moving down takes effect at once.'}
          </p>
        )}
        {pays && (
          <p className="text-sm leading-[1.5] text-ink-3" data-testid="plan-paddle">
            {billing.sandbox && <strong className="font-medium text-ink-2">Test payments: no real money moves. </strong>}
            {!sub && `Your first paid plan starts with ${TRIAL_DAYS} days free. `}
            {trying && 'Until your trial ends, changing plan takes effect at once and charges nothing. '}
            Payments are taken by our online reseller, which charges a local price in the UK, Ireland and Australia. The checkout shows the
            total with any sales tax before you pay. A higher plan starts at once and only the
            difference is charged. A lower plan, or cancelling, takes effect when the period you paid for ends.
          </p>
        )}
        {off && (
          <p className="text-sm leading-[1.5] text-ink-3" data-testid="plan-billing-off">
            Billing isn’t set up yet, so the plan can’t be changed here.
          </p>
        )}
        <Panel>
          {PLANS.map((p, i) => {
            const here = p.key === billing.plan
            /* The same plan by the other period is a change too. */
            const otherPeriod = here && !!sub && p.month > 0 && sub.period !== period
            const up = rankOf(p.key) > rankOf(billing.plan)
            const busy = moving === p.key
            return (
              <div key={p.key} className="contents" data-testid={`plan-row-${p.key}`}>
                {i > 0 && <Hairline inset={16} />}
                <Line
                  label={
                    <span className="flex flex-wrap items-baseline gap-2">
                      <span className="font-medium">{p.name}</span>
                      <span className="text-ink-2">
                        {priceOf(p, period)}
                        {p.month > 0 ? ` a ${period}` : ''}
                      </span>
                    </span>
                  }
                  hint={`${p.people} · ${p.storage}${p.key === 'solo' ? ' · no AI agents' : ' · AI agents'}`}
                >
                  {(ending && p.key === 'solo') || (next && next.plan === p.key && next.period === (p.month > 0 ? period : next.period)) ? (
                    <span className="text-sm text-ink-2" data-testid="plan-next">
                      From {renews ?? 'the next renewal'}
                    </span>
                  ) : here && !otherPeriod ? (
                    <span className="text-sm text-ink-3" data-testid="plan-here">
                      Current plan
                    </span>
                  ) : asks && waiting?.plan === p.key ? (
                    <>
                      <span className="text-sm text-ink-2" data-testid="plan-waiting">
                        Waiting for approval
                      </span>
                      <button
                        data-testid="plan-withdraw"
                        disabled={answering !== null}
                        className={pill}
                        style={quietLook}
                        onClick={() => void withdraw()}
                      >
                        Cancel request
                      </button>
                    </>
                  ) : asking === p.key ? (
                    <>
                      <span className="text-sm text-ink-2">
                        {pays && sub?.renews_at && (p.key === 'solo' || !trying)
                          ? p.key === 'solo'
                            ? `Cancel? ${current?.name ?? 'Your plan'} stays until ${renews}.`
                            : `Move to ${p.name} on ${renews}?`
                          : `Move down to ${p.name}?`}
                      </span>
                      <button className={pill} style={quietLook} onClick={() => setAsking(null)}>
                        {pays ? 'Go back' : 'Cancel'}
                      </button>
                      <button
                        data-testid={`plan-confirm-${p.key}`}
                        className={pill}
                        style={{ ...quietLook, color: 'var(--danger)' }}
                        onClick={() => void move(p.key)}
                      >
                        {pays && sub && p.key === 'solo' ? 'Cancel plan' : 'Downgrade'}
                      </button>
                    </>
                  ) : (
                    <button
                      data-testid={`plan-move-${p.key}`}
                      disabled={off || moving !== null}
                      className={pill}
                      style={up || otherPeriod ? { background: 'var(--accent)', color: 'var(--on-accent)' } : quietLook}
                      onClick={() => (up || otherPeriod ? void move(p.key) : setAsking(p.key))}
                    >
                      {busy
                        ? asks && up
                          ? 'Sending…'
                          : pays && !sub
                            ? 'Opening checkout…'
                            : 'Changing…'
                        : otherPeriod
                          ? `Switch to ${period === 'year' ? 'yearly' : 'monthly'}`
                          : up
                            ? asks
                              ? 'Request upgrade'
                              : 'Upgrade'
                            : pays && sub && p.key === 'solo'
                              ? 'Cancel plan'
                              : 'Downgrade'}
                    </button>
                  )}
                </Line>
              </div>
            )
          })}
        </Panel>
        {said && (
          <p role="alert" className="text-sm leading-[1.5] text-danger" data-testid="plan-said">
            {said}
          </p>
        )}
        <p className="text-sm leading-[1.5] text-ink-3">
          Moving down keeps everything you have. A plan that holds fewer people than the workspace has is refused
          {pays ? ', though you can always cancel' : ''}, and files over a lower plan’s storage stay, with no new ones taken until the
          workspace is under it. See{' '}
          <a href="/pricing" target="_blank" rel="noreferrer" className="underline underline-offset-4">
            pricing
          </a>
          .
        </p>
      </section>
    </div>
  )
}
