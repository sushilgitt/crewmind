import { useEffect, useState } from 'react'
import type { RunnerPresence } from '@tracker/shared-schema'
import { AGENTS as W } from '../words/agents.js'
import { ago } from './taskDetail/runs.jsx'
import { edition } from '../edition.jsx'
import { Button } from './kit.jsx'
import { cliName } from '../data/clis.js'
import { installHelp, offeredNames, reinstall } from './agentCli.js'

export { cliName }

/**
 * An agent reached by runner. The command that
 * starts the runner on its connector's computer, and what its last hello
 * said: on air, or not connected and when it was last seen, with the CLIs
 * it found and the command that updates one too old to run.
 */

/**
 * The runner's own command: this server, and the agent's token or a place
 * for it — in `TUFF_TOKEN`, not `--token`, since every program on the
 * computer can read a command line and the shell keeps it in its history.
 * With `install`, the runner writes the token to a file only its owner can
 * read and starts at every sign-in.
 */
export const runnerCommand = (token?: string, install = false) =>
  `TUFF_TOKEN=${token ?? '<token>'} npx -y @usetuff/runner${install ? ' install' : ''} --server ${location.origin}`

/** How a CLI too old to run is brought up to date. */
const UPDATE: Record<string, string> = { claude: 'claude update', codex: 'npm install -g @openai/codex@latest' }

/** A command to copy, as the setup's blocks are. */
export function CopyLine({ label, text, testId }: { label: string; text: string; testId: string }) {
  const [copied, setCopied] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text is a new copy to make, so the tick goes
  useEffect(() => setCopied(false), [text])
  return (
    <div className="flex flex-col gap-1 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="leading-5 text-ink-3">{label}</span>
        <button
          type="button"
          data-testid={`${testId}-copy`}
          onClick={() => {
            void navigator.clipboard
              .writeText(text)
              .then(() => setCopied(true))
              .catch(() => {})
          }}
          className="shrink-0 text-sm font-medium text-accent"
        >
          {copied ? W.copied : W.copy}
        </button>
      </div>
      <pre
        data-testid={testId}
        className="overflow-auto rounded-[var(--r-row)] p-3 text-xs leading-4 whitespace-pre-wrap break-all bg-sunken text-ink"
      >
        {text}
      </pre>
    </div>
  )
}

/**
 * How often the agent's page asks again while it shows the line, so it
 * moves from Connected to Not connected without a reload. Thirty seconds,
 * a runner's own hello; a browser test shortens it by setting
 * `window.tuffRunnerAgainMs` before the page loads, rather than waiting on
 * a clock.
 */
export function runnerAgainMs(): number {
  const set = Number((globalThis as { tuffRunnerAgainMs?: unknown }).tuffRunnerAgainMs)
  return Number.isFinite(set) && set > 0 ? set : 30_000
}

/**
 * The line that says whether its runner is there: *Connected · MacBook-Pro
 * · Claude Code 2.1.332* within ninety seconds of its last hello and until
 * it says goodbye, *Not connected · last seen 3 hours ago* after, and under
 * it a CLI too old to run with the command that updates it.
 */
/**
 * The CLI the line names: the one the agent is set to run, as its runner
 * found it — not the first the runner found, which named Claude Code on an
 * agent set to Grok Build. One the runner did not find is named without a
 * version; the CLI picker says how to install it.
 */
export function runnerCli(
  clis: readonly { name: string; version?: string | null | undefined; outdated?: boolean | undefined }[],
  chosen?: string | null,
): string | null {
  if (chosen) {
    const c = clis.find((x) => x.name === chosen)
    return [cliName(chosen), c?.version].filter(Boolean).join(' ')
  }
  const usable = clis.find((c) => !c.outdated) ?? clis[0] ?? null
  return usable ? [cliName(usable.name), usable.version].filter(Boolean).join(' ') : null
}

