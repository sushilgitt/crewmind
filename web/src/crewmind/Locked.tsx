/*
 * What the app says where the free plan holds something back — AI agents,
 * API tokens, a project's feedback page — in place of a control the server
 * would refuse. Small on purpose: these are drawn inside the app's own
 * windows and bring nothing with them.
 */

/** The workspace's plan screen, from the address the app is at: `/:ws/settings/plan`. */
function planAddress(): string | null {
  const slug = location.pathname.split('/')[1]
  return slug ? `/${slug}/settings/plan` : null
}

const way = 'inline-flex h-8 items-center self-start rounded-full px-4 text-sm font-medium'
const wayLook = { background: 'var(--accent)', color: 'var(--on-accent)' }

function Held({ what, owner, to, onSettings }: { what: string; owner: boolean; to?: string | null; onSettings?: () => void }) {
  return (
    <div className="flex flex-col gap-3 py-2" data-testid="plan-locked">
      <p className="text-base leading-[1.5] text-ink-2">
        {what} {owner ? 'Upgrade the workspace’s plan to turn this on.' : 'Ask the workspace’s owner to upgrade its plan.'}
      </p>
      {owner &&
        (onSettings ? (
          <button type="button" onClick={onSettings} className={`${way} cursor-pointer`} style={wayLook}>
            See plans
          </button>
        ) : to ? (
          <a href={to} className={way} style={wayLook}>
            See plans
          </a>
        ) : null)}
    </div>
  )
}

/** The agents tab of the plus, where agents are held back. */
export function AgentsLocked({ to }: { to?: string }) {
  return <Held what="AI agents are part of the paid plans." owner={Boolean(to)} to={to ?? null} />
}

/** Account → Tokens, where agents are held back. */
export function TokensLocked({ onSettings }: { onSettings?: () => void }) {
  return (
    <Held
      what="API tokens and connections are part of the paid plans."
      owner={Boolean(onSettings)}
      {...(onSettings ? { onSettings } : {})}
    />
  )
}

/** A project's feedback page, where the plan has none. */
export function FeedbackLocked({ owner }: { owner: boolean }) {
  return <Held what="A public feedback page is part of the paid plans." owner={owner} to={planAddress()} />
}
