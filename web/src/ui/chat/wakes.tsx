import { useEffect, useState } from 'react'
import type { PersonInWorkspace } from '@tracker/shared-schema'
import { wakesOf } from '../../data/wakes.js'
import { wakeSaid } from '../WakeLine.jsx'

/**
 * Who a room's line wakes, while it is written.
 * Holds what the line names and hands the words to the slot under it, the
 * typing line's, which is always there and never moves the field. Not in a
 * conversation of two: the other hears every line there, as the room
 * itself says, and the slot is where their work is said.
 */
export function WakesOfLine({
  people,
  meId,
  two,
  place,
  children,
}: {
  people: readonly PersonInWorkspace[]
  meId: string | null | undefined
  two: boolean
  /** The room or the thread: a new one starts with nothing named. */
  place: string
  children: (onNamed: (ids: string[]) => void, said: string) => React.ReactNode
}) {
  const [named, setNamed] = useState<string[]>([])
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new place starts with nothing named
  useEffect(() => setNamed([]), [place])
  const said = two ? '' : wakeSaid(wakesOf(named, people, { room: true, me: meId ?? null }))
  return <>{children(setNamed, said)}</>
}
