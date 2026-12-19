import { useEffect, useState, type ReactNode } from 'react'
import type { RoomHook, RoomHookAddress, RoomHookList, RoomHooks as Listed } from '@tracker/shared-schema'
import { api } from '../../data/api.js'
import { recall, remember } from '../../data/memory.js'
import { CHANNELS as W } from '../../words/channels.js'
import { Button, Dialog, Hairline, notALogin, asTyped, Choice, SecretInput } from '../kit.jsx'
import { ago } from './messageRow.jsx'

/*
 * A room's incoming webhooks — in the
 * room's own window, and the ones that create tasks
 * — in the project's settings, beside the lists they put tasks in.
 * One body, two places: a room's window lists and makes the
 * hooks that post in it, the settings list and make the ones that create
 * tasks, whichever of the project's channels holds them.
 *
 * Read ahead when the room's gear is reached for, and the window opened
 * only once the list is here (or after 400 ms on what this machine kept),
 * so it is drawn whole rather than as a frame that fills.
 */

const kept = (roomId: string) => `room-hooks:${roomId}`

type Source = 'sentry' | 'vercel' | 'github' | 'generic'
type Fresh = RoomHookAddress & { mode: 'room' | 'task'; source: Source | null }

/** The list, asked for and kept; what was kept, at once, while it comes. */
export function warmHooks(roomId: string): Promise<Listed> {
  return api<Listed>(`/conversations/${roomId}/hooks`).then((r) => {
    remember(kept(roomId), r)
    return r
  })
}

const keptTasks = (projectId: string) => `project-hooks:${projectId}`

/**
 * A project's hooks that create tasks, from each of its channels this
 * person may manage the hooks of, the first of them answering which lists
 * may be named. The server keeps a hook on a room, so the settings read
 * the rooms; nothing about who may do what moved with the controls.
 */
export function warmTaskHooks(projectId: string, rooms: string[]): Promise<Listed> {
  return Promise.all(rooms.map((id) => warmHooks(id).catch(() => null))).then((all) => {
    const r: Listed = {
      hooks: all.flatMap((a) => (a?.hooks ?? []).filter((h) => h.mode === 'task')),
      lists: all[0]?.lists ?? null,
    }
    remember(keptTasks(projectId), r)
    return r
  })
}

/** What the last visit to the settings read, at once. */
export const keptTaskHooks = (projectId: string): Listed | null => recall<Listed>(keptTasks(projectId)) ?? null

/** Opened with the list in hand: wait for it up to 400 ms, then use what was kept. */
export async function hooksAhead(roomId: string): Promise<Listed> {
  const had = recall<Listed>(kept(roomId))
  /* What an older visit kept was the bare list. */
  const was = had && Array.isArray(had) ? { hooks: had as unknown as RoomHook[], lists: null } : had
  const fresh = warmHooks(roomId).catch(() => was ?? { hooks: [], lists: null })
  const late = new Promise<Listed | null>((done) => setTimeout(() => done(was), 400))
  return (await Promise.race([fresh, late])) ?? fresh
}

const SOURCES: Source[] = ['sentry', 'vercel', 'github', 'generic']
const sourceSaid = (s: Source) =>
  s === 'sentry' ? 'Sentry' : s === 'vercel' ? 'Vercel' : s === 'github' ? 'GitHub Actions' : W.sourceOther
const stepsFor = (s: Source) =>
  s === 'sentry' ? W.stepsSentry : s === 'vercel' ? W.stepsVercel : s === 'github' ? W.stepsGithub : W.stepsOther
/** Sentry's and Vercel's own secret, pasted once the tool shows it — a hook of theirs takes nothing until then. */
const waitsForSecret = (s: string | null | undefined): s is 'sentry' | 'vercel' => s === 'sentry' || s === 'vercel'
/** And a secret pasted at all: theirs, or one for Other, which signs from then on. */
type Pasted = 'sentry' | 'vercel' | 'generic'
const takesSecret = (s: string | null | undefined): s is Pasted => s === 'sentry' || s === 'vercel' || s === 'generic'
const secretSaid = (s: Pasted) => (s === 'sentry' ? W.secretSentry : s === 'vercel' ? W.secretVercel : W.secretOther)
const listSaid = (l: RoomHookList) => (l.agent_name ? W.listTakenBy(l.name, l.agent_name) : l.name)

/** The hooks of one kind: posting in the room, or creating tasks. A mode this client does not know is listed with the room's. */
const ofKind = (all: RoomHook[], only: 'room' | 'task') => all.filter((h) => (h.mode === 'task' ? 'task' : 'room') === only)

