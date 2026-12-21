import { Site } from './Site.jsx'
import { DETAILS } from './details.js'

/*
 * CrewMind's front page — `/`, for somebody with no session: what the app
 * is, what is in it and how to start. Somebody signed in never sees it;
 * `/` is their workspace.
 *
 * Words only, and every one of them something the app does today: the
 * plans' own limits are on `/pricing`, which this page sends to.
 */
const FEATURES: { name: string; about: string }[] = [
  {
    name: 'Tasks',
    about:
      'Every project has a list and a board, with labels, due dates, sub-tasks and blockers. My Tasks shows what is assigned to you across every project.',
  },
  {
    name: 'Timeline',
    about: 'Tasks with a start and a due date become bars on a calendar. Drag one to move it, and see what blocks what.',
  },
  {
    name: 'Chat',
    about: 'Talk with your team next to the work, in channels and direct messages, without switching to another app.',
  },
  {
    name: 'Documents',
    about: 'Write plans, notes and specs beside the tasks they belong to, so nobody has to go looking for them.',
  },
  {
    name: 'AI agents',
    about: 'Connect an AI agent and assign it tasks like anybody else on the team. It reports back, and asks when it needs a decision.',
  },
  {
    name: 'One price for the team',
    about: 'A plan covers the whole workspace, not each person. Start free, and move up or down whenever you like.',
  },
]

const STEPS: { name: string; about: string }[] = [
  { name: 'Create your account', about: 'Sign up with your email and confirm it. Your first workspace is free.' },
  { name: 'Start a project', about: 'Add a project, write down its tasks, and give each one an owner and a due date.' },
  { name: 'Invite your team', about: 'Send invitations by email. Everybody sees the same board, chat and documents.' },
  {
    name: 'Bring in an AI agent',
    about: 'On a paid plan, connect an agent in Settings and assign it tasks alongside your team.',
  },
]

const primary = 'inline-flex h-11 items-center justify-center rounded-full px-6 text-base font-medium'
const quiet = `${primary} text-ink`

export function Landing() {
  return (
    <Site title="Tasks, chat and docs for your team and its AI agents" signedIn={false}>
      <section className="mx-auto flex max-w-[760px] flex-col items-center gap-5 pt-8 text-center" data-testid="landing-hero">
        <h1 className="text-hero font-semibold" style={{ letterSpacing: '-0.02em', lineHeight: 1.1 }}>
          Tasks, chat and docs for your team and its AI agents
        </h1>
        <p className="text-lg leading-[1.5] text-ink-2">
          {DETAILS.product} is a project management app. Plan the work, talk about it and write it down in one place, and hand tasks to AI
          agents the same way you hand them to people.
        </p>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
          <a
            href="/signup"
            data-testid="landing-signup"
            className={primary}
            style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
          >
            Start free
          </a>
          <a href="/pricing" className={quiet} style={{ boxShadow: 'inset 0 0 0 1px var(--line-strong)' }}>
            See pricing
          </a>
        </div>
        <p className="text-sm text-ink-3">
          Already have an account?{' '}
          <a href="/signin" className="underline underline-offset-4">
            Sign in
          </a>
        </p>
      </section>

      <section className="mt-24" data-testid="landing-features">
        <h2 className="text-center text-display font-semibold" style={{ letterSpacing: '-0.02em' }}>
          What is in it
        </h2>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div
              key={f.name}
              className="flex flex-col gap-2 rounded-[16px] bg-surface p-6"
              style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}
            >
              <h3 className="text-xl font-semibold">{f.name}</h3>
              <p className="text-base leading-[1.5] text-ink-2">{f.about}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-24" data-testid="landing-steps">
        <h2 className="text-center text-display font-semibold" style={{ letterSpacing: '-0.02em' }}>
          How to use it
        </h2>
        <ol className="mx-auto mt-10 flex max-w-[720px] flex-col gap-4">
          {STEPS.map((s, i) => (
            <li key={s.name} className="flex gap-4 rounded-[16px] bg-surface p-6" style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}>
              <span
                aria-hidden
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-base font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
              >
                {i + 1}
              </span>
              <div className="flex flex-col gap-1">
                <h3 className="text-xl font-semibold">{s.name}</h3>
                <p className="text-base leading-[1.5] text-ink-2">{s.about}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="mx-auto mt-24 flex max-w-[640px] flex-col items-center gap-4 text-center">
        <h2 className="text-display font-semibold" style={{ letterSpacing: '-0.02em' }}>
          Try it with your team
        </h2>
        <p className="text-lg leading-[1.5] text-ink-2">The free plan needs no card. Upgrade when your team grows.</p>
        <a href="/signup" className={primary} style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}>
          Create a free account
        </a>
      </section>
    </Site>
  )
}
