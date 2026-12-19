import { lineTitle } from '@tracker/shared-schema'

/**
 * A Markdown or plain-text list, read as the tasks it would make.
 *
 * One reading for the two ways in, the file dropped on the tasks and the
 * lines pasted into a new task's title. Titles go through `lineTitle`, the
 * rule a document's line and an agent's `tasks_from_doc` are titled by, so
 * the same words make the same title wherever they become a task.
 */

/** One item: its title, the whole line when the title had to be cut, whether it was ticked, and its parts. */
export type ListItem = {
  title: string
  /** The whole line, when the title is cut short of it — said in the description. */
  whole: string | null
  done: boolean
  parts: ListItem[]
}

export type ReadList = {
  items: ListItem[]
  /** How many tasks: the items at the top. */
  tasks: number
  /** How many parts, under them. */
  parts: number
  /** How many of either arrive done. */
  done: number
}

/** The most made at once, tasks and parts together. */
export const LIST_MOST = 100

/** The largest file read as a list. */
export const LIST_BYTES = 1_000_000

/* A list item: indent, a bullet or a number, a space, and maybe a box. */
const ITEM = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[([ xX])\][ \t]+)?(.*)$/
const FENCE = /^[ \t]*(```|~~~)/
const HEADING = /^[ \t]*#{1,6}[ \t]+/

/** A tab is four spaces. */
const widthOf = (indent: string) => [...indent].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0)

function itemOf(text: string, done: boolean): ListItem | null {
  const t = lineTitle(text)
  if (!t.title) return null
  return { title: t.title, whole: t.whole ? null : text.replace(/\s+/g, ' ').trim(), done, parts: [] }
}

export function readList(text: string): ReadList {
  const lines: string[] = []
  let fenced = false
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (FENCE.test(line)) {
      fenced = !fenced
      continue
    }
    if (!fenced) lines.push(line)
  }
  const listed = lines.some((l) => ITEM.test(l))
  const items: ListItem[] = []
  if (!listed) {
    /* No list items: a task a line, a heading's marks taken off. */
    for (const line of lines) {
      const item = itemOf(line.replace(HEADING, ''), false)
      if (item) items.push(item)
    }
  } else {
    /* The items above this one that could hold it, by their indent. */
    const open: { width: number; top: ListItem }[] = []
    for (const line of lines) {
      const m = ITEM.exec(line)
      if (!m) continue
      const width = widthOf(m[1]!)
      const item = itemOf(m[3]!, m[2] === 'x' || m[2] === 'X')
      if (!item) continue
      while (open.length > 0 && open[open.length - 1]!.width >= width) open.pop()
      if (open.length === 0) {
        items.push(item)
        open.push({ width, top: item })
      } else {
        /* One level of parts: anything deeper is a part of the task at the
           top of its branch — `subtasks.md`, "One level". */
        open[0]!.top.parts.push(item)
        open.push({ width, top: open[0]!.top })
      }
    }
  }
  const parts = items.reduce((n, i) => n + i.parts.length, 0)
  const done = items.reduce((n, i) => n + (i.done ? 1 : 0) + i.parts.filter((p) => p.done).length, 0)
  return { items, tasks: items.length, parts, done }
}

/** Whether a pasted text is a list rather than one title: two items or more. */
export function isAList(read: ReadList): boolean {
  return read.tasks + read.parts >= 2
}

/** A file that may be a list: by its name, or by what the browser says it is. */
export function mayBeAList(file: { name: string; type: string }): boolean {
  return /\.(md|markdown|txt)$/i.test(file.name) || file.type === 'text/plain' || file.type === 'text/markdown'
}
