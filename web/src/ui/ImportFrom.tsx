import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../data/api.js'
import { ahead, known } from '../data/ahead.js'
import { fromFile, IMPORTS, type Import, type Source } from '../data/imports.js'
import { IMPORT_FROM as W } from '../words/importFrom.js'
import { Report } from './import/Report.jsx'
import { SOURCES } from './import/sources.js'
import { Button, Hairline, Panel, SectionHead, Segments } from './kit.jsx'

/**
 * Bringing work across from another product, in the workspace's settings.
 *
 * The pill picks where from, and that source's panel starts it
 * (`import/sources.ts`). Below, every import still running and the last
 * that ended: how far each has got, what it brought and left behind, Stop
 * under a running one and Go on under one that failed. An import read
 * from a file keeps its panel while it runs — this page is what sends it,
 * and a paused one is gone on with by choosing its file again.
 */
export function ImportFrom({ onChanged }: { onChanged: () => Promise<void> | void }) {
  const [imports, setImports] = useState<Import[]>(() => known<{ imports: Import[] }>(IMPORTS)?.imports ?? [])
  const [source, setSource] = useState<Source>('linear')
  const [again, setAgain] = useState<Import | null>(null)

  /* What the sidebar has to hear: a project made for a team, and an import
     that ended. The worker makes them in another process, whose news does
     not reach this page's socket, so the page says it when it sees it. */
  const seen = useRef<string>('')
  const load = useCallback(async () => {
    const next = (await ahead<{ imports: Import[] }>(IMPORTS, true)).imports
    setImports(next)
    const now = next
      .map(
        (i) =>
          `${i.id}:${i.state}:${Object.values(i.progress)
            .map((p) => p.project_id ?? '')
            .join(',')}`,
      )
      .join('|')
    if (seen.current && seen.current !== now) void onChanged()
    seen.current = now
  }, [onChanged])
  useEffect(() => void load().catch(() => {}), [load])

  /* While one runs, how far it has got, every few seconds. */
  const running = imports.find((i) => i.state === 'running') ?? null
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => void load().catch(() => {}), 3000)
    return () => clearInterval(t)
  }, [running, load])
  /* A file import running is this page's to send, or to go on with. */
  /* A file import of this person's running is this page's to send, or to go
     on with; one somebody else started is only shown, with Stop. */
  const runningFile = running && fromFile(running.source) && running.mine !== false ? running : null
  const shown = runningFile?.source ?? source
  const entry = SOURCES.find((s) => s.key === shown)
  const Shown = entry?.panel
  return (
    <section data-testid="import-from" className="mt-9 flex flex-col gap-3">
      <SectionHead>{W.head}</SectionHead>
      <Panel>
        {!running && (
          <div className="px-4 pt-3">
            <Segments<Source>
              items={SOURCES.map((s) => ({ key: s.key, label: s.label, testId: `import-${s.key}` }))}
              value={source}
              onPick={(next) => {
                setSource(next)
                setAgain(null)
              }}
            />
          </div>
        )}
        {Shown && (!running || runningFile) && (
          <Shown
            /* A source of its own each: what was typed for one is not left in another. */
            key={`${shown}:${again?.id ?? ''}`}
            source={shown}
            again={again?.source === shown ? again : null}
            running={runningFile}
            onStarted={async () => {
              setAgain(null)
              await load()
            }}
          />
        )}
        {/* Every one still running, and the last that ended. */}
        {imports
          .filter((i, at) => i.state === 'running' || at === 0)
          .map((i) => (
            <div key={i.id}>
              <Hairline inset={16} />
              {i.mine === false && <div className="px-4 pt-3 text-sm text-ink-3">{W.someoneElses}</div>}
              {i.teams.map((t) => {
                const p = i.progress[t.id]
                /* How far, as a bar: brought and being read against the
                 product's count — Linear's takes in its archive, so it is a
                 ceiling. */
                const moving = i.state === 'running' && !p?.done && !i.paused
                const share = p?.done ? 1 : Math.min(1, ((p?.issues ?? 0) + (p?.reading ?? 0)) / Math.max(t.issues, 1))
                return (
                  <div
                    key={t.id}
                    data-testid={`import-progress-${t.id}`}
                    className="flex min-h-[44px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2"
                  >
                    <span className="min-w-px flex-1 truncate text-base text-ink">{t.name}</span>
                    {/* Brought, not "of": Linear's count of a team's issues
                      takes in what it has archived, which is not brought. */}
                    <span className="text-sm tabular-nums" style={{ color: i.state === 'failed' ? 'var(--danger)' : 'var(--ink-3)' }}>
                      {p?.done
                        ? W.done
                        : i.state === 'failed'
                          ? (i.error ?? W.failed)
                          : i.paused
                            ? W.paused
                            : `${W.running} ${W.brought(p?.issues ?? 0)}`}
                    </span>
                    {moving && (
                      <span
                        role="progressbar"
                        aria-label={t.name}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(share * 100)}
                        className="relative block h-1 w-full overflow-hidden rounded-full bg-track"
                      >
                        {/* Drawn by a transform, eased between the answers
                          that come every few seconds; and before the first
                          number, a strip that travels, so it never looks
                          stopped while it is not. */}
                        <span
                          className="absolute inset-y-0 left-0 w-full origin-left rounded-full transition-transform duration-[250ms] ease-out motion-reduce:transition-none bg-accent"
                          style={{ transform: `scaleX(${Math.max(share, 0.02)})` }}
                        />
                        {share < 0.02 && (
                          <span
                            className="absolute inset-y-0 left-0 w-1/4 rounded-full motion-safe:animate-[import-wait_1.2s_ease-in-out_infinite] motion-reduce:hidden bg-accent"
                            style={{ opacity: 0.6 }}
                          />
                        )}
                      </span>
                    )}
                  </div>
                )
              })}
              {i.state !== 'running' && <Report of={i} />}
              {i.state === 'running' && (
                <div className="flex justify-end px-4 pb-3">
                  <Button
                    data-testid="import-stop"
                    onClick={async () => {
                      await api(`/import/linear/${i.id}/stop`, { method: 'POST' }).catch(() => {})
                      await load()
                    }}
                  >
                    {W.stop}
                  </Button>
                </div>
              )}
              {/* Gone on with: the key asked again, the same choice ticked;
                 the projects it made are taken up and what came is not
                 brought twice. */}
              {i.state === 'failed' && !running && i.mine !== false && SOURCES.some((s) => s.key === i.source) && (
                <div className="flex justify-end px-4 pb-3">
                  <Button
                    data-testid="import-go-on"
                    onClick={() => {
                      setSource(i.source)
                      setAgain(i)
                    }}
                  >
                    {W.goOn}
                  </Button>
                </div>
              )}
            </div>
          ))}
      </Panel>
      <p className="px-1 text-sm text-ink-3">{entry?.hint}</p>
    </section>
  )
}
