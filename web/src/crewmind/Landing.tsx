import { Site } from './Site.jsx'
import { DETAILS } from './details.js'
import { PLANS, priceOf } from './plans.js'

/*
 * CrewMind's front page — `/`, for somebody with no session: what the app
 * is, what is in it and how to start. Somebody signed in never sees it;
 * `/` is their workspace.
 *
 * The pictures are the app itself, in its dark theme, on the sample
 * workspace (`web/public/landing/shots`), so nothing here shows a screen
 * the app does not have. The plans' limits are `/pricing`'s to say.
 */
const SHOT = { width: 2160, height: 1350 }

const TOUR: { tag: string; name: string; about: string; points: string[]; shot: string; alt: string }[] = [
  {
    tag: 'Timeline',
    name: 'See the whole plan on one screen',
    about:
      'Tasks with dates line up on a timeline, grouped by stage, with today marked. Drag to reschedule instead of editing dates one by one.',
    points: ['List, board and timeline of the same tasks', 'Due dates and deadlines at a glance', 'See what is blocking what'],
    shot: 'timeline',
    alt: 'A project’s tasks on a timeline, grouped into Backlog, Todo, In Progress and Done, with today’s line drawn through.',
  },
  {
    tag: 'Chat',
    name: 'Talk where the work is',
    about:
      'Every project has its own channels, next to its tasks and files. Direct messages are one click away, so the conversation stays with the work.',
    points: ['Channels for each project', 'Direct messages', 'Mention people, tasks and documents'],
    shot: 'chat',
    alt: 'A project channel with four people discussing a design task.',
  },
  {
    tag: 'AI agents',
    name: 'Agents work beside your team',
    about:
      'Connect an AI agent and it shows up in the workspace like a teammate. Assign it a task, and it reports back or asks when it needs a decision.',
    points: ['Agents listed next to people', 'Assign tasks to an agent', 'You decide what each agent can do'],
    shot: 'people',
    alt: 'The People & Agents screen: four people and one AI agent, with one person’s statistics open.',
  },
  {
    tag: 'My Tasks',
    name: 'Know what is on your plate',
    about:
      'One screen gathers everything assigned to you across every project, with what is open, what is overdue and how your weeks have gone.',
    points: ['Everything assigned to you, in one list', 'Open, overdue and finished counts', 'A year of activity at a glance'],
    shot: 'my-tasks',
    alt: 'My Tasks: counts of open and overdue tasks, an activity chart and the list of assigned tasks.',
  },
]

const MORE: { name: string; about: string }[] = [
  { name: 'Calendar', about: 'Every due date of a project on a month view.' },
  { name: 'Files', about: 'Keep a project’s files with its tasks and chat.' },
  { name: 'Announcements', about: 'Tell the whole project something once.' },
  { name: 'Reports', about: 'See how work is moving across the workspace.' },
  { name: 'Search', about: 'Find any task, document or person from one box.' },
  { name: 'Activity', about: 'A record of who changed what, and when.' },
]

const STEPS: { name: string; about: string }[] = [
  { name: 'Create your account', about: 'Sign up with your email and confirm it. Your first workspace is free.' },
  { name: 'Start a project', about: 'Add a project, write down its tasks, and give each an owner and a due date.' },
  { name: 'Invite your team', about: 'Send invitations by email. Everybody sees the same board, chat and documents.' },
  { name: 'Bring in an AI agent', about: 'On a paid plan, connect an agent in Settings and assign it tasks.' },
]

const ACCENT = { background: 'var(--accent)', color: 'var(--on-accent)' }
const RING = { boxShadow: 'inset 0 0 0 1px var(--line)' }
const button = 'inline-flex h-12 items-center justify-center rounded-full px-7 text-base font-medium'
const tight = { letterSpacing: '-0.02em' }
/* Blue into violet: the one place the page spends colour on words. */
const SHINE = {
  backgroundImage: 'linear-gradient(90deg, #5aa9ff 0%, #a78bfa 100%)',
  WebkitBackgroundClip: 'text',
  backgroundClip: 'text',
  color: 'transparent',
} as const

