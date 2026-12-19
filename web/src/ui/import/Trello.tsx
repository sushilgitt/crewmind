import { useRef, useState } from 'react'
import { api, Refused } from '../../data/api.js'
import { fingerprintOf, sendPlan, type Sent } from '../../data/fileImport.js'
import { cardsOf, MOST_BYTES, readBoard, type Read } from '../../data/trello.js'
import { IMPORT_FROM as F } from '../../words/importFrom.js'
import { IMPORT_TRELLO as W } from '../../words/importTrello.js'
import { Button, Hairline, Switch } from '../kit.jsx'
import type { PanelProps } from './KeyImport.jsx'
import { WhosWho } from './WhosWho.jsx'

/**
 * A Trello board brought across from its JSON export.
 *
 * The file is chosen and read here, in this browser; nothing is asked of
 * Trello and the server never sees the file. Who's who pairs the board's
 * people — the export has their names, not their emails — and the pages
 * go through the import doors with this person's session
 * (`data/fileImport.ts`). A paused import goes on from the same file.
 */

/* The tab sending pages, so a screen drawn again while it sends does not
   offer to go on with what is already going. */
let sending: string | null = null

type Chosen = { raw: unknown; file: File; read: Read & { ok: true } }

async function readFile(file: File): Promise<{ raw: unknown; read: Read } | 'big' | 'shape'> {
  if (file.size > MOST_BYTES) return 'big'
  let raw: unknown
  try {
    raw = JSON.parse(await file.text())
  } catch {
    return 'shape'
  }
  return { raw, read: readBoard(raw) }
}

export function Trello({ running, again, onStarted }: PanelProps) {
  const input = useRef<HTMLInputElement>(null)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [archived, setArchived] = useState(false)
  const [pairing, setPairing] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<'reading' | 'sending' | null>(sending ? 'sending' : null)
  const [sent, setSent] = useState<Sent | null>(null)
  const [trouble, setTrouble] = useState<string | null>(null)
  /* Going on with a paused one: the file is chosen again, nothing else. */
  const goingOn = running && running.paused && sending !== running.id ? running : null

  const said = (e: unknown) => setTrouble(e instanceof Refused ? e.message : e instanceof Error ? e.message : String(e))

  async function send(id: string, plan: Chosen['read']['plan']) {
    sending = id
    setBusy('sending')
    setSent({ written: 0, total: plan.issues.length })
    try {
      await sendPlan(plan, setSent)
      setChosen(null)
      setPairing({})
    } catch (e) {
      said(e)
    } finally {
      sending = null
      setBusy(null)
      setSent(null)
      await onStarted()
    }
  }

  async function picked(file: File) {
    setTrouble(null)
    setBusy('reading')
    try {
      const got = await readFile(file)
      if (got === 'big') return setTrouble(W.tooBig)
      if (got === 'shape' || !got.read.ok)
        return setTrouble(got !== 'shape' && !got.read.ok && got.read.why === 'cards' ? W.tooMany : W.notBoard)
      if (goingOn) {
        /* The same file, or nothing: what it started with is what it goes on with. */
        await api(`/import/linear/${goingOn.id}/resume`, {
          method: 'POST',
          body: JSON.stringify({ fingerprint: await fingerprintOf(file) }),
        })
        const again = readBoard(got.raw, { archived: goingOn.options?.archived === true })
        if (again.ok) await send(goingOn.id, again.plan)
        return
      }
      setChosen({ raw: got.raw, file, read: got.read })
      /* Going on with one that ended: its Who's who and its choice, for
         the people this board still has. */
      if (again) {
        const keys = new Set(got.read.plan.people.map((p) => p.key))
        setArchived(again.options?.archived === true)
        setPairing(Object.fromEntries(Object.entries(again.people ?? {}).filter(([k]) => keys.has(k))))
        return
      }
      setArchived(false)
      setPairing({})
    } catch (e) {
      said(e)
    } finally {
      setBusy((b) => (b === 'reading' ? null : b))
      if (input.current) input.current.value = ''
    }
  }

  async function start() {
    if (!chosen) return
    const read = readBoard(chosen.raw, { archived })
    if (!read.ok) return
    setTrouble(null)
    setBusy('sending')
    try {
      const { id } = await api<{ id: string }>('/import/file', {
        method: 'POST',
        body: JSON.stringify({
          source: 'trello',
          teams: [{ id: read.plan.team.id, name: read.plan.team.name, issues: cardsOf(read.plan) }],
          people: pairing,
          options: { archived },
          fingerprint: await fingerprintOf(chosen.file),
        }),
      })
      await onStarted()
      await send(id, read.plan)
    } catch (e) {
      said(e)
      setBusy(null)
    }
  }

  /* Started and sending from this tab, or started elsewhere and still
     moving: nothing to choose. */
  if (running && !goingOn && busy !== 'sending') return null
  const plan = chosen?.read.plan
  return (
    <div data-testid="import-trello-panel">
      <div className="flex flex-col gap-1 px-4 py-3">
        <span className="text-base text-ink">{W.title}</span>
        <span className="text-sm" style={{ color: trouble ? 'var(--danger)' : 'var(--ink-3)' }}>
          {trouble ?? (busy === 'sending' ? W.keepOpen : goingOn ? F.paused : again ? F.goOnFile : W.where)}
        </span>
      </div>
      {busy === 'sending' ? (
        <div data-testid="import-trello-sending" className="px-4 pb-3 text-sm tabular-nums text-ink-3">
          {W.sending(sent?.written ?? 0, sent?.total ?? 0)}
        </div>
      ) : (
        <div className="flex min-h-[44px] items-center gap-3 px-4 pb-3">
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            data-testid="import-trello-file"
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void picked(f)
            }}
          />
          <Button
            data-testid={goingOn ? 'import-trello-go-on' : 'import-trello-choose'}
            disabled={busy !== null}
            onClick={() => input.current?.click()}
          >
            {busy === 'reading' ? W.reading : goingOn ? F.goOn : W.choose}
          </Button>
          {plan && !goingOn && (
            <span className="min-w-px flex-1 truncate text-sm text-ink-3">
              <span className="text-ink">{plan.team.name}</span> · {W.board(cardsOf(plan), chosen.read.comments)}
            </span>
          )}
        </div>
      )}
      {plan && !goingOn && busy !== 'sending' && (
        <>
          <WhosWho people={plan.people} value={pairing} onChange={setPairing} />
          {chosen.read.archived > 0 && (
            <>
              <Hairline inset={16} />
              <label className="flex min-h-[56px] cursor-pointer items-center gap-4 px-4 py-2">
                <span className="flex min-w-px flex-1 flex-col gap-1">
                  <span className="text-base text-ink">{W.archived}</span>
                  <span className="text-sm text-ink-3">{W.archivedHint(chosen.read.archived)}</span>
                </span>
                <Switch on={archived} onChange={setArchived} testId="import-trello-archived" said={W.archived} />
              </label>
            </>
          )}
          <Hairline inset={16} />
          <div className="flex flex-wrap items-center gap-3 px-4 py-3">
            <span className="min-w-px flex-1 text-sm text-ink-3">{W.loses}</span>
            <Button tone="primary" data-testid="import-start" disabled={busy !== null} onClick={() => void start()}>
              {F.start}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
