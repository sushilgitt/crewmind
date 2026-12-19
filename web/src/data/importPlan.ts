/**
 * What a file import reads its file into, before a byte is sent.
 * The shape the import doors take
 * (`docs/api.md`, "Import from Linear, Jira and Asana"), so a source read
 * in the browser is a reader of its file and nothing more: the sending,
 * the limits and the report are every file import's (`data/fileImport.ts`).
 *
 * Nothing here touches the network or the page, so it is tested as it is.
 */

/** Somebody the source names: by email where it has one, by its own key where the owner paired them. */
export type Said = { email: string | null; name: string | null; key?: string }

export type Comment = { body: string; createdAt: string; user: Said | null }

export type Issue = {
  /** The number it had, where the source numbers its work and the board keeps them. */
  number?: number
  /** Its id in the source: what says it came already. */
  origin: string
  /** The task it is a part of, by that task's origin, sent before it. */
  parentOrigin?: string | null
  title: string
  body: string
  priority: number
  dueDate: string | null
  startDate?: string | null
  createdAt: string
  completedAt: string | null
  /** Its list, by name. */
  state: string | null
  assignee: Said | null
  assignees?: Said[]
  creator: Said | null
  labels: string[]
  cycle: null
  parent: null
  comments: Comment[]
}

/** A list, by what kind it is — the import door's types, as Linear's states. */
export type State = { id: string; name: string; type: 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled'; position: number }

/** What the report counts that only the reader of a file knows. */
export type ReportKey = 'files_big' | 'files_withheld' | 'files_named' | 'comments_capped' | 'comments_older' | 'flattened' | 'named'

/** Somebody the source puts on its work, for Who's who. */
export type Person = { key: string; name: string; email: string | null; tasks: number }

export type Plan = {
  team: { id: string; key: string; name: string }
  states: State[]
  /** Whether any task had several people on it: the project lets several. */
  several: boolean
  /** The highest number kept, so a task numbered here comes after it. */
  reserve?: number
  issues: Issue[]
  people: Person[]
  left: Partial<Record<ReportKey, number>>
}

/** What a list is by its name, as a spreadsheet's statuses are read. */
export function kindOf(name: string): State['type'] {
  if (/backlog|icebox|someday|ideas?\b|inbox/i.test(name)) return 'backlog'
  if (/done|complete|shipped|closed|finished|released|launched|archived/i.test(name)) return 'completed'
  if (/progress|doing|review|started|testing|blocked|working|qa\b/i.test(name)) return 'started'
  return 'unstarted'
}

/* The server's own ceilings (`importKit.ts`), kept here so nothing sent is
   refused for its size: a body of 200 000 characters, a comment of
   100 000, two thousand comments and two million characters of them. */
export const MOST = { body: 200_000, comment: 100_000, comments: 2000, talk: 2_000_000, page: 1_900_000, perPage: 100 }

/** Said as a note at the cut, not dropped in silence. */
export const cut = (text: string, max: number, from: string) =>
  text.length > max ? `${text.slice(0, max - 40)}\n\n(Shortened when brought from ${from}.)` : text

const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

/**
 * A task's comments, as many as fit: the first two thousand and the first
 * two million characters, and fewer still if the task would not go in one
 * page. How many were left is said in its words and counted.
 */
export function fit(issue: Issue, from: string): { issue: Issue; left: number } {
  let chars = 0
  let comments: Comment[] = []
  for (const c of issue.comments.slice(0, MOST.comments)) {
    chars += c.body.length
    if (chars > MOST.talk) break
    comments.push({ ...c, body: cut(c.body, MOST.comment, from) })
  }
  let next: Issue = { ...issue, body: cut(issue.body, MOST.body, from), comments }
  while (comments.length && size(next) > MOST.page) {
    comments = comments.slice(0, Math.floor(comments.length / 2))
    next = { ...next, comments }
  }
  const left = issue.comments.length - comments.length
  if (left) next = { ...next, body: `${next.body}\n\n(${left} later comments in ${from} were too long to bring.)` }
  return { issue: next, left }
}

/** Pages of at most a hundred, each under two megabytes as JSON, in order. */
export function pagesOf<T>(items: T[]): T[][] {
  const out: T[][] = []
  let page: T[] = []
  let bytes = 0
  for (const item of items) {
    const n = size(item)
    if (page.length && (bytes + n > MOST.page || page.length >= MOST.perPage)) {
      out.push(page)
      page = []
      bytes = 0
    }
    page.push(item)
    bytes += n
  }
  if (page.length) out.push(page)
  return out
}

/** A link kept only when it is a web or mail address — the rest is its words. */
export function safeLink(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 2000) return null
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:' ? u.href : null
}

/** Words kept as words in Markdown: the brackets and parentheses a link is made of, escaped. */
export const plain = (s: string) => s.replace(/[[\]()\\*_`<>]/g, (c) => `\\${c}`)
