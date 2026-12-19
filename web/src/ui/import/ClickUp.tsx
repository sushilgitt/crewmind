import { useState } from 'react'
import { api, Refused } from '../../data/api.js'
import { clickupToken, groupsOf, MAX_LISTS, type ClickUpList, type ClickUpPeople } from '../../data/clickup.js'
import { IMPORT_FROM as W } from '../../words/importFrom.js'
import { IMPORT_CLICKUP as C } from '../../words/importClickUp.js'
import { Button, Hairline, SecretInput } from '../kit.jsx'
import { BringAttachments, type PanelProps } from './KeyImport.jsx'
import { KeyHead } from './TokenPage.jsx'
import { WhosWho } from './WhosWho.jsx'

/**
 * An import from ClickUp, by the worker.
 *
 * The token lists every list it can see, under its space and folder;
 * ticking a folder ticks its lists. Next asks who is on the chosen lists'
 * tasks, for Who's who, and Import starts it. The token goes to the server
 * three times and is never kept on this page: the field is emptied once
 * the import starts. Changing what is chosen takes Who's who away until
 * Next is pressed again, so the people shown are always those of the lists
 * ticked.
 */
export function ClickUp({ again, onStarted }: PanelProps) {
  const [token, setToken] = useState('')
  const [lists, setLists] = useState<ClickUpList[] | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [people, setPeople] = useState<ClickUpPeople | null>(null)
  const [pairs, setPairs] = useState<Record<string, string>>({})
  const [files, setFiles] = useState(again?.options?.attachments !== false)
  const [busy, setBusy] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)

  const ready = clickupToken(token)
  const tooMany = chosen.size > MAX_LISTS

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
      const r = await api<{ teams: ClickUpList[] }>('/import/clickup/lists', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim() }),
      })
      setLists(r.teams)
      setPeople(null)
      /* Going on: what that import chose. Otherwise nothing yet — a
         workspace can hold hundreds of lists, and a move is chosen. */
      const before = again?.source === 'clickup' ? new Set(again.teams.map((t) => t.id)) : null
      setChosen(new Set(before ? r.teams.filter((t) => before.has(t.id)).map((t) => t.id) : []))
    })

  const next = () =>
    run(async () => {
      const r = await api<ClickUpPeople>('/import/clickup/people', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim(), teams: [...chosen] }),
      })
      setPeople(r)
      setPairs(r.matched)
    })

  const start = () =>
    run(async () => {
      await api('/import/clickup', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim(), teams: [...chosen], people: pairs, options: { attachments: files } }),
      })
      setToken('')
      setLists(null)
      setPeople(null)
      await onStarted()
    })

  const choose = (ids: string[], on: boolean) => {
    const next = new Set(chosen)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    setChosen(next)
    setPeople(null)
  }

  const field = 'h-8 min-w-px flex-1 rounded-[var(--r-tile)] px-3 text-base outline-none placeholder:text-[var(--ink-3)]'
  const look = { background: 'var(--sunken)', color: 'var(--ink)' }
  return (
    <>
      <div className="flex flex-col gap-1 px-4 py-3">
        <KeyHead source="clickup" label={C.key} />
        <span data-testid="import-clickup-said" className="text-sm" style={{ color: trouble ? 'var(--danger)' : 'var(--ink-3)' }}>
          {trouble ?? (again ? W.goOnHint : C.where)}
        </span>
      </div>
      <form
        className="flex items-center gap-2 px-4 pb-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) void find()
        }}
      >
        <SecretInput
          data-testid="import-key"
          name="clickup-api-token"
          aria-label={C.token}
          placeholder="pk_…"
          value={token}
          onChange={(e) => {
            setToken(e.target.value)
            setLists(null)
            setPeople(null)
          }}
          className={field}
          style={look}
        />
        <Button type="submit" data-testid="import-find" disabled={busy || !ready}>
          {C.findLists}
        </Button>
      </form>
      {lists && (
        <>
          {groupsOf(lists).map((g) => {
            const ids = g.lists.map((l) => l.id)
            const all = ids.every((id) => chosen.has(id))
            const some = !all && ids.some((id) => chosen.has(id))
            return (
              <div key={g.key} className="flex flex-col">
                <Hairline inset={16} />
                <label className="flex min-h-[44px] cursor-pointer items-center gap-3 px-4">
                  <input
                    type="checkbox"
                    data-testid={`import-group-${ids[0]}`}
                    aria-label={C.chooseAll(g.title)}
                    checked={all}
                    ref={(el) => {
                      if (el) el.indeterminate = some
                    }}
                    onChange={(e) => choose(ids, e.target.checked)}
                  />
                  <span className="min-w-px flex-1 truncate text-sm font-medium text-ink-2">{g.title}</span>
                </label>
                {g.lists.map((l) => (
                  <label key={l.id} className="flex min-h-[44px] cursor-pointer items-center gap-3 pl-8 pr-4">
                    <input
                      type="checkbox"
                      data-testid={`import-team-${l.id}`}
                      checked={chosen.has(l.id)}
                      onChange={(e) => choose([l.id], e.target.checked)}
                    />
                    <span className="min-w-px flex-1 truncate text-base text-ink">{l.name}</span>
                    <span className="text-sm tabular-nums text-ink-3">{W.tasks(l.issues)}</span>
                  </label>
                ))}
              </div>
            )
          })}
          {tooMany && <p className="px-4 pb-3 text-sm text-[var(--danger)]">{C.tooMany}</p>}
          {!people && (
            <div className="flex justify-end px-4 py-3">
              <Button data-testid="import-next" disabled={busy || chosen.size === 0 || tooMany} onClick={() => void next()}>
                {C.next}
              </Button>
            </div>
          )}
        </>
      )}
      {lists && people && (
        <>
          <WhosWho people={people.people} value={pairs} onChange={setPairs} />
          {people.several && <p className="px-4 pb-3 text-sm text-ink-3">{W.several('ClickUp')}</p>}
          <Hairline inset={16} />
          <BringAttachments on={files} onChange={setFiles} />
          <div className="flex items-center gap-4 px-4 py-3">
            <span className="min-w-px flex-1 text-sm text-ink-3">{C.pace}</span>
            <Button tone="primary" data-testid="import-start" disabled={busy || chosen.size === 0 || tooMany} onClick={() => void start()}>
              {W.start}
            </Button>
          </div>
        </>
      )}
    </>
  )
}
