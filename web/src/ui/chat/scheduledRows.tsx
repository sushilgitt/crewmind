import { useState } from 'react'
import type { PersonInWorkspace } from '@tracker/shared-schema'
import { SCHEDULED as W } from '../../words/scheduled.js'
import { plain } from '../../data/doc.js'
import { goTo } from '../../data/route.js'
import {
  deleteScheduled,
  editScheduled,
  moveScheduled,
  scheduleMessage,
  sendScheduledNow,
  useScheduled,
  type Scheduled,
} from '../../data/scheduled.js'
import { asDoc } from '../../data/doc.js'
import { Icon, type IconName } from '../glyphs.jsx'
import { type useAttach } from '../kit.jsx'
import { type ChatComposerHandle } from '../ChatComposer.jsx'
import { RemindMenu, writtenMoment } from '../RemindMe.jsx'
import { MessageEditor } from './messageMenu.jsx'
import { type Message } from './lines.jsx'

/**
 * Your scheduled messages.
 *
 * Over a room's line (or a thread's), the ones waiting to go there: when,
 * the first words, and Send now, Edit and Delete. Three at most; past
 * three, *See all* opens the Chat page, which lists every one. Drawn from
 * the list the app keeps (`data/scheduled.ts`), so it is there when the
 * room opens rather than arriving after it.
 */
const MOST = 3

export function ScheduledOverLine({
  roomId,
  parentId,
  projectId,
  people,
  meId,
}: {
  roomId: string | null
  /** A thread's head: its replies only. Null for the room's own line. */
  parentId: string | null
  projectId: string | null
  people: PersonInWorkspace[]
  meId?: string | undefined
}) {
  const all = useScheduled()
  const here = all.filter((s) => s.conversation_id === roomId && (parentId ? s.parent_id === parentId : !s.parent_id))
  if (!roomId || here.length === 0) return null
  return (
    <div data-scheduled-over-line className="mt-3 flex shrink-0 flex-col py-1 bg-sunken" style={{ borderRadius: 'var(--r-card)' }}>
      {here.slice(0, MOST).map((s) => (
        <ScheduledRow key={s.id} s={s} projectId={projectId} people={people} meId={meId} />
      ))}
      {here.length > MOST && (
        <button
          type="button"
          data-testid="scheduled-see-all"
          onClick={() => goTo({ view: 'chat' })}
          className="flex h-8 items-center px-3 text-left text-sm font-medium text-accent"
        >
          {W.seeAll(here.length)}
        </button>
      )}
    </div>
  )
}

/**
 * What was written, to go at `at` — the room's line and a thread's alike.
 * It leaves the line as a send does, files and all; if the server says no,
 * the words and the files are put back in the line.
 */
export function scheduleFrom({
  roomId,
  parentId,
  attach,
  field,
  also,
}: {
  roomId: string | null
  parentId: string | null
  attach: ReturnType<typeof useAttach>
  field: React.RefObject<ChatComposerHandle | null>
  also?: React.RefObject<boolean>
}) {
  return async function schedule(written: { type: 'doc'; content: unknown[] }, text: string, at: Date) {
    const gif = written.content.some((n) => (n as { type?: string }).type === 'gif')
    if ((!text && !gif && attach.held.length === 0 && !attach.uploading) || !roomId) return
    const alsoInRoom = Boolean(parentId && also?.current)
    const held = attach.spend()
    try {
      /* A file still going up is waited for: it goes with the words. */
      if (attach.uploading) {
        await attach.ready()
        held.push(...attach.spend())
      }
      const body = { type: 'doc' as const, content: [...written.content, ...asDoc('', held).content] }
      await scheduleMessage(roomId, { body, parentId, alsoInRoom, at })
    } catch {
      field.current?.set(written)
      attach.restore(held)
    }
  }
}

/** Why it was not sent, in a few words. */
export const unsentWhy = (s: Scheduled) => (s.unsent === 'room' ? W.roomLost : s.unsent === 'thread' ? W.threadLost : W.failed)

/**
 * One scheduled message: when it goes — pressed, the same menu to move it —
 * its first words, and what can be done with it. Editing opens its words
 * in the line's own editing form, in place.
 */
export function ScheduledRow({
  s,
  projectId,
  people,
  meId,
  where,
  onOpen,
}: {
  s: Scheduled
  projectId: string | null
  people: PersonInWorkspace[]
  meId?: string | undefined
  /** The room it is for, on the Chat page. */
  where?: string
  /** Opens its room, on the Chat page. */
  onOpen?: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [moving, setMoving] = useState<{ x: number; y: number; r: number } | null>(null)
  const words = plain(s.body).replace(/\s+/g, ' ').trim()
  if (editing) {
    return (
      <div data-scheduled-editor className="px-2 py-1">
        <MessageEditor
          m={{ body: s.body } as Message}
          projectId={projectId}
          roomId={s.conversation_id}
          people={people}
          meId={meId}
          onCancel={() => setEditing(false)}
          onSave={(body) => {
            setEditing(false)
            void editScheduled(s.id, body).catch(() => {})
          }}
        />
      </div>
    )
  }
  const act = (testId: string, icon: IconName, said: string, press: () => void) => (
    <button
      type="button"
      data-testid={testId}
      aria-label={said}
      title={said}
      onClick={press}
      className="flex size-8 shrink-0 items-center justify-center rounded-[var(--r-row)] text-ink-2 transition-colors mouse:hover:bg-[var(--hover)]"
    >
      <Icon name={icon} size={16} />
    </button>
  )
  return (
    <div data-scheduled-row={s.id} data-unsent={s.unsent ?? undefined} className="flex min-h-10 items-center gap-2 pr-1 pl-3">
      <Icon name="clock" size={14} style={{ color: s.unsent ? 'var(--danger)' : 'var(--ink-3)' }} />
      {s.unsent ? (
        <span className="shrink-0 text-sm font-medium" style={{ color: 'var(--danger)' }} title={unsentWhy(s)}>
          {W.notSent}
        </span>
      ) : (
        <button
          type="button"
          data-testid="scheduled-when"
          title={W.reschedule}
          aria-haspopup="menu"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect()
            setMoving({ x: b.left, y: b.bottom - 4, r: b.right })
          }}
          className="shrink-0 rounded-[var(--r-row)] px-1 text-sm font-medium tabular-nums text-ink transition-colors mouse:hover:bg-[var(--hover)]"
        >
          {W.sends(writtenMoment(s.send_at))}
        </button>
      )}
      {onOpen ? (
        <button type="button" onClick={onOpen} className="flex min-w-px flex-1 items-baseline gap-2 text-left">
          {where && <span className="max-w-[40%] shrink-0 truncate text-sm font-medium text-ink">{where}</span>}
          <span className="min-w-px flex-1 truncate text-sm text-ink-2">{words}</span>
        </button>
      ) : (
        <span className="min-w-px flex-1 truncate text-sm text-ink-2">{words}</span>
      )}
      {!s.unsent && act('scheduled-send-now', 'send', W.sendNow, () => void sendScheduledNow(s.id).catch(() => {}))}
      {!s.unsent && act('scheduled-edit', 'compose', W.edit, () => setEditing(true))}
      {act('scheduled-delete', 'trash', W.remove, () => void deleteScheduled(s.id).catch(() => {}))}
      {moving && (
        <RemindMenu
          schedule
          at={moving}
          value={s.send_at}
          onClose={() => setMoving(null)}
          onTake={(to) => to && void moveScheduled(s.id, to).catch(() => {})}
        />
      )}
    </div>
  )
}