/** A screen of the app, in a window's frame. */
function Shot({ name, alt, eager = false }: { name: string; alt: string; eager?: boolean }) {
  return (
    <div
      className="overflow-hidden rounded-[14px] bg-surface"
      style={{ boxShadow: '0 0 0 1px rgb(255 255 255 / 0.1), 0 30px 80px -20px rgb(0 0 0 / 0.8)' }}
    >
      <div className="flex h-8 items-center gap-1.5 px-3" style={{ borderBottom: '1px solid rgb(255 255 255 / 0.08)' }} aria-hidden>
        {['#ff5f57', '#febc2e', '#28c840'].map((c) => (
          <span key={c} className="h-2.5 w-2.5 rounded-full" style={{ background: c, opacity: 0.85 }} />
        ))}
      </div>
      <img
        src={`/landing/shots/${name}.jpg`}
        alt={alt}
        width={SHOT.width}
        height={SHOT.height}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        draggable={false}
        className="block h-auto w-full"
      />
    </div>
  )
}

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="inline-flex h-7 items-center self-start rounded-full px-3 text-sm font-medium"
      style={{ background: 'rgb(90 169 255 / 0.12)', color: '#7db8ff', boxShadow: 'inset 0 0 0 1px rgb(90 169 255 / 0.25)' }}
    >
      {children}
    </span>
  )
}

