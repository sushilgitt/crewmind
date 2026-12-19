import { useState } from 'react'
import { api, Refused } from '../../data/api.js'
import type { Team } from '../../data/imports.js'
import { planeKey, workspaceOf, type PlanePeople } from '../../data/plane.js'
import { IMPORT_FROM as W } from '../../words/importFrom.js'
import { IMPORT_PLANE as P } from '../../words/importPlane.js'
import { Button, Hairline, SecretInput, linkField } from '../kit.jsx'
import { BringAttachments, type PanelProps } from './KeyImport.jsx'
import { KeyHead } from './TokenPage.jsx'
import { WhosWho } from './WhosWho.jsx'

/**
 * An import from Plane Cloud, by the worker.
 *
 * The workspace and its key list the projects; the projects chosen, Next
 * asks who is on their work items, for Who's who, and Import starts it.
 * The key goes to the server three times and is never kept on this page:
 * the fields are emptied once the import starts. Changing what is chosen
 * takes Who's who away until Next is pressed again, so the people shown
 * are always those of the projects ticked.
 */
export function Plane({ again, onStarted }: PanelProps) {
  const [workspace, setWorkspace] = useState('')
  const [key, setKey] = useState('')
  const [teams, setTeams] = useState<Team[] | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [people, setPeople] = useState<PlanePeople | null>(null)
  const [pairs, setPairs] = useState<Record<string, string>>({})
  const [files, setFiles] = useState(again?.options?.attachments !== false)
  const [busy, setBusy] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)

  const slug = workspaceOf(workspace)
  const said = () => ({ key: key.trim(), workspace: slug ?? workspace.trim() })
  const ready = Boolean(slug) && planeKey(key)

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setTrouble(null)
    try {
      await work()
    } catch (e) {
      setTrouble(e instanceof Refused ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const find = () =>
    run(async () => {
      const r = await api<{ teams: Team[] }>('/import/plane/projects', { method: 'POST', body: JSON.stringify(said()) })
      setTeams(r.teams)
      setPeople(null)
      /* Going on: what that import chose. Otherwise what has work in it. */
      const before = again?.source === 'plane' ? new Set(again.teams.map((t) => t.id)) : null
      setChosen(new Set(r.teams.filter((t) => (before ? before.has(t.id) : t.issues > 0)).map((t) => t.id)))
    })

  const next = () =>
    run(async () => {
      const r = await api<PlanePeople>('/import/plane/people', {
        method: 'POST',
        body: JSON.stringify({ ...said(), teams: [...chosen] }),
      })
      setPeople(r)
      setPairs(r.matched)
    })

  const start = () =>
    run(async () => {
      await api('/import/plane', {
        method: 'POST',
        body: JSON.stringify({ ...said(), teams: [...chosen], people: pairs, options: { attachments: files } }),
      })
      setKey('')
      setWorkspace('')
      setTeams(null)
      setPeople(null)
      await onStarted()
    })

  const field = 'h-8 min-w-px flex-1 rounded-[var(--r-tile)] px-3 text-base outline-none placeholder:text-[var(--ink-3)]'
  const look = { background: 'var(--sunken)', color: 'var(--ink)' }
  const typed = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value)
    setTeams(null)
    setPeople(null)
  }
  return (
    <>
      <div className="flex flex-col gap-1 px-4 py-3">
        <KeyHead source="plane" label={P.key} />
        <span data-testid="import-plane-said" className="text-sm" style={{ color: trouble ? 'var(--danger)' : 'var(--ink-3)' }}>
          {trouble ?? (again ? W.goOnHint : P.where)}
        </span>
      </div>
      <form
        className="flex flex-col gap-2 px-4 pb-3 sm:flex-row sm:flex-wrap sm:items-center"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) void find()
        }}
      >
        <input
          data-testid="import-workspace"
          name="plane-workspace"
          {...linkField}
          aria-label={P.workspace}
          placeholder="app.plane.so/acme"
          value={workspace}
          onChange={typed(setWorkspace)}
          className={`${field} w-full sm:w-auto`}
          style={look}
        />
        <div className="flex min-w-px flex-[2] items-center gap-2">
          <SecretInput
            data-testid="import-key"
            name="plane-api-key"
            aria-label={P.apiKey}
            placeholder="plane_api_…"
            value={key}
            onChange={typed(setKey)}
            className={field}
            style={look}
          />
          <Button type="submit" data-testid="import-find" disabled={busy || !ready}>
            {W.findProjects}
          </Button>
        </div>
      </form>
      {teams && (
        <>
          <Hairline inset={16} />
          {teams.map((t) => (
            <label key={t.id} className="flex min-h-[44px] cursor-pointer items-center gap-3 px-4">
              <input
                type="checkbox"
                data-testid={`import-team-${t.id}`}
                checked={chosen.has(t.id)}
                onChange={(e) => {
                  const next = new Set(chosen)
                  if (e.target.checked) next.add(t.id)
                  else next.delete(t.id)
                  setChosen(next)
                  setPeople(null)
                }}
              />
              <span className="min-w-px flex-1 truncate text-base text-ink">
                {t.name} <span className="text-ink-3">{t.key}</span>
              </span>
              <span className="text-sm tabular-nums text-ink-3">{P.items(t.issues)}</span>
            </label>
          ))}
          {!people && (
            <div className="flex justify-end px-4 py-3">
              <Button data-testid="import-next" disabled={busy || chosen.size === 0} onClick={() => void next()}>
                {P.next}
              </Button>
            </div>
          )}
        </>
      )}
      {teams && people && (
        <>
          <WhosWho people={people.people} value={pairs} onChange={setPairs} />
          {people.several && <p className="px-4 pb-3 text-sm text-ink-3">{W.several('Plane')}</p>}
          <Hairline inset={16} />
          <BringAttachments on={files} onChange={setFiles} />
          <div className="flex justify-end px-4 py-3">
            <Button tone="primary" data-testid="import-start" disabled={busy || chosen.size === 0} onClick={() => void start()}>
              {W.start}
            </Button>
          </div>
        </>
      )}
    </>
  )
}
