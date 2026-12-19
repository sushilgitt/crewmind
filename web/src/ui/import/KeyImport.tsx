import { useEffect, useState } from 'react'
import { api, Refused } from '../../data/api.js'
import type { Import, Source, Team } from '../../data/imports.js'
import { IMPORT_FROM as W } from '../../words/importFrom.js'
import { Button, Hairline, SecretInput, Switch, linkField, notALogin } from '../kit.jsx'
import { KeyHead } from './TokenPage.jsx'

/**
 * An import read with a key, by the worker — Linear, Jira, Asana:
 *
 * The key goes to the server twice — to list what it can see and to
 * start — and is never kept on this page: the fields are emptied once the
 * import starts. The server holds it sealed while the import runs, and
 * drops it after. `again` is a failed import being gone on with: its
 * choice comes ticked once the key lists what it can see.
 */
export type PanelProps = { source: Source; again: Import | null; running: Import | null; onStarted: () => Promise<void> }

export function KeyImport({ source, again, onStarted }: PanelProps) {
  const [key, setKey] = useState('')
  const [site, setSite] = useState('')
  const [email, setEmail] = useState('')
  const [teams, setTeams] = useState<Team[] | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [files, setFiles] = useState(again?.options?.attachments !== false)
  const [busy, setBusy] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  useEffect(() => {
    if (again) setFiles(again.options?.attachments !== false)
  }, [again])

  /* What each product is asked with: Jira's key is three things. */
  const said = () =>
    source === 'jira'
      ? { site: site.trim(), email: email.trim(), token: key.trim() }
      : source === 'asana'
        ? { token: key.trim() }
        : { key: key.trim() }
  const ready = key.trim().length >= 20 && (source !== 'jira' || (site.trim() && email.includes('@')))

  async function find() {
    setBusy(true)
    setTrouble(null)
    try {
      const r = await api<{ teams: Team[] }>(`/import/${source}/${source === 'linear' ? 'teams' : 'projects'}`, {
        method: 'POST',
        body: JSON.stringify(said()),
      })
      setTeams(r.teams)
      /* Going on: what that import chose. Otherwise what has work in it. */
      const before = again?.source === source ? new Set(again.teams.map((t) => t.id)) : null
      setChosen(new Set(r.teams.filter((t) => (before ? before.has(t.id) : t.issues > 0)).map((t) => t.id)))
    } catch (e) {
      setTrouble(e instanceof Refused ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function start() {
    setBusy(true)
    setTrouble(null)
    try {
      await api(`/import/${source}`, {
        method: 'POST',
        body: JSON.stringify({ ...said(), teams: [...chosen], options: { attachments: files } }),
      })
      setKey('')
      setSite('')
      setEmail('')
      setTeams(null)
      await onStarted()
    } catch (e) {
      setTrouble(e instanceof Refused ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const field = 'h-8 min-w-px flex-1 rounded-[var(--r-tile)] px-3 text-base outline-none placeholder:text-[var(--ink-3)]'
  const look = { background: 'var(--sunken)', color: 'var(--ink)' }
  const label = source === 'jira' ? W.jiraKey : source === 'asana' ? W.asanaKey : W.linearKey
  const where = again ? W.goOnHint : source === 'jira' ? W.jiraWhere : source === 'asana' ? W.asanaWhere : W.linearWhere
  const typed = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value)
    setTeams(null)
  }
  return (
    <>
      <div className="flex flex-col gap-1 px-4 py-3">
        <KeyHead source={source} label={label} />
        <span className="text-sm" style={{ color: trouble ? 'var(--danger)' : 'var(--ink-3)' }}>
          {trouble ?? where}
        </span>
      </div>
      <form
        className="flex flex-col gap-2 px-4 pb-3 sm:flex-row sm:flex-wrap sm:items-center"
        onSubmit={(e) => {
          e.preventDefault()
          void find()
        }}
      >
        {source === 'jira' && (
          <>
            <input
              data-testid="import-site"
              name="jira-site"
              {...linkField}
              aria-label={W.jiraSite}
              placeholder="acme.atlassian.net"
              value={site}
              onChange={typed(setSite)}
              className={`${field} w-full sm:w-auto`}
              style={look}
            />
            <input
              data-testid="import-email"
              type="email"
              name="jira-email"
              {...notALogin}
              aria-label={W.jiraEmail}
              placeholder={W.jiraEmail}
              value={email}
              onChange={typed(setEmail)}
              className={`${field} w-full sm:w-auto`}
              style={look}
            />
          </>
        )}
        <div className="flex min-w-px flex-[2] items-center gap-2">
          <SecretInput
            data-testid="import-key"
            name={`${source}-api-key`}
            aria-label={source === 'jira' ? W.jiraToken : label}
            placeholder={source === 'linear' ? 'lin_api_…' : source === 'jira' ? W.jiraToken : '2/…'}
            value={key}
            onChange={typed(setKey)}
            className={field}
            style={look}
          />
          <Button type="submit" data-testid="import-find" disabled={busy || !ready}>
            {source === 'linear' ? W.findTeams : W.findProjects}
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
                }}
              />
              <span className="min-w-px flex-1 truncate text-base text-ink">
                {t.name} <span className="text-ink-3">{t.key}</span>
              </span>
              <span className="text-sm tabular-nums text-ink-3">{source === 'asana' ? W.tasks(t.issues) : W.issues(t.issues)}</span>
            </label>
          ))}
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

/** *Bring attachments*, on by default: off, nothing is fetched for files. */
export function BringAttachments({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-[56px] cursor-pointer items-center gap-4 px-4 py-2">
      <span className="flex min-w-px flex-1 flex-col gap-1">
        <span className="text-base text-ink">{W.attachments}</span>
        <span className="text-sm text-ink-3">{W.attachmentsHint}</span>
      </span>
      <Switch on={on} onChange={onChange} testId="import-attachments" said={W.attachments} />
    </label>
  )
}
