import { useCallback, useEffect, useState } from 'react'
import { api, Refused } from '../data/api.js'
import { Hairline, Panel, SectionHead, quietLook } from '../ui/kit.jsx'
import { Line } from '../ui/WorkspaceSettings.jsx'
import { PLANS, planNamed, priceOf, rankOf, type Period, type PlanKey } from './plans.js'

/*
 * The workspace's plan, in its settings — its owner's.
 *
 * What the workspace is on and how much of it is used, then the four plans
 * with the press that moves to each: up, down, or back to Free. The server
 * decides (`crewmind/billing.ts`): it refuses a plan that holds fewer
 * people than the workspace has, and says so in words shown here.
 */
type Billing = {
  plan: string
  mode: 'test' | 'off'
  usage: { people: number; held: number; people_max: number | null; bytes: number; bytes_max: number | null }
  subscription: { plan: string; period: Period; status: string; renews_at: string | null; cancel_at_period_end: boolean } | null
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

  async function move(to: PlanKey) {
    setMoving(to)
    setAsking(null)
    setSaid(null)
    try {
      await api('/billing/plan', { method: 'POST', body: JSON.stringify({ plan: to, period }) })
      await load()
      /* What the plan allows changed: the shell reads who may do what again. */
      await onChanged?.()
    } catch (e) {
      setSaid(e instanceof Refused && e.message ? e.message : 'The plan couldn’t be changed. Try again.')
    } finally {
      setMoving(null)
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
  const renews = sub?.renews_at
    ? new Date(sub.renews_at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
    : null

  return (
    <div data-testid="plan-settings">
      <section className="mt-9 flex flex-col gap-3">
        <SectionHead>Current plan</SectionHead>
        <Panel>
          <Line
            testId="plan-current"
            label={<span className="font-medium">{current?.name ?? billing.plan}</span>}
            hint={
              sub
                ? `${priceOf(current ?? PLANS[0]!, sub.period)} a ${sub.period}${renews ? ` · renews ${renews}` : ''}`
                : (current?.month ?? 0) === 0
                  ? 'No charge.'
                  : 'No charge: this workspace was given this plan.'
            }
          />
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
            Billing is in test mode: changing the plan takes effect at once and nobody is charged.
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
                  {here && !otherPeriod ? (
                    <span className="text-sm text-ink-3" data-testid="plan-here">
                      Current plan
                    </span>
                  ) : asking === p.key ? (
                    <>
                      <span className="text-sm text-ink-2">Move down to {p.name}?</span>
                      <button className={pill} style={quietLook} onClick={() => setAsking(null)}>
                        Cancel
                      </button>
                      <button
                        data-testid={`plan-confirm-${p.key}`}
                        className={pill}
                        style={{ ...quietLook, color: 'var(--danger)' }}
                        onClick={() => void move(p.key)}
                      >
                        Downgrade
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
                        ? 'Changing…'
                        : otherPeriod
                          ? `Switch to ${period === 'year' ? 'yearly' : 'monthly'}`
                          : up
                            ? 'Upgrade'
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
          Moving down keeps everything you have. A plan that holds fewer people than the workspace has is refused, and files over a lower
          plan’s storage stay, with no new ones taken until the workspace is under it. See{' '}
          <a href="/pricing" target="_blank" rel="noreferrer" className="underline underline-offset-4">
            pricing
          </a>
          .
        </p>
      </section>
    </div>
  )
}