export function RunnerStatus({ runner, cli: chosen }: { runner: RunnerPresence | null | undefined; cli?: string | null | undefined }) {
  if (!runner) {
    return (
      <p data-runner-status="never" className="text-sm leading-5 text-ink-3">
        {W.runnerNever}
      </p>
    )
  }
  const cli = runnerCli(runner.clis, chosen)
  /* One there that won't start is said so with its fix, not as too old. */
  const old = runner.clis.filter((c) => c.outdated && !c.broken)
  const broken = runner.clis.filter((c) => c.broken)
  return (
    <div className="flex flex-col gap-2">
      <p data-runner-status={runner.on_air ? 'on' : 'off'} className="flex items-center gap-2 text-sm leading-5 text-ink-2">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ background: runner.on_air ? 'var(--tint-3)' : 'var(--ink-3)' }}
        />
        <span className="min-w-px truncate">{runner.on_air ? W.runnerOnAir(runner.machine, cli) : W.runnerOff(ago(runner.last_seen))}</span>
      </p>
      {/* A presence is a hello, and a hello follows the runner's first search for the CLIs:
          an empty list here is a finished search that found none, never one not made yet. */}
      {runner.clis.length === 0 && (
        <p data-runner-no-cli className="text-sm leading-5 text-ink-3">
          {W.runnerNoCli(offeredNames())}
          {edition.help && (
            <>
              {' '}
              <a href={installHelp()} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                {W.runnerNoCliHelp}
              </a>
            </>
          )}
        </p>
      )}
      {broken.map((c) => (
        <div key={c.name} data-runner-broken={c.name} className="flex flex-col gap-1">
          <CopyLine label={W.runnerBroken(cliName(c.name))} text={reinstall(c.name, c.path)} testId={`runner-reinstall-${c.name}`} />
        </div>
      ))}
      {old.map((c) => (
        <div key={c.name} data-runner-outdated={c.name} className="flex flex-col gap-1">
          <CopyLine
            label={W.runnerOutdated(cliName(c.name))}
            text={UPDATE[c.name] ?? `${c.name} update`}
            testId={`runner-update-${c.name}`}
          />
        </div>
      ))}
    </div>
  )
}

/**
 * On the agent's page, for whoever manages it: the line, whether it runs
 * on this Mac when the page is the Mac app's,
 * and the command with a place for the token — and, beside it, **New
 * token**, the header's own dialog, since a token is shown once and the
 * command is no use without it.
 */
export function RunnerSetup({
  runner,
  agentId,
  cli,
  onNewToken,
  onStopped,
}: {
  runner: RunnerPresence | null | undefined
  agentId: string
  /** The CLI the agent is set to run, which the lines name. */
  cli?: string | null | undefined
  /** Opens the New token dialog; absent, no button. */
  onNewToken?: (() => void) | undefined
  /** Stop running here went through: the page reads the agent again. */
  onStopped?: (() => void) | undefined
}) {
  const Here = edition.desktop?.RunningHere
  return (
    <div data-runner-setup className="flex flex-col gap-4">
      {Here ? (
        <Here
          agentId={agentId}
          cli={cli}
          runner={runner}
          status={<RunnerStatus runner={runner} cli={cli} />}
          {...(onStopped ? { onStopped } : {})}
        />
      ) : (
        <RunnerStatus runner={runner} cli={cli} />
      )}
      <div className="flex items-center justify-between gap-4">
        <p data-runner-token-once className="text-sm leading-5 text-ink-3">
          {W.runnerTokenOnce}
        </p>
        {onNewToken && (
          <Button data-testid="runner-new-token" onClick={onNewToken}>
            {W.newToken}
          </Button>
        )}
      </div>
      <CopyLine label={W.runnerCommand} text={runnerCommand()} testId="runner-command" />
      <CopyLine label={W.runnerService} text={runnerCommand(undefined, true)} testId="runner-install" />
    </div>
  )
}

/**
 * Wherever the page holds a runner agent's token — connected a moment ago,
 * or a new token made: **Run on this Mac** in the Mac app, which hands the
 * token to the app on that press and no other, and the commands that start
 * it from a terminal, with the token in them.
 */
export function RunnerWithToken({
  agentId,
  name,
  token,
  cli,
  onCliChanged,
}: {
  agentId: string
  name: string
  token: string
  /** The CLI the agent is set to run: once it runs on this Mac, the card picks it again. */
  cli?: string | null | undefined
  onCliChanged?: (() => void) | undefined
}) {
  const RunHere = edition.desktop?.RunHere
  return (
    <div className="flex flex-col gap-3">
      {RunHere && <RunHere agentId={agentId} name={name} token={token} cli={cli} onCliChanged={onCliChanged} />}
      <CopyLine label={W.runnerCommand} text={runnerCommand(token)} testId="runner-command" />
      <CopyLine label={W.runnerService} text={runnerCommand(token, true)} testId="runner-install" />
    </div>
  )
}
