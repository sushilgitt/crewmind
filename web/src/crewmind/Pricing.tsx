import { useState } from 'react'
import { Site } from './Site.jsx'
import { PLANS, priceOf, type Period } from './plans.js'
import { DETAILS } from './details.js'

/*
 * What CrewMind costs — `/pricing`, read by anybody.
 *
 * The four plans from `plans.ts`, by the month or by the year. Nothing is
 * bought here: the page sends somebody without an account to sign up, on
 * the free plan, and somebody with one to the app, where the workspace's
 * owner changes its plan in Settings.
 */
export function Pricing({ signedIn }: { signedIn: boolean }) {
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
    <Site title="Pricing" signedIn={signedIn}>
      <div className="mx-auto flex max-w-[640px] flex-col items-center gap-4 text-center">
        <h1 className="text-hero font-semibold" style={{ letterSpacing: '-0.02em', lineHeight: 1.1 }}>
          One price per workspace
        </h1>
        <p className="text-lg leading-[1.5] text-ink-2">
          Start free with one other person. Move up when your team grows or you want AI agents working beside you, and move down whenever
          you like.
        </p>
        <div className="mt-2 inline-flex gap-1 rounded-full p-1" style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}>
          {tab('month', 'Monthly')}
          {tab('year', 'Yearly · 2 months free')}
        </div>
      </div>

      <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="pricing-plans">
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
                <h2 className="text-xl font-semibold">{p.name}</h2>
                <p className="min-h-[40px] text-sm leading-[1.5] text-ink-3">{p.about}</p>
              </div>
              <p className="flex items-baseline gap-2">
                <span className="text-display font-semibold" style={{ letterSpacing: '-0.02em' }}>
                  {priceOf(p, period)}
                </span>
                {p.month > 0 && <span className="text-sm text-ink-3">{period === 'year' ? 'a year' : 'a month'}</span>}
              </p>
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

      <p className="mx-auto mt-10 max-w-[640px] text-center text-sm leading-[1.6] text-ink-3">
        Prices are in US dollars, for a whole workspace rather than for each person. Every account starts on Free; a workspace’s owner
        changes its plan in Settings → Plan. See the{' '}
        <a href="/terms" className="underline underline-offset-4">
          terms
        </a>{' '}
        and the{' '}
        <a href="/privacy" className="underline underline-offset-4">
          privacy policy
        </a>
        .
      </p>
    </Site>
  )
}
