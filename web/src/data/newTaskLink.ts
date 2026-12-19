/*
 * A new task from a link, its fields filled in.
 * `/:ws/:project/tasks/new?title=…&body=…&list=…&labels=…`, or
 * `/new?title=…` with no project, opens the new-task window with those
 * words in it. The link only fills the window: the task is made when the
 * person presses Create, on the window that shows what will be made.
 *
 * Everything here is somebody else's text. It is read as plain text — no
 * Markdown, no HTML — cut to what a person could type, and kept to the four
 * names below; any other parameter is dropped without a word.
 */

/** What a link asks the window to hold, as it said it. */
export type Asked = {
  title?: string
  body?: string
  /** A list of the project, by its id or its name. */
  list?: string
  /** Labels of the project, each by its id or its name. */
  labels?: string[]
}

/** As long as the field takes — the server's own ceiling for a title. */
export const TITLE_MOST = 300
/** A description longer than this is not a bookmark's. */
export const BODY_MOST = 10_000
/** A list's or a label's name, at most — a name, not a paragraph. */
const NAME_MOST = 100
const LABELS_MOST = 20

/* Control characters, and those that hide or turn text — zero-width,
   direction marks, the BOM. A line break is kept in the body. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g

const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(HIDDEN, '')
/** One line: breaks and tabs are spaces, runs of them one. */
const oneLine = (s: string, most: number) =>
  clean(s)
    .replace(/[\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, most)
    .trim()

/** What an address asks for, read from its query; empty when it asks for nothing. */
export function askedOf(q: URLSearchParams): Asked {
  const title = oneLine(q.get('title') ?? '', TITLE_MOST)
  const body = clean(q.get('body') ?? '')
    .replace(/\t/g, ' ')
    .slice(0, BODY_MOST)
    .replace(/^\n+|\s+$/g, '')
  const list = oneLine(q.get('list') ?? '', NAME_MOST)
  const labels = [
    ...new Set(
      (q.get('labels') ?? '')
        .split(',')
        .map((l) => oneLine(l, NAME_MOST))
        .filter(Boolean),
    ),
  ].slice(0, LABELS_MOST)
  return {
    ...(title ? { title } : {}),
    ...(body ? { body } : {}),
    ...(list ? { list } : {}),
    ...(labels.length ? { labels } : {}),
  }
}

/**
 * The body as the editor's document: a paragraph a line, each line a plain
 * text node. Nothing in it is read as markup, so `<b>` is the three
 * characters it is.
 */
export function bodyDoc(text: string): { type: 'doc'; content: unknown[] } {
  return {
    type: 'doc',
    content: text
      .split('\n')
      .map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
  }
}

/** The one of these a link names — by id, or by its name in any case — or none. */
export function oneNamed<T extends { id: string; name: string }>(all: T[], said: string): T | undefined {
  const low = said.toLowerCase()
  return all.find((x) => x.id === said) ?? all.find((x) => x.name.toLowerCase() === low)
}