export function Landing() {
  return (
    <Site title="Tasks, chat and docs for your team and its AI agents" signedIn={false}>
      {/* The glow behind the top of the page; clipped, so it never widens it. */}
      <div className="relative">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-40 -z-0 h-[720px] overflow-hidden">
          <div
            className="mx-auto h-full w-[1100px] max-w-full"
            style={{
              background: 'radial-gradient(closest-side, rgb(0 122 255 / 0.28), rgb(124 58 237 / 0.12) 55%, transparent 75%)',
              filter: 'blur(20px)',
            }}
          />
        </div>

        <section className="relative mx-auto flex max-w-[860px] flex-col items-center gap-6 pt-10 text-center" data-testid="landing-hero">
          <span
            className="inline-flex h-8 items-center gap-2 rounded-full px-4 text-sm text-ink-2"
            style={{ background: 'rgb(255 255 255 / 0.05)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / 0.12)' }}
          >
            <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: '#34d399' }} />
            Project management for teams and their AI agents
          </span>
          <h1 className="font-semibold" style={{ ...tight, fontSize: 'clamp(40px, 6.4vw, 68px)', lineHeight: 1.05 }}>
            Tasks, chat and docs.
            <br />
            <span style={SHINE}>One place for the whole crew.</span>
          </h1>
          <p className="max-w-[640px] text-ink-2" style={{ fontSize: 'clamp(17px, 2vw, 20px)', lineHeight: 1.5 }}>
            {DETAILS.product} keeps your team’s plans, conversations and documents together, and lets you hand tasks to AI agents the same
            way you hand them to people.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <a href="/signup" data-testid="landing-signup" className={button} style={ACCENT}>
              Start free
            </a>
            <a href="/pricing" className={`${button} text-ink`} style={{ boxShadow: 'inset 0 0 0 1px var(--line-strong)' }}>
              See pricing
            </a>
          </div>
          <p className="text-sm text-ink-3">
            Free for two people · No card needed ·{' '}
            <a href="/signin" className="underline underline-offset-4">
              Sign in
            </a>
          </p>
        </section>

        <div className="relative mt-14" data-testid="landing-shot">
          <Shot name="board" alt="A project’s board with Backlog, Todo and In Progress columns of task cards." eager />
        </div>
      </div>

      <section className="mt-28 flex flex-col gap-24" data-testid="landing-features">
        {TOUR.map((t, i) => (
          <div key={t.tag} className="grid items-center gap-10 lg:grid-cols-12">
            <div className={`flex flex-col gap-4 lg:col-span-5 ${i % 2 ? 'lg:order-2' : ''}`}>
              <Tag>{t.tag}</Tag>
              <h2 className="text-display font-semibold" style={{ ...tight, lineHeight: 1.15 }}>
                {t.name}
              </h2>
              <p className="text-lg leading-[1.55] text-ink-2">{t.about}</p>
              <ul className="mt-1 flex flex-col gap-2 text-base text-ink-2">
                {t.points.map((p) => (
                  <li key={p} className="flex gap-2">
                    <span aria-hidden style={{ color: '#5aa9ff' }}>
                      ✓
                    </span>
                    <span>{p}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="lg:col-span-7">
              <Shot name={t.shot} alt={t.alt} />
            </div>
          </div>
        ))}
      </section>

      <section className="mt-28" data-testid="landing-more">
        <h2 className="text-center text-display font-semibold" style={tight}>
          And the rest of what a team needs
        </h2>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {MORE.map((f) => (
            <div key={f.name} className="flex flex-col gap-1.5 rounded-[16px] bg-surface p-6" style={RING}>
              <h3 className="text-xl font-semibold">{f.name}</h3>
              <p className="text-base leading-[1.5] text-ink-2">{f.about}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-28" data-testid="landing-steps">
        <h2 className="text-center text-display font-semibold" style={tight}>
          Up and running in four steps
        </h2>
        <ol className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.name} className="flex flex-col gap-3 rounded-[16px] bg-surface p-6" style={RING}>
              <span
                aria-hidden
                className="flex h-9 w-9 items-center justify-center rounded-full text-base font-semibold"
                style={{ backgroundImage: 'linear-gradient(135deg, #007aff, #7c3aed)', color: '#fff' }}
              >
                {i + 1}
              </span>
              <h3 className="text-xl font-semibold">{s.name}</h3>
              <p className="text-base leading-[1.5] text-ink-2">{s.about}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-28" data-testid="landing-plans">
        <div className="mx-auto flex max-w-[640px] flex-col items-center gap-3 text-center">
          <h2 className="text-display font-semibold" style={tight}>
            One price for the whole workspace
          </h2>
          <p className="text-lg leading-[1.5] text-ink-2">Not per person. Start free, and move up or down whenever you like.</p>
        </div>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PLANS.map((p) => (
            <a
              key={p.key}
              href="/pricing"
              className="flex flex-col gap-2 rounded-[16px] bg-surface p-6"
              style={{ boxShadow: p.key === 'team' ? 'inset 0 0 0 2px var(--accent)' : 'inset 0 0 0 1px var(--line)' }}
            >
              <span className="text-xl font-semibold">{p.name}</span>
              <span className="flex items-baseline gap-2">
                <span className="text-display font-semibold" style={tight}>
                  {priceOf(p, 'month')}
                </span>
                {p.month > 0 && <span className="text-sm text-ink-3">a month</span>}
              </span>
              <span className="text-base text-ink-2">{p.people}</span>
            </a>
          ))}
        </div>
      </section>

      <section
        className="mt-28 flex flex-col items-center gap-5 rounded-[24px] px-6 py-16 text-center"
        style={{
          backgroundImage: 'linear-gradient(135deg, rgb(0 122 255 / 0.22), rgb(124 58 237 / 0.22))',
          boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / 0.12)',
        }}
      >
        <h2 className="font-semibold" style={{ ...tight, fontSize: 'clamp(30px, 4.4vw, 44px)', lineHeight: 1.1 }}>
          Bring your crew together
        </h2>
        <p className="max-w-[520px] text-lg leading-[1.5] text-ink-2">
          Create a workspace in a minute. The free plan needs no card, and you can upgrade when your team grows.
        </p>
        <a href="/signup" className={button} style={ACCENT}>
          Create a free account
        </a>
      </section>
    </Site>
  )
}
