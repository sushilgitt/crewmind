import { useEffect, useSyncExternalStore } from 'react'
import type { ScheduledMessage } from '@tracker/shared-schema'
import { api, newId, stored } from './api.js'
import { onHeard } from './live.js'
import { recall, remember } from './memory.js'

/**
 * Your scheduled messages.
 *
 * One list for the workspace, read once and kept: the rows over a room's
 * line and the Chat page's section are both drawn from it, so neither
 * opens empty and fills. Read again when our own socket says `scheduled` — another window of theirs, or the
 * worker sending one. Every change moves the list before the server
 * answers, and goes back if it says no.
 */
export type Scheduled = ScheduledMessage

const KEY = () => `scheduled:${stored()?.workspace_id ?? ''}`
let held: readonly Scheduled[] = recall<Scheduled[]>(KEY()) ?? []
let asked = false
const told = new Set<() => void>()

const soonest = (a: Scheduled, b: Scheduled) => a.send_at.localeCompare(b.send_at) || a.id.localeCompare(b.id)

function put(next: readonly Scheduled[]): void {
  held = [...next].sort(soonest)
  remember(KEY(), held)
  for (const f of told) f()
}

/** Every page of yours — a hundred at most are ever waiting. */
export async function readScheduled(): Promise<void> {
  const all: Scheduled[] = []
  let cursor: string | null = null
  do {
    const page: { scheduled_messages: Scheduled[]; next_cursor: string | null } = await api(
      `/scheduled-messages?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    )
    all.push(...page.scheduled_messages)
    cursor = page.next_cursor
  } while (cursor)
  put(all)
}

/** The list, read the first time anything asks and kept after. */
export function useScheduled(): readonly Scheduled[] {
  useEffect(() => {
    if (!asked) {
      asked = true
      void readScheduled().catch(() => {
        asked = false
      })
    }
    return onHeard((kind) => {
      if (kind === 'scheduled') void readScheduled().catch(() => {})
    })
  }, [])
  return useSyncExternalStore(
    (f) => {
      told.add(f)
      return () => told.delete(f)
    },
    () => held,
  )
}

/** Written now, to go at `at`. On the list at once; off it again if the server says no. */
export async function scheduleMessage(
  roomId: string,
  m: { body: { type: 'doc'; content: unknown[] }; parentId: string | null; alsoInRoom: boolean; at: Date },
): Promise<void> {
  const id = newId()
  const now = new Date().toISOString()
  const drawn: Scheduled = {
    id,
    conversation_id: roomId,
    parent_id: m.parentId,
    also_in_room: Boolean(m.parentId && m.alsoInRoom),
    body: m.body as Scheduled['body'],
    send_at: m.at.toISOString(),
    unsent: null,
    created_at: now,
    updated_at: now,
  }
  put([...held, drawn])
  try {
    const r = await api<{ scheduled_message: Scheduled }>(`/conversations/${roomId}/scheduled-messages`, {
      method: 'POST',
      body: JSON.stringify({
        id,
        body: m.body,
        parent_id: m.parentId,
        ...(drawn.also_in_room ? { also_in_room: true } : {}),
        at: drawn.send_at,
      }),
    })
    put(held.map((s) => (s.id === id ? r.scheduled_message : s)))
  } catch (e) {
    put(held.filter((s) => s.id !== id))
    throw e
  }
}

/* One row changed in place, and put back as it was if the server says no. */
async function change(id: string, local: Partial<Scheduled>, ask: Record<string, unknown>): Promise<void> {
  const had = held.find((s) => s.id === id)
  if (!had) return
  put(held.map((s) => (s.id === id ? { ...s, ...local } : s)))
  try {
    const r = await api<{ scheduled_message: Scheduled }>(`/scheduled-messages/${id}`, { method: 'PATCH', body: JSON.stringify(ask) })
    put(held.map((s) => (s.id === id ? r.scheduled_message : s)))
  } catch (e) {
    put(held.map((s) => (s.id === id ? had : s)))
    throw e
  }
}

export const moveScheduled = (id: string, at: Date) => change(id, { send_at: at.toISOString(), unsent: null }, { at: at.toISOString() })

export const editScheduled = (id: string, body: { type: 'doc'; content: unknown[] }) =>
  change(id, { body: body as Scheduled['body'] }, { body })

/** Taken away: off the list at once; back if the server says no. */
export async function deleteScheduled(id: string): Promise<void> {
  const had = held.find((s) => s.id === id)
  if (!had) return
  put(held.filter((s) => s.id !== id))
  try {
    await api(`/scheduled-messages/${id}`, { method: 'DELETE' })
  } catch (e) {
    put([...held, had])
    throw e
  }
}

/** Sent now: off the list at once; the room hears the message as anybody's. */
export async function sendScheduledNow(id: string): Promise<void> {
  const had = held.find((s) => s.id === id)
  if (!had) return
  put(held.filter((s) => s.id !== id))
  try {
    await api(`/scheduled-messages/${id}/send`, { method: 'POST' })
  } catch (e) {
    /* Not sent: the server kept it, marked with why — read it again. */
    put([...held, had])
    void readScheduled().catch(() => {})
    throw e
  }
}
