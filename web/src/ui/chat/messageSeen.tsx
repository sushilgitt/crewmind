import type { MessageReader, MessageSeen } from '@tracker/shared-schema'
import { api } from '../../data/api.js'
import { recall, remember } from '../../data/memory.js'
import { MESSAGE_SEEN as W } from '../../words/seen.js'
import { Avatar } from '../kit.jsx'

/*
 * Seen by on your own message, behind its ⋯.
 *
 * Read ahead while the pointer is on the ⋯ or it has the focus, and kept,
 * so the menu's row is drawn with its words; read again as the menu opens,
 * and the words change in place. One request at a time per message.
 */
const reading = new Map<string, Promise<MessageSeen>>()
const key = (id: string) => `seen:message:${id}`
/* When each answer came. A pointer passing over the ⋯ again asks nothing
   for a while — a hand moving down a channel's messages is not a reason to
   count a thousand people on each (the review of). Opening the menu
   asks whatever the age. */
const readAt = new Map<string, number>()
const FRESH_MS = 15_000

export function readMessageSeen(id: string, ahead = false): Promise<MessageSeen> {
  let r = reading.get(id)
  if (r) return r
  const known = recall<MessageSeen>(key(id))
  if (ahead && known && Date.now() - (readAt.get(id) ?? 0) < FRESH_MS) return Promise.resolve(known)
  r = api<MessageSeen>(`/messages/${id}/seen`)
    .then((a) => {
      readAt.set(id, Date.now())
      return remember(key(id), a)
    })
    .finally(() => reading.delete(id))
  reading.set(id, r)
  return r
}
export const knownMessageSeen = (id: string) => recall<MessageSeen>(key(id))

/** The row's words: "Seen by 3 of 5", "Seen by everyone", "Not seen yet". */
export function seenSaid(s: MessageSeen | null): string {
  if (!s) return W.seenBy
  const of = s.seen_count + s.not_yet_count
  if (s.seen_count === 0) return W.notYet
  if (s.not_yet_count === 0) return W.everyone
  return W.seenOf(s.seen_count, of)
}

/** Both parts, each a face and a name — what the row opens, in the menu's place. */
export function MessageSeenList({ seen, tall = false }: { seen: MessageSeen; tall?: boolean }) {
  const row = (p: MessageReader) => (
    <div key={p.actor_id} data-seen-row={p.name} className={`flex shrink-0 items-center gap-3 ${tall ? 'h-12 px-4' : 'h-10 px-3'}`}>
      <Avatar name={p.name} id={p.actor_id} url={p.avatar_url ?? null} size={24} />
      <span className={`min-w-px flex-1 truncate text-ink ${tall ? 'text-lg' : 'text-base'}`}>
        {p.name}
        {p.agent && <span className="text-ink-3">{W.agent}</span>}
      </span>
    </div>
  )
  const part = (testId: string, title: string, people: MessageReader[], count: number, first: boolean) =>
    count > 0 && (
      <div data-seen-part={testId} className={`flex flex-col ${first ? '' : 'mt-2'}`}>
        <div className={`flex h-8 shrink-0 items-center text-sm font-medium text-ink-2 ${tall ? 'px-4' : 'px-3'}`}>
          {title} · {count}
        </div>
        {people.map(row)}
        {count > people.length && (
          <div className={`flex h-8 shrink-0 items-center text-sm text-ink-3 ${tall ? 'px-4' : 'px-3'}`}>
            {W.more(count - people.length)}
          </div>
        )}
      </div>
    )
  return (
    <div data-message-seen-panel className={`flex flex-col overflow-y-auto py-1 ${tall ? '' : 'max-h-[400px]'}`}>
      {part('seen', W.seen, seen.seen, seen.seen_count, true)}
      {part('not-yet', W.notYetPart, seen.not_yet, seen.not_yet_count, seen.seen_count === 0)}
    </div>
  )
}
