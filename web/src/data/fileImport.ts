import { api, Refused } from './api.js'
import { sendHalving } from './halving.js'
import { pagesOf, type Plan, type ReportKey } from './importPlan.js'

/**
 * An import read from a file, sent from this browser.
 *
 * Trello's board and Notion's export are read here, and what was read is
 * written through the same doors the worker writes a Linear team through
 * (`/import/linear/project`, `have`, `issues`), with this person's own
 * session. The server never sees the file, only pages of what was read
 * from it, validated as any client's. Again is not twice: before each
 * stretch the doors are asked what came already (`have`, by the source's
 * own ids), so a paused import chosen again from the same file brings only
 * what is missing.
 */

export type Sent = { written: number; total: number }

/** How long a "too many" or a busy parser asks to wait, or a default. */
const waitOf = (e: Refused) => (e.status === 429 ? 30_000 : 5_000)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Asked again after a wait when the server says wait — never when it says no. */
async function patiently<T>(ask: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await ask()
    } catch (e) {
      if (!(e instanceof Refused) || (e.status !== 429 && e.status !== 503) || tries >= 8) throw e
      await sleep(waitOf(e))
    }
  }
}

const post = <T>(path: string, body: unknown) => patiently(() => api<T>(path, { method: 'POST', body: JSON.stringify(body) }))

/**
 * Sends one plan, start to end. `said` hears how far it has got after each
 * page. A refusal — the import stopped, handed over, ended — is thrown:
 * what came stays, and the screen reads the import again.
 */
export async function sendPlan(plan: Plan, said: (s: Sent) => void = () => {}): Promise<Sent> {
  const total = plan.issues.length
  const { project_id } = await post<{ project_id: string }>('/import/linear/project', {
    team: plan.team,
    states: plan.states,
    cycles: [],
    several: plan.several,
    ...(plan.reserve ? { reserve: plan.reserve } : {}),
  })
  const progress = (issues: number, done = false) =>
    post('/import/linear/progress', { progress: { [plan.team.id]: { project_id, issues, ...(done ? { done } : {}) } } })
  await progress(0)

  let written = 0
  let seen = 0
  /* A thousand at a time: what came already is asked by the source's ids. */
  for (let at = 0; at < total; at += 1000) {
    const stretch = plan.issues.slice(at, at + 1000)
    const { origins } = await post<{ origins: string[] }>('/import/linear/have', {
      project_id,
      numbers: [],
      origins: stretch.map((i) => i.origin),
    })
    const here = new Set(origins)
    const fresh = stretch.filter((i) => !here.has(i.origin))
    seen += stretch.length - fresh.length
    for (const page of pagesOf(fresh)) {
      await sendHalving(
        page,
        async (part) => (await post<{ written: number }>('/import/linear/issues', { project_id, issues: part })).written,
        (e) => e instanceof Refused && e.status === 413,
        (n) => {
          written += n
        },
      )
      seen += page.length
      said({ written: seen, total })
      await progress(seen)
    }
  }
  /* What only this reading of the file knows: files the source would not
     give, comments its export no longer holds. Said once, at the end. */
  const left = Object.fromEntries(Object.entries(plan.left).filter(([, n]) => (n ?? 0) > 0)) as Partial<Record<ReportKey, number>>
  if (Object.keys(left).length) await post('/import/linear/report', { add: left })
  await progress(seen, true)
  await post('/import/linear/end', {})
  said({ written: total, total })
  return { written, total }
}

/**
 * Which file this is, without sending it: SHA-256 of its size and its
 * first megabyte. A paused import goes on only from the same one.
 */
export async function fingerprintOf(file: Blob): Promise<string> {
  const head = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer())
  const size = new TextEncoder().encode(`${file.size}:`)
  const all = new Uint8Array(size.length + head.length)
  all.set(size)
  all.set(head, size.length)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', all))
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('')
}
