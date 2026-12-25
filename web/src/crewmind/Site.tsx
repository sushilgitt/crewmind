import { useEffect } from 'react'
import { DETAILS } from './details.js'

/*
 * The frame of CrewMind's public pages — pricing, the terms, the privacy
 * policy, the refund policy: a bar with the name and the ways in, the page,
 * and a foot that links them. Read by anybody, signed in or not; nothing here asks the
 * server anything.
 */
const link = 'text-base text-ink-2 hover:text-ink'

export function Site({ title, signedIn, children }: { title: string; signedIn: boolean; children: React.ReactNode }) {
  useEffect(() => {
    /* Dark, as the sign-in and sign-up screens beside these pages are. */
    document.documentElement.setAttribute('data-theme', 'dark')
    document.title = `${title} · ${DETAILS.product}`
  }, [title])
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink" data-testid="site">
      <header className="mx-auto flex w-full max-w-[1120px] items-center gap-6 px-6 py-5">
        <a href="/" className="flex items-center gap-2 text-lg font-semibold" style={{ letterSpacing: '-0.01em' }}>
          <img src="/landing/mark.svg" alt="" width={28} height={28} draggable={false} />
          {DETAILS.product}
        </a>
        <nav className="ml-auto flex items-center gap-5">
          <a href="/pricing" className={link}>
            Pricing
          </a>
          {signedIn ? (
            <a
              href="/"
              className="inline-flex h-9 items-center rounded-full px-4 text-base font-medium"
              style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
            >
              Open {DETAILS.product}
            </a>
          ) : (
            <>
              <a href="/signin" className={link} data-testid="site-signin">
                Sign in
              </a>
              <a
                href="/signup"
                data-testid="site-signup"
                className="inline-flex h-9 items-center rounded-full px-4 text-base font-medium"
                style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
              >
                Sign up
              </a>
            </>
          )}
        </nav>
      </header>
      <main className="mx-auto w-full max-w-[1120px] flex-1 px-6 pb-20 pt-8">{children}</main>
      <footer className="mx-auto flex w-full max-w-[1120px] flex-wrap items-start gap-x-6 gap-y-4 px-6 py-8 text-sm text-ink-3">
        <span className="flex flex-col gap-1" data-testid="site-company">
          <span>
            © {new Date().getFullYear()} {DETAILS.product}, property of {DETAILS.company}
          </span>
          <span>{DETAILS.address}</span>
          <span>
            Customer Care:{' '}
            <a href={`tel:${DETAILS.dial}`} className="hover:text-ink-2">
              {DETAILS.phone}
            </a>
            {DETAILS.email && (
              <>
                {' · '}
                <a href={`mailto:${DETAILS.email}`} className="hover:text-ink-2">
                  {DETAILS.email}
                </a>
              </>
            )}
          </span>
        </span>
        <span className="ml-auto flex flex-wrap gap-x-6 gap-y-2">
          <a href="/pricing" className="hover:text-ink-2">
            Pricing
          </a>
          <a href="/terms" className="hover:text-ink-2">
            Terms
          </a>
          <a href="/privacy" className="hover:text-ink-2">
            Privacy
          </a>
          <a href="/refunds" className="hover:text-ink-2">
            Refunds
          </a>
          <a href={DETAILS.source} className="hover:text-ink-2">
            Source code
          </a>
        </span>
      </footer>
    </div>
  )
}
