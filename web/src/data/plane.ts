/**
 * What the Plane panel sends. The
 * server holds both to the same shapes (`server/src/plane.ts`); here they
 * only decide whether the button can be pressed.
 */

/** A workspace's slug, as Plane makes them, or the one in a pasted app.plane.so address. */
export function workspaceOf(input: string): string | null {
  let s = input.trim()
  const m = /^https:\/\/app\.plane\.so\/([^/?#]+)/i.exec(s)
  if (m) s = m[1]!
  s = s.toLowerCase()
  return /^[a-z0-9_-]{1,48}$/.test(s) ? s : null
}

/** Plane's API keys start `plane_api_`. */
export const planeKey = (key: string): boolean => /^plane_api_[A-Za-z0-9_-]{10,190}$/.test(key.trim())

/** Who's who as the server answers it. */
export type PlanePeople = {
  people: { key: string; name: string; email: string | null; tasks: number }[]
  /** Who is somebody here already, by email: chosen for them. */
  matched: Record<string, string>
  several: boolean
}
