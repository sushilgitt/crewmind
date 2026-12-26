import { Site } from './Site.jsx'
import { PlanCards } from './PlanCards.jsx'
import { TRIAL_DAYS } from './plans.js'

/*
 * What CrewMind costs — `/pricing`, read by anybody.
 *
 * The four plans from `plans.ts`, by the month or by the year. Nothing is
 * bought here: the page sends somebody without an account to sign up, on
 * the free plan, and somebody with one to the app, where the workspace's
 * owner changes its plan in Settings.
 */
export function Pricing({ signedIn }: { signedIn: boolean }) {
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
      </div>

      <div className="mt-8">
        <PlanCards signedIn={signedIn} />
      </div>

      <p className="mx-auto mt-10 max-w-[640px] text-center text-sm leading-[1.6] text-ink-3">
        Prices are in US dollars, for a whole workspace rather than for each person. In the UK, Ireland and Australia the checkout shows and
        charges a local price in pounds, euros or Australian dollars. Your first paid plan starts with {TRIAL_DAYS} days free: a card is
        needed, and it is charged when they end unless you cancel before then. Every account starts on Free; a workspace’s owner
        changes its plan in Settings → Plan. Paid plans renew automatically every month or year until cancelled. See the{' '}
        <a href="/terms" className="underline underline-offset-4">
          terms
        </a>
        , the{' '}
        <a href="/refunds" className="underline underline-offset-4">
          refund policy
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
