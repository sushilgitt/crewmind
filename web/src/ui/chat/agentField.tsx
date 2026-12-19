import { useCallback, useEffect, useState } from 'react'
import type { RunRow } from '@tracker/shared-schema'
import { type AgentMessage, type Picked, readAgentMessagesSoon, roomThing, useAgentMessages, waiting } from '../../data/agentMessages.js'
import { DeliveryPick, QueueStrip, useDelivery } from '../agentMessages.jsx'
import { editMessage } from './messageRow.jsx'

/** What a send reads when it is pressed: the choice and who it reaches, or nothing. */
export type TakeDelivery = () => Picked | null

/**
 * A room's line to write on, while an agent works there.
 *
 * An agent hears every line of a conversation of two and its name
 * anywhere else, so the choice is offered in a conversation with an agent
 * at work, or while the line names one. Over the field, what waits for a
 * next run; beside the send button, the choice — handed to the composer
 * by `children`, which draws it there and says who its line names.
 */
export function AgentField({
  roomId,
  runs,
  otherId,
  thread,
  beat,
  takeRef,
  onNamed,
  children,
}: {
  /** Who the line names, as it changes — for the line under it that says who sending it wakes. */
  onNamed?: (ids: string[]) => void
  roomId: string | null
  runs: readonly RunRow[]
  /** The one other in a conversation of two, who hears every line. */
  otherId: string | null
  /** The thread this field answers in, null for the room's own line. */
  thread: string | null
  /** Changes when something happened in the room: read again, while anything is at work. */
  beat: string
  takeRef: React.RefObject<TakeDelivery | null>
  children: (beside: React.ReactNode, onNames: (ids: string[]) => void) => React.ReactNode
}) {
  const thing = roomId ? roomThing(roomId) : null
  const all = useAgentMessages(thing, true)
  const [names, setNames] = useState<string[]>([])
  const reached = runs.filter((r) => r.agent_id === otherId || names.includes(r.agent_id))
  const d = useDelivery(reached)
  takeRef.current = () => {
    const mode = d.take()
    return mode ? { mode, names: d.names } : null
  }
  /* Read again on the room's word while an agent is at work in it, or something waits for one. */
  const busy = runs.some((r) => r.state === 'running' || r.state === 'queued') || waiting(all).length > 0 || all.picked.size > 0
  // biome-ignore lint/correctness/useExhaustiveDependencies: read on the room's word
  useEffect(() => {
    if (thing && busy) readAgentMessagesSoon(thing)
  }, [beat])
  const where = useCallback((r: AgentMessage) => (r.thread_id ?? null) === thread, [thread])
  return (
    <>
      <QueueStrip
        className={thread === null ? 'mx-[var(--gutter)] mb-2' : 'mx-4 mb-2'}
        thing={thing}
        where={where}
        onEdit={(r) => r.message_id && editMessage(r.message_id)}
      />
      {children(<DeliveryPick d={d} />, (ids) => {
        setNames(ids)
        onNamed?.(ids)
      })}
    </>
  )
}
