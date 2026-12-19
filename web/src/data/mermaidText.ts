/**
 * Whether words read as a Mermaid diagram.
 *
 * Pure, and careful on purpose: it decides whether a paste becomes a
 * diagram and whether a block on Auto detect is drawn, and a paragraph
 * that opens with "graph" or "pie" is prose. So the first line that says
 * anything — past a `---` front matter and `%%` comments — must open with
 * one of Mermaid's diagram words, standing alone or followed by a space;
 * the two flowchart words must name a direction; and something must
 * follow on a line of its own.
 */

/* The words a diagram opens with. `flowchart` and `graph` are asked for a
   direction apart, below. */
const KINDS = new Set([
  'sequenceDiagram',
  'classDiagram',
  'classDiagram-v2',
  'stateDiagram',
  'stateDiagram-v2',
  'erDiagram',
  'gantt',
  'pie',
  'journey',
  'gitGraph',
  'mindmap',
  'timeline',
  'quadrantChart',
  'requirementDiagram',
  'C4Context',
  'C4Container',
  'C4Component',
  'C4Dynamic',
  'C4Deployment',
  'zenuml',
  'sankey-beta',
  'xychart-beta',
  'block-beta',
  'packet-beta',
  'architecture-beta',
  'radar-beta',
  'kanban',
])

const FLOW = /^(flowchart|graph)\s+(TD|TB|BT|LR|RL)\s*;?$/

/* What may stand on the opening line after the word: nothing, mostly. */
const TAIL: Record<string, RegExp> = {
  pie: /^(showData)?\s*(title\s+.+)?$/,
  gitGraph: /^(TB|LR|BT)?\s*:?$/,
  'xychart-beta': /^(horizontal|vertical)?$/,
}

/*
 * Words that are English too. A line that says only "timeline" and a list
 * under it is somebody's notes, so these want the next line to look like
 * Mermaid's: indented, as every example of them is, or one of their own
 * keywords, or a `label : value` pair.
 */
const PROSE = new Set(['pie', 'journey', 'timeline', 'mindmap', 'kanban', 'gantt'])
const FOLLOWS = /^(\s+\S|(title|section|dateFormat|axisFormat|accTitle|accDescr|excludes|includes|todayMarker)\b|"[^"]*"\s*:|[^:]+\s:\s)/

export function looksLikeMermaid(text: unknown): boolean {
  if (typeof text !== 'string' || text.length > 100_000) return false
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blank = (l: string) => !l.trim() || l.trim().startsWith('%%')
  let i = 0
  while (i < lines.length && blank(lines[i]!)) i++
  /* A front matter: `---`, its settings, `---` again. */
  if (lines[i]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > i && l.trim() === '---')
    if (end < 0) return false
    i = end + 1
    while (i < lines.length && blank(lines[i]!)) i++
  }
  const first = (lines[i] ?? '').trim()
  const word = first.split(/\s/, 1)[0] ?? ''
  const tail = first.slice(word.length).trim()
  const opens = FLOW.test(first) || (KINDS.has(word) && (TAIL[word] ?? /^$/).test(tail))
  if (!opens) return false
  /* And more than the opening line: one line alone is a sentence. */
  let j = i + 1
  while (j < lines.length && blank(lines[j]!)) j++
  const next = lines[j]
  if (next === undefined) return false
  return !PROSE.has(word) || FOLLOWS.test(next)
}