/** A room's own window: the hooks that post in it. */
export function RoomHooksWindow({
  roomId,
  roomSaid,
  first,
  onSettings,
  onClose,
}: {
  roomId: string
  /** The room as the column writes it — `#general`. */
  roomSaid: string
  /** The list it opens with, read ahead. */
  first: Listed
  /** To the project's settings, where hooks that create tasks are made — a
      project's channel only. */
  onSettings?: (() => void) | undefined
  onClose: () => void
}) {
  /* Somebody who may make tasks here, or a hook here that does already:
     told where those are now. */
  const tasksElsewhere = Boolean(onSettings) && (Boolean(first.lists) || first.hooks.some((h) => h.mode === 'task'))
  return (
    <Dialog
      title={W.hooks}
      testId="room-hooks"
      onClose={onClose}
      footer={
        <div className="flex flex-1 justify-end">
          <Button tone="primary" data-testid="room-hooks-done" onClick={onClose}>
            {W.done}
          </Button>
        </div>
      }
    >
      <HooksBody
        only="room"
        makeIn={roomId}
        reread={() => warmHooks(roomId)}
        first={first}
        said={W.hooksSaid(roomSaid)}
        className="px-4 pb-2"
        foot={
          tasksElsewhere && onSettings ? (
            <div data-hook-tasks-elsewhere className="flex items-center gap-3 rounded-[var(--r-field)] px-3 py-2 bg-sunken">
              <span className="min-w-px flex-1 text-sm text-ink-2">{W.tasksInSettings}</span>
              <Button data-testid="hooks-to-settings" onClick={onSettings}>
                {W.openSettings}
              </Button>
            </div>
          ) : null
        }
      />
    </Dialog>
  )
}

/**
 * The project's hooks that create tasks, in its settings: every one its
 * channels hold, and new ones made in the first of `rooms`, the project's
 * oldest channel this person may manage the hooks of.
 */
export function TaskHooks({
  projectId,
  rooms,
  first,
  onRead,
}: {
  projectId: string
  /** The project's channels whose hooks this person may manage, oldest first. */
  rooms: string[]
  first: Listed
  onRead?: ((r: Listed) => void) | undefined
}) {
  return (
    <HooksBody
      only="task"
      makeIn={rooms[0]!}
      reread={() =>
        warmTaskHooks(projectId, rooms).then((r) => {
          onRead?.(r)
          return r
        })
      }
      first={first}
      said={null}
      className="px-4 py-3"
    />
  )
}

