/**
 * What the ClickUp panel sends and shows.
 * The server holds the token and the ids to the same shapes
 * (`server/src/clickup.ts`); here they only decide whether the button can
 * be pressed, and how the lists are laid out.
 */

/** ClickUp's personal tokens: `pk_`, the person's number, an underscore, letters and digits. */
export const clickupToken = (token: string): boolean => /^pk_[0-9]{1,20}_[A-Za-z0-9]{16,100}$/.test(token.trim())

/** A list as `/import/clickup/lists` answers it: under its workspace, space and folder. */
export type ClickUpList = {
  id: string
  key: string
  name: string
  issues: number
  workspace: string
  space: string
  folder: string | null
}

/** Lists under one heading: a folder, or a space's lists outside any folder. */
export type Group = { key: string; title: string; lists: ClickUpList[] }

/**
 * The lists grouped as ClickUp shows them, in the order they came: a
 * folder's under *Space › Folder*, the rest under their space. The
 * workspace is named only when the token sees more than one.
 */
export function groupsOf(lists: ClickUpList[]): Group[] {
  const several = new Set(lists.map((l) => l.workspace)).size > 1
  const out: Group[] = []
  for (const l of lists) {
    const key = `${l.workspace}\u0000${l.space}\u0000${l.folder ?? ''}`
    const title = [several ? l.workspace : null, l.space, l.folder].filter(Boolean).join(' › ')
    const g = out.find((x) => x.key === key)
    if (g) g.lists.push(l)
    else out.push({ key, title, lists: [l] })
  }
  return out
}

/** Who's who as the server answers it. */
export type ClickUpPeople = {
  people: { key: string; name: string; email: string | null; tasks: number }[]
  /** Who is somebody here already, by email: chosen for them. */
  matched: Record<string, string>
  several: boolean
}

/** As many lists as one import takes. */
export const MAX_LISTS = 50
