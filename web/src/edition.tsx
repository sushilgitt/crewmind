import { lazy, Suspense } from 'react'
import type { WebEdition } from './editionShape.js'
import { AgentsLocked, FeedbackLocked, TokensLocked } from './crewmind/Locked.jsx'
import { Welcome } from './crewmind/Welcome.jsx'
import { planNamed } from './crewmind/plans.js'

/* The plan screen, fetched by whoever opens it: this file is read by the
   sign-in screens too, which have no use for it. */
const PlanScreen = lazy(() => import('./crewmind/Plan.jsx').then((m) => ({ default: m.Plan })))

/*
 * CrewMind: CrewMind's community edition with plans.
 *
 * What `crewmind/` holds is drawn through this file and nowhere else: the
 * workspace's plan in its settings, with the press that moves it up or
 * down; what the app says where the free plan holds agents back; and the
 * links to the terms and the privacy policy. The public pages are
 * `edition.front.tsx`. Everything else is as on a server of one's own.
 */
export const edition: WebEdition = {
  beforeApp: async () => false,
  returnTo: () => null,
  newWorkspaceCeiling: null,
  /* To its owner, in the switcher: the server says a plan to nobody else. */
  planOf: (w) => {
    const plan = (w as { plan?: string | null }).plan
    return plan ? (planNamed(plan)?.name ?? null) : null
  },
  BarUpgrade: null,
  InviteFull: null,
  /* Agents are a paid plan's: where `agent.use` is not given on the free
     plan, the tab says so, with the way to the plans for its owner. */
  agentsLocked: {
    when: (me) => {
      if (me.plan !== 'solo' || me.can?.includes('agent.use')) return null
      return me.can?.includes('workspace.billing') && me.workspace ? { to: `/${me.workspace.slug}/settings/plan` } : {}
    },
    Body: AgentsLocked,
  },
  FeedbackLocked,
  TokensLocked,
  MyTasksTop: Welcome,
  Plan: (props) => (
    <Suspense fallback={null}>
      <PlanScreen {...props} />
    </Suspense>
  ),
  /* None: your own server already has an address of its own. */
  Domain: null,
  settingsSays: null,
  trouble: () => null,
  auditLine: () => null,
  admin: null,
  settingsReads: () => [],
  vendor: null,
  /* The Mac app speaks to usetuff.com alone. */
  desktop: null,
  help: false,
  /* `/terms` and `/privacy` — `edition.front.tsx`. */
  legal: true,
  /* CrewMind asks nobody for a star: not in the sidebar, nor at the foot of Server settings. */
  star: false,
}
