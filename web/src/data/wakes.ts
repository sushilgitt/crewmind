/**
 * Which agents a line will wake when it is sent.
 *
 * Read from what the line names and who the room or the project holds, as
 * the server reads it in `notify`: an agent named in it, and in a room
 * everybody `@everyone` calls in. An agent the reader may not give work to
 * is told nothing and woken by nothing,
 * so it is said apart. A note wakes nobody.
 */

export type Wakeable = {
  actor_id: string
  name: string
  agent?: boolean | undefined
  may_give_work?: boolean | undefined
  takes_work_from?: string | undefined
}

/* An agent: said as one in a project's people; a room's people say only
   whom it takes work from, which nobody else carries. */
const isAgent = (p: Wakeable) => p.agent === true || p.takes_work_from !== undefined

export type Wakes = {
  /** Woken by the send. */
  wakes: string[]
  /** Named, and not told: the reader may not give them work. */
  untold: string[]
  /** A note: nobody is woken, whoever is named — said as soon as the line starts `/note`. */
  note: boolean
}

export const NO_WAKES: Wakes = { wakes: [], untold: [], note: false }

/**
 * `named`: the ids the line's mentions stand for, `everyone` among them for
 * the whole room. `people`: who could be named here — the project's, or the
 * room's. `room`: whether `@everyone` means anything here.
 */
export function wakesOf(
  named: readonly string[],
  people: readonly Wakeable[],
  { room = false, note = false, me = null }: { room?: boolean; note?: boolean; me?: string | null } = {},
): Wakes {
  if (note) return { wakes: [], untold: [], note: true }
  const ids = new Set(named)
  const called = people.filter((p) => isAgent(p) && p.actor_id !== me && (ids.has(p.actor_id) || (room && ids.has('everyone'))))
  return {
    wakes: called.filter((p) => p.may_give_work !== false).map((p) => p.name),
    untold: called.filter((p) => p.may_give_work === false).map((p) => p.name),
    note: false,
  }
}

/** Whether a line here could wake anybody at all: an agent among who it can name. */
export function anyAgent(people: readonly Wakeable[], me: string | null = null): boolean {
  return people.some((p) => isAgent(p) && p.actor_id !== me)
}
