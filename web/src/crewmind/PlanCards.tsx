import { useState } from 'react'
import { PLANS, TRIAL_DAYS, priceOf, type Period } from './plans.js'
import { DETAILS } from './details.js'

/*
 * The four plans as cards, by the month or by the year — the one drawing of
 * them, on `/pricing` and on the front page, so the two never disagree.
 * Nothing is bought here: a card sends somebody without an account to sign
 * up, and somebody with one to the app.
 */
export function PlanCards({ signedIn }: { signedIn: boolean }) {
  const [period, setPeriod] = useState<Period>('month')
  const tab = (p: Period, label: string) => (
    <button
      type="button"
      aria-pressed={period === p}
      data-testid={`pricing-${p}`}
      onClick={() => setPeriod(p)}
      className="h-8 cursor-pointer rounded-full px-4 text-sm font-medium"
      style={period === p ? { background: 'var(--accent)', color: 'var(--on-accent)' } : { color: 'var(--ink-2)' }}
    >
      {label}
    </button>
  )
  return (
    <>
      <div className="flex justify-center">
        <div className="inline-flex gap-1 rounded-full p-1" style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}>
          {tab('month', 'Monthly')}
          {tab('year', 'Yearly · 2 months free')}
        </div>
      </div>

      <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="pricing-plans">
        {PLANS.map((p) => {
          const featured = p.key === 'team'
          return (
            <section
              key={p.key}
              data-testid={`pricing-plan-${p.key}`}
              className="flex flex-col gap-4 rounded-[16px] bg-surface p-6"
              style={{ boxShadow: featured ? 'inset 0 0 0 2px var(--accent)' : 'inset 0 0 0 1px var(--line)' }}
            >
              <div className="flex flex-col gap-1">
                <h3 className="text-xl font-semibold">{p.name}</h3>
                <p className="min-h-[40px] text-sm leading-[1.5] text-ink-3">{p.about}</p>
              </div>
              <p className="flex items-baseline gap-2">
                <span className="text-display font-semibold" style={{ letterSpacing: '-0.02em' }}>
                  {priceOf(p, period)}
                </span>
                {p.month > 0 && <span className="text-sm text-ink-3">{period === 'year' ? 'a year' : 'a month'}</span>}
              </p>
              <p className="-mt-2 text-sm text-ink-3">{p.month > 0 ? `${TRIAL_DAYS} days free on your first paid plan` : 'Free for as long as you like'}</p>
              <a
                href={signedIn ? '/' : '/signup'}
                className="inline-flex h-10 items-center justify-center rounded-full text-base font-medium"
                style={
                  featured
                    ? { background: 'var(--accent)', color: 'var(--on-accent)' }
                    : { boxShadow: 'inset 0 0 0 1px var(--line-strong)', color: 'var(--ink)' }
                }
              >
                {signedIn ? `Open ${DETAILS.product}` : p.month === 0 ? 'Start free' : 'Get started'}
              </a>
              <ul className="flex flex-col gap-2 text-base leading-[1.4] text-ink-2">
                {[p.people, p.storage, ...p.points].map((line) => (
                  <li key={line} className="flex gap-2">
                    <span aria-hidden className="text-accent">
                      ✓
                    </span>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </>
  )
}