function HooksBody({
  only,
  makeIn,
  reread: readAgain,
  first,
  said,
  className,
  foot = null,
}: {
  /** Which hooks these are: the ones posting in the room, or the ones creating tasks. */
  only: 'room' | 'task'
  /** The room a new one is made in. */
  makeIn: string
  reread: () => Promise<Listed>
  first: Listed
  said: string | null
  className: string
  foot?: ReactNode
}) {
  const [hooks, setHooks] = useState<RoomHook[]>(() => ofKind(first.hooks, only))
  const [lists, setLists] = useState<RoomHookList[] | null>(first.lists ?? null)
  /* The settings open on what the last visit read, and the server's
     answer replaces it in place when it lands. */
  useEffect(() => {
    setHooks(ofKind(first.hooks, only))
    setLists(first.lists ?? null)
  }, [first, only])
  const [name, setName] = useState('')
  const [source, setSource] = useState<Source>('sentry')
  const [listId, setListId] = useState<string>(first.lists?.[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  /* The address made or turned over a moment ago — shown this once. */
  const [fresh, setFresh] = useState<Fresh | null>(null)
  const [copied, setCopied] = useState<'url' | 'secret' | null>(null)
  /* Which row is asking "are you sure", and about what. */
  const [sure, setSure] = useState<{ id: string; what: 'turn' | 'remove' } | null>(null)
  /* Which hook's signing secret is being pasted, and what. */
  const [signing, setSigning] = useState<{ id: string; secret: string; refused: boolean } | null>(null)

  const reread = () =>
    readAgain()
      .then((r) => {
        setHooks(ofKind(r.hooks, only))
        setLists(r.lists ?? null)
      })
      .catch(() => {})

  /* The list chosen, or the first while none is: the lists can arrive
     after the window is drawn, and a list can go while it is open. */
  const chosen = lists?.some((l) => l.id === listId) ? listId : (lists?.[0]?.id ?? '')
  const task = only === 'task'
  /* Making one: always in a room's window; in the settings, for somebody
     who may make tasks here, while the project has a list to name. */
  const mayAdd = !task || (lists !== null && lists.length > 0)
  const add = async () => {
    const said = name.trim()
    if (!said || busy || (task && !chosen)) return
    setBusy(true)
    try {
      const made = await api<RoomHookAddress>(`/conversations/${makeIn}/hooks`, {
        method: 'POST',
        body: JSON.stringify(task ? { name: said, mode: 'task', source, list_id: chosen } : { name: said }),
      })
      setFresh({ ...made, mode: task ? 'task' : 'room', source: task ? source : null })
      setCopied(null)
      setName('')
      setSigning(task && waitsForSecret(source) ? { id: made.id, secret: '', refused: false } : null)
      await reread()
    } finally {
      setBusy(false)
    }
  }
  const turn = async (h: RoomHook) => {
    setSure(null)
    const made = await api<RoomHookAddress>(`/hooks/${h.id}/turn`, { method: 'POST' })
    setFresh({ ...made, mode: h.mode === 'task' ? 'task' : 'room', source: h.mode === 'task' ? ((h.source as Source) ?? null) : null })
    setCopied(null)
    await reread()
  }
  const remove = async (id: string) => {
    setSure(null)
    /* Off the list first; read again after, which puts it back if refused. */
    setHooks((had) => had.filter((h) => h.id !== id))
    if (fresh?.id === id) setFresh(null)
    await api(`/hooks/${id}`, { method: 'DELETE' }).catch(() => {})
    await reread()
  }
  const sign = async () => {
    if (!signing || signing.secret.trim().length < 8) return
    try {
      await api(`/hooks/${signing.id}/signing-secret`, { method: 'PUT', body: JSON.stringify({ secret: signing.secret.trim() }) })
      setSigning(null)
      await reread()
    } catch {
      setSigning({ ...signing, refused: true })
    }
  }
  const copy = (what: 'url' | 'secret', text: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(what))
      .catch(() => {})

  /** The field for a hook's signing secret, under its row or its fresh address. */
  const secretField = (id: string, s: Pasted) =>
    signing?.id === id && (
      <div data-hook-secret={id} className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <SecretInput
            data-testid="hook-secret"
            aria-label={secretSaid(s)}
            placeholder={secretSaid(s)}
            value={signing.secret}
            maxLength={200}
            onChange={(e) => setSigning({ id, secret: e.target.value, refused: false })}
            onKeyDown={(e) => e.key === 'Enter' && void sign()}
            className="h-8 min-w-px flex-1 rounded-[var(--r-row)] px-2 font-mono text-xs outline-none bg-surface text-ink placeholder:text-[var(--ink-3)] placeholder:font-sans"
          />
          <Button
            tone="primary"
            data-testid="save-hook-secret"
            disabled={signing.secret.trim().length < (s === 'generic' ? 16 : 8)}
            onClick={() => void sign()}
          >
            {W.saveSecret}
          </Button>
        </div>
        {signing.refused && <span className="text-sm text-danger">{W.secretRefused}</span>}
      </div>
    )

  return (
    <div data-room-hooks={only} className={`flex flex-col gap-3 ${className}`}>
      {said && <p className="text-sm text-ink-2">{said}</p>}
      {fresh && (
        <div data-hook-url className="flex flex-col gap-2 rounded-[var(--r-field)] p-3 bg-sunken">
          <span className="text-sm font-medium text-ink">{W.copyNow}</span>
          <div className="flex items-center gap-2">
            <input
              {...notALogin}
              {...asTyped}
              readOnly
              data-testid="hook-url"
              value={fresh.url}
              onFocus={(e) => e.currentTarget.select()}
              className="h-8 min-w-px flex-1 rounded-[var(--r-row)] px-2 font-mono text-xs outline-none bg-surface text-ink"
            />
            <Button data-testid="copy-hook-url" onClick={() => copy('url', fresh.url)}>
              {copied === 'url' ? W.copied : W.copy}
            </Button>
          </div>
          {fresh.signing_secret && (
            <>
              <span className="text-sm font-medium text-ink">{W.githubSecret}</span>
              <div className="flex items-center gap-2">
                <input
                  {...notALogin}
                  {...asTyped}
                  readOnly
                  data-testid="hook-signing-secret"
                  value={fresh.signing_secret}
                  onFocus={(e) => e.currentTarget.select()}
                  className="h-8 min-w-px flex-1 rounded-[var(--r-row)] px-2 font-mono text-xs outline-none bg-surface text-ink"
                />
                <Button data-testid="copy-hook-secret" onClick={() => copy('secret', fresh.signing_secret!)}>
                  {copied === 'secret' ? W.copied : W.copy}
                </Button>
              </div>
            </>
          )}
          {fresh.mode === 'task' && fresh.source && (
            <p data-hook-steps={fresh.source} className="text-sm text-ink-2">
              {stepsFor(fresh.source)}
            </p>
          )}
          {fresh.mode === 'task' && waitsForSecret(fresh.source) && secretField(fresh.id, fresh.source)}
        </div>
      )}
      <div className="flex flex-col">
        {hooks.length === 0 && <p className="py-2 text-sm text-ink-3">{W.noHooks}</p>}
        {hooks.map((h, i) => {
          const waiting = h.mode === 'task' && waitsForSecret(h.source) && h.signed === false
          /* A secret in place can be replaced; Other's can be added. */
          const signable = h.mode === 'task' && takesSecret(h.source) && !waiting
          const pasting = signing?.id === h.id
          return (
            <div key={h.id} className="contents">
              {i > 0 && <Hairline />}
              <div data-hook-row={h.id} data-hook-mode={h.mode ?? 'room'} className="flex min-h-12 items-center gap-3 py-2">
                <span className="flex min-w-px flex-1 flex-col">
                  <span className="truncate text-base font-medium text-ink">{h.name}</span>
                  {h.mode === 'task' && (
                    <span data-hook-list className="truncate text-sm text-ink-2">
                      {h.list_name ? (h.list_finishes ? W.listFinishes(h.list_name) : W.createsIn(h.list_name)) : W.listGone}
                      {h.source ? ` · ${sourceSaid(h.source as Source)}` : ''}
                    </span>
                  )}
                  <span data-hook-stopped={h.stopped_at ? '' : undefined} className="truncate text-sm text-ink-3">
                    {h.stopped_at
                      ? W.hookStopped
                      : waiting
                        ? h.source === 'sentry'
                          ? W.waitingSentry
                          : W.waitingVercel
                        : W.hookBy(h.created_by_name, Boolean(h.turned_at), h.last_used_at ? ago(h.last_used_at) : null)}
                  </span>
                </span>
                {sure?.id === h.id ? (
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-sm text-ink-2">{sure.what === 'turn' ? W.newUrlSure : W.removeSure}</span>
                    <Button
                      tone={sure.what === 'remove' ? 'danger' : 'primary'}
                      data-testid={sure.what === 'turn' ? 'confirm-new-hook-url' : 'confirm-remove-hook'}
                      onClick={() => void (sure.what === 'turn' ? turn(h) : remove(h.id))}
                    >
                      {sure.what === 'turn' ? W.newUrl : W.remove}
                    </Button>
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1">
                    {waiting && !pasting && fresh?.id !== h.id && (
                      <Button data-testid="add-hook-secret" onClick={() => setSigning({ id: h.id, secret: '', refused: false })}>
                        {W.addSecret}
                      </Button>
                    )}
                    {signable && !pasting && (
                      <Button data-testid="replace-hook-secret" onClick={() => setSigning({ id: h.id, secret: '', refused: false })}>
                        {h.signed ? W.replaceSecret : W.signOther}
                      </Button>
                    )}
                    <Button data-testid="new-hook-url" onClick={() => setSure({ id: h.id, what: 'turn' })}>
                      {W.newUrl}
                    </Button>
                    <Button tone="danger" data-testid="remove-hook" onClick={() => setSure({ id: h.id, what: 'remove' })}>
                      {W.remove}
                    </Button>
                  </span>
                )}
              </div>
              {((waiting && fresh?.id !== h.id) || (signable && pasting)) && takesSecret(h.source) && (
                <div className="pb-2">{secretField(h.id, h.source)}</div>
              )}
            </div>
          )
        })}
      </div>
      {task && mayAdd && lists && (
        <div className="-mx-4 flex flex-col">
          <Choice
            said={W.hookSource}
            testId="hook-source"
            value={source}
            onPick={setSource}
            options={SOURCES.map((s) => ({ id: s, label: sourceSaid(s) }))}
          />
          <Choice
            said={W.hookList}
            testId="hook-list"
            value={chosen}
            onPick={setListId}
            options={lists.map((l) => ({ id: l.id, label: listSaid(l) }))}
          />
        </div>
      )}
      {mayAdd && (
        <div className="flex items-center gap-2">
          <input
            {...notALogin}
            data-testid="hook-name"
            aria-label={W.hookName}
            placeholder={W.hookName}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void add()}
            className="h-8 min-w-px flex-1 rounded-[var(--r-row)] px-3 text-base outline-none bg-track text-ink placeholder:text-[var(--ink-3)]"
          />
          <Button tone="primary" data-testid="add-hook" disabled={!name.trim() || busy || (task && !chosen)} onClick={() => void add()}>
            {W.addHook}
          </Button>
        </div>
      )}
      {foot}
    </div>
  )
}
