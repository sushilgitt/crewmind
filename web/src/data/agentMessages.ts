import { useEffect, useSyncExternalStore } from 'react'
import type { AgentMessage } from '@tracker/shared-schema'
import { api } from './api.js'
import { recall, remember } from './memory.js'

/**
 * What was written to an agent at work on a task or in a room, and how it
 * reaches it.
 *
 * One list a thing, read from `GET /api/tasks/:id/agent-messages` or
 * `GET /api/conversations/:id/agent-messages`, kept here so a room and its
 * thread, open side by side, draw the same answer. Read again when the
 * thing's runs change, when something is written there while an agent is
 * at work, and after a send — once for a burst of them.
 *
 * Beside the server's rows, the choice made here for a message still on
 * its way: its line under the message is drawn with the message, so the
 * server's answer changes the words in place and moves nothing. It goes
 * once the read after the send has come back.
 */
export type { AgentMessage }
export type Delivery = 'now' | 'next' | 'restart'

/** `task:<id>` or `conversation:<id>`. */
export type Thing = string
export const taskThing = (id: string): Thing => `task:${id}`
export const roomThing = (id: string): Thing => `conversation:${id}`

/** A choice made here and not answered yet: how, and to whom. */
export type Picked = { mode: Delivery; names: string[] }

export type AgentMessages = { rows: AgentMessage[]; picked: ReadonlyMap<string, Picked> }

const EMPTY: AgentMessages = { rows: [], picked: new Map() }
const held = new Map<Thing, AgentMessages>()
const heard = new Map<Thing, Set<() => void>>()
const asked = new Map<Thing, number>()
const soon = new Map<Thing, ReturnType<typeof setTimeout>>()

const key = (t: Thing) => `agent-messages:${t}`
const url = (t: Thing) => {
  const [kind, id] = t.split(':')
  return `/${kind === 'task' ? 'tasks' : 'conversations'}/${id}/agent-messages?limit=50`
}

function now(t: Thing): AgentMessages {
  let had = held.get(t)
  if (!had) {
    const kept = recall<AgentMessage[]>(key(t))
    had = kept ? { rows: kept, picked: new Map() } : EMPTY
    held.set(t, had)
  }
  return had
}

function put(t: Thing, next: AgentMessages): void {
  held.set(t, next)
  for (const f of heard.get(t) ?? []) f()
}

/** The thing's list, read now. Only the newest answer lands. */
export async function readAgentMessages(t: Thing): Promise<void> {
  const n = (asked.get(t) ?? 0) + 1
  asked.set(t, n)
  const page = await api<{ messages: AgentMessage[] }>(url(t)).catch(() => null)
  if (!page || asked.get(t) !== n) return
  remember(key(t), page.messages)
  put(t, { ...now(t), rows: page.messages })
}

/** Read once for a burst of words: a runner says a step every few seconds. */
export function readAgentMessagesSoon(t: Thing): void {
  if (soon.has(t)) return
  soon.set(
    t,
    setTimeout(() => {
      soon.delete(t)
      void readAgentMessages(t)
    }, 300),
  )
}

/** A message or comment sent here with a choice, before the server has it. */
export function pick(t: Thing, id: string, p: Picked): void {
  const picked = new Map(now(t).picked)
  picked.set(id, p)
  put(t, { ...now(t), picked })
}

/** Its send came back: the server's rows say it from here — or nothing, when the choice reached nobody. */
export async function settle(t: Thing, id: string): Promise<void> {
  await readAgentMessages(t)
  unpick(t, id)
}

/** Its send was refused: nothing waits for it. */
export function unpick(t: Thing, id: string): void {
  const picked = new Map(now(t).picked)
  if (!picked.delete(id)) return
  put(t, { ...now(t), picked })
}

/**
 * Taken out of the queue, at once; put back if the server says no.
 * `DELETE /api/agent-messages/:id`.
 */
export async function removeAgentMessage(t: Thing, rowId: string): Promise<void> {
  const was = now(t)
  put(t, {
    ...was,
    rows: was.rows.map((r) => (r.id === rowId ? { ...r, state: 'removed' as const, can_remove: false, excerpt: null } : r)),
  })
  try {
    await api(`/agent-messages/${rowId}`, { method: 'DELETE' })
  } catch (e) {
    put(t, { ...now(t), rows: now(t).rows.map((r) => (r.id === rowId ? (was.rows.find((o) => o.id === rowId) ?? r) : r)) })
    throw e
  }
  void readAgentMessages(t)
}

/**
 * The thing's list, drawn from what was kept — and read again when it
 * opens, by the screen that draws the field (`read`); the line under each
 * message only listens, or a room would ask once per message.
 */
export function useAgentMessages(t: Thing | null, read = false): AgentMessages {
  const got = useSyncExternalStore(
    (f) => {
      if (!t) return () => {}
      let set = heard.get(t)
      if (!set) heard.set(t, (set = new Set()))
      set.add(f)
      return () => {
        set.delete(f)
        if (set.size === 0) heard.delete(t)
      }
    },
    () => (t ? now(t) : EMPTY),
  )
  useEffect(() => {
    if (t && read) void readAgentMessages(t)
  }, [t, read])
  return got
}

/** Each agent's latest row about one message or comment. */
function latest(rows: readonly AgentMessage[], id: string): AgentMessage[] {
  const by = new Map<string, AgentMessage>()
  for (const r of rows) {
    if (r.message_id !== id && r.comment_id !== id) continue
    /* Handed back to a queue: its new row says it. */
    if (r.state === 'returned' || r.state === 'dropped') continue
    const had = by.get(r.agent_id)
    if (!had || r.handed_at > had.handed_at) by.set(r.agent_id, r)
  }
  return [...by.values()]
}

/** What the line under a message says, per agent: one of the receipt's words. */
export type Said = { kind: 'sent' | 'waits' | 'restarting' | 'got' | 'removed'; name: string }

export function saidOf(m: AgentMessages, id: string): Said[] {
  const rows = latest(m.rows, id)
  if (rows.length === 0) {
    const p = m.picked.get(id)
    if (!p) return []
    const kind = p.mode === 'now' ? 'sent' : p.mode === 'next' ? 'waits' : 'restarting'
    return p.names.map((name) => ({ kind, name }))
  }
  return rows.map((r) => ({
    name: r.agent_name,
    kind:
      r.state === 'taken'
        ? 'got'
        : r.state === 'removed'
          ? 'removed'
          : r.state === 'waiting'
            ? r.mode === 'restart'
              ? 'restarting'
              : 'waits'
            : 'sent',
  }))
}

/** Whether a message or comment is anything to an agent here: its line is reserved. */
export const hasLine = (m: AgentMessages, id: string): boolean =>
  m.picked.has(id) || m.rows.some((r) => r.message_id === id || r.comment_id === id)

/** What waits for a next run, oldest first — the list over the field. */
export function waiting(m: AgentMessages, where?: (r: AgentMessage) => boolean): AgentMessage[] {
  return m.rows.filter((r) => r.state === 'waiting' && (!where || where(r))).sort((a, b) => a.handed_at.localeCompare(b.handed_at))
}
